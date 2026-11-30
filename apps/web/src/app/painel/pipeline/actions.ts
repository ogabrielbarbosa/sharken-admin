'use server';

import {
  addContactToLead, createAdminClient, openChat, discardFromPipeline, getEntry, getLead, moveEntry, openLeadConversation, OTHER_LEAD_CONTACT, restoreLead, saveMaterialUrl,
  setEntryResponsible, STALE, type PipelineResult,
} from '@lps/db';
import { canMoveManually, COMMERCIAL_STAGES, type ChatState, type CommercialStage } from '@lps/domain';
import { revalidatePath } from 'next/cache';
import { authedDb, getSession } from '@/lib/auth';
import { crmHref } from '@/lib/crm';

const refresh = () => revalidatePath('/painel', 'layout');
const failed = (err: unknown, fallback: string): PipelineResult => ({ ok: false, error: err instanceof Error ? err.message : fallback });

/**
 * Arrastar no quadro: qualquer etapa para qualquer outra, registrando quem fez. Perdido aceita um motivo.
 * Lead descartado ou bloqueado no painel que sai de Perdido volta ao quadro antes (`restoreLead`).
 */
export async function moveEntryAction(leadId: string, to: CommercialStage, lostReason?: string): Promise<PipelineResult> {
  if (!COMMERCIAL_STAGES.some((s) => s.key === to)) return { ok: false, error: STALE };
  const db = await authedDb();
  const { user } = await getSession();
  try {
    const entry = await getEntry(db, leadId);
    if (!entry || !canMoveManually(entry.stage, to)) return { ok: false, error: STALE };
    const lead = await getLead(db, leadId);
    if (!lead) return { ok: false, error: STALE };
    if (to !== 'perdido' && (lead.stage === 'descartado' || lead.stage === 'nao_contatar')) {
      const restored = await restoreLead(db, leadId, createAdminClient(), user.id);
      // A restauração já leva a entrada para Novo lead (perdida pelo descarte ou bloqueio); daqui segue para onde foi solta.
      if (!restored.ok) { refresh(); return restored; }
    }
    const moved = await moveEntry(db, leadId, to, { by: user.id, automatico: false, lostReason: to === 'perdido' ? lostReason?.trim() || null : null });
    refresh();
    return moved.stage === to ? { ok: true } : { ok: false, error: STALE };
  } catch (err) {
    refresh();
    return failed(err, 'Não foi possível mover o lead.');
  }
}

/** Descartar na triagem: a entrada vai para Perdido (motivo Descartado) e o lead para Descartado. */
export async function discardAction(leadIds: string[]): Promise<PipelineResult> {
  const db = await authedDb();
  const { user } = await getSession();
  let done = 0;
  try {
    // discardFromPipeline confere a etapa e cria a entrada que faltar (lead em revisar sem entrada).
    for (const id of leadIds) if (await discardFromPipeline(db, id, user.id)) done += 1;
  } catch (err) {
    refresh();
    return failed(err, 'Não foi possível descartar.');
  }
  refresh();
  if (!done) return { ok: false, error: STALE };
  return done < leadIds.length ? { ok: true, warning: `${leadIds.length - done} já tinham mudado de etapa.` } : { ok: true };
}

/** Responsável comercial (o da entrada); nulo deixa sem ninguém. */
export async function setEntryResponsibleAction(leadId: string, userId: string | null): Promise<PipelineResult> {
  const db = await authedDb();
  const { user } = await getSession();
  try {
    await setEntryResponsible(db, leadId, userId, user.id);
  } catch (err) {
    return failed(err, 'Não foi possível trocar o responsável.');
  }
  refresh();
  return { ok: true };
}

/** Link da página ou do vídeo, sem mudar a etapa. */
export async function saveMaterialUrlAction(leadId: string, kind: 'pagina' | 'video', url: string): Promise<PipelineResult> {
  if (kind !== 'pagina' && kind !== 'video') return { ok: false, error: 'Material inválido.' };
  const result = await saveMaterialUrl(await authedDb(), leadId, kind, url);
  refresh();
  return result;
}

/** Abre (ou cria pelo celular do lead) a conversa no CRM. Avisa quando o telefone já é contato de outro lead. */
export async function openConversationAction(leadId: string): Promise<{ ok: true; href: string; warning?: string } | { ok: false; error: string }> {
  const db = await authedDb();
  const { user } = await getSession();
  try {
    const out = await openLeadConversation(db, leadId, user.id);
    if ('error' in out) return { ok: false, error: out.error };
    const { data, error } = await db.from('contacts').select('lead_id, chat_state').eq('id', out.contactId).maybeSingle();
    if (error) throw new Error(error.message);
    const contact = data as { lead_id: string | null; chat_state: ChatState } | null;
    refresh();
    const href = crmHref(contact?.chat_state ?? 'aberto', { contato: out.contactId });
    return contact?.lead_id && contact.lead_id !== leadId ? { ok: true, href, warning: OTHER_LEAD_CONTACT } : { ok: true, href };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Não foi possível abrir a conversa.' };
  }
}

/**
 * Botão do WhatsApp na ficha: inicia a conversa com um dos números do lead. Cria o contato ligado ao lead se ainda
 * não existe, abre o atendimento (quem clicou vira o responsável, se ele não estava aberto) e devolve o link do CRM.
 */
export async function startLeadChatAction(leadId: string, phoneE164: string): Promise<{ ok: true; href: string } | { ok: false; error: string }> {
  try {
    const db = await authedDb();
    const { user } = await getSession();
    const lead = await getLead(db, leadId);
    if (!lead) return { ok: false, error: 'Lead não encontrado.' };
    const contact = await addContactToLead(db, leadId, { name: lead.name, phone_e164: phoneE164 }, user.id);
    await openChat(db, contact.id, user.id);
    refresh();
    return { ok: true, href: crmHref('aberto', { contato: contact.id }) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Não foi possível iniciar a conversa.' };
  }
}
