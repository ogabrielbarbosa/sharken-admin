import { canCompleteInfo, canTransition, DISCARD_REASON, normalizeLinkUrl, parseLoomUrl, parsePageUrl, phoneMatchCandidates, instagramHandle, type Lead, type PipelineColumn } from '@lps/domain';
import type { Db } from './client';
import { getContactContext } from './contact';
import { OPT_OUT_REASON, createContactFromLead, listContactsOfLeads } from './contacts';
import { getLead, moveLead, updateLead } from './leads';
import { listAssets } from './lead-assets';
import { LEAD_NOT_FOUND } from './pages';
import { moveEntry } from './pipeline-entries';

export type PipelineResult = { ok: true; warning?: string } | { ok: false; error: string };

export const STALE = 'Este lead já mudou de etapa.';
export const INVALID_LINK = 'Esse link não parece válido.';
export const NOT_LOOM = 'Use um link do Loom (loom.com/share/…).';
export const OTHER_LEAD_CONTACT = 'Este telefone já é contato de outro lead: os links mostrados no CRM são os dele.';
export const OPTED_OUT_LEAD = 'Esta pessoa pediu para não receber mensagens, ou o negócio também foi bloqueado em outro lugar. Ele continua em Não contatar.';
export const BLOCKED_LEAD = 'Este negócio está na lista de não contatar.';
export const NO_LEAD_PHONE = 'Este lead não tem celular. Adicione um número.';

const stale = (): PipelineResult => ({ ok: false, error: STALE });

/** Revisar → Completar para os leads escolhidos; quem não está em Revisar fica como está. */
export async function qualifyLeads(db: Db, leadIds: string[]): Promise<{ moved: number }> {
  if (!leadIds.length) return { moved: 0 };
  const { data, error } = await db.from('leads').select().in('id', leadIds).eq('stage', 'revisar');
  if (error) throw new Error(error.message);
  const leads = data as Lead[];
  for (const lead of leads) await moveLead(db, lead, 'completar');
  return { moved: leads.length };
}

export async function completeInfo(db: Db, leadId: string): Promise<PipelineResult> {
  const lead = await getLead(db, leadId);
  if (!lead || lead.stage !== 'completar') return stale();
  const check = canCompleteInfo(lead, await listAssets(db, leadId));
  if (!check.ok) return { ok: false, error: check.reason };
  await moveLead(db, lead, 'pagina');
  return { ok: true };
}

export async function savePageUrl(db: Db, leadId: string, raw: string): Promise<PipelineResult> {
  const lead = await getLead(db, leadId);
  if (!lead || !['pagina', 'video', 'crm'].includes(lead.stage)) return stale();
  const url = parsePageUrl(raw);
  if (!url) return { ok: false, error: INVALID_LINK };
  if (lead.stage === 'pagina') await moveLead(db, lead, 'video', { page_url: url });
  else await updateLead(db, leadId, { page_url: url });
  return { ok: true };
}

export async function saveLoomUrl(db: Db, leadId: string, raw: string, actor?: string): Promise<PipelineResult> {
  const lead = await getLead(db, leadId);
  if (!lead || !['video', 'crm'].includes(lead.stage)) return stale();
  const url = parseLoomUrl(raw);
  if (!url) return { ok: false, error: normalizeLinkUrl(raw) ? NOT_LOOM : INVALID_LINK };
  // O link é gravado antes do contato, para não se perder se a criação falhar.
  await updateLead(db, leadId, { loom_url: url });
  if (lead.stage === 'crm') return { ok: true };

  // Sem celular (só e-mail), entra em Pronto para abordar sem conversa; o número pode ser adicionado depois.
  if (!lead.phone_e164) {
    await moveLead(db, lead, 'crm');
    return { ok: true };
  }
  const contact = await createContactFromLead(db, { ...lead, loom_url: url }, actor);
  await moveLead(db, lead, 'crm', {}, { contact_id: contact.id });
  return contact.lead_id && contact.lead_id !== lead.id ? { ok: true, warning: OTHER_LEAD_CONTACT } : { ok: true };
}

export async function stepBack(db: Db, leadId: string, from: 'pagina' | 'video'): Promise<PipelineResult> {
  const lead = await getLead(db, leadId);
  if (!lead || lead.stage !== from) return stale();
  await moveLead(db, lead, from === 'video' ? 'pagina' : 'completar');
  return { ok: true };
}

/** Link da página ou do vídeo, em qualquer etapa e sem mover o lead. O envio vai depois, rastreado (prepareMaterial). */
export async function saveMaterialUrl(db: Db, leadId: string, kind: 'pagina' | 'video', raw: string): Promise<PipelineResult> {
  const lead = await getLead(db, leadId);
  if (!lead) return { ok: false, error: LEAD_NOT_FOUND };
  if (kind === 'pagina') {
    const url = parsePageUrl(raw);
    if (!url) return { ok: false, error: INVALID_LINK };
    await updateLead(db, leadId, { page_url: url });
    return { ok: true };
  }
  const url = parseLoomUrl(raw);
  if (!url) return { ok: false, error: normalizeLinkUrl(raw) ? NOT_LOOM : INVALID_LINK };
  await updateLead(db, leadId, { loom_url: url });
  return { ok: true };
}

/** Conversa do lead no CRM: a que já existe (a mais recente) ou uma nova pelo celular do lead. */
export async function openLeadConversation(db: Db, leadId: string, actor: string): Promise<{ contactId: string } | { error: string }> {
  const lead = await getLead(db, leadId);
  if (!lead) return { error: LEAD_NOT_FOUND };
  const existing = (await listContactsOfLeads(db, [leadId]))[leadId]?.[0];
  if (existing) return { contactId: existing.id };
  if (!lead.phone_e164) return { error: NO_LEAD_PHONE };
  const contact = await createContactFromLead(db, lead, actor);
  return { contactId: contact.id };
}

const RESTORE_TO: Partial<Record<PipelineColumn, 'revisar' | 'completar' | 'pagina' | 'video'>> = { novo: 'revisar', qualificado: 'completar', pagina: 'pagina', video: 'video' };

/** Descartado ou Não contatar marcado no painel → de volta ao quadro. `all` enxerga todos os workspaces, porque o bloqueio é global. Página e Vídeo pedem o mesmo que no caminho normal. */
export async function restoreLead(db: Db, leadId: string, column: PipelineColumn, all: Db = db, by: string | null = null): Promise<PipelineResult> {
  const to = RESTORE_TO[column];
  const lead = await getLead(db, leadId);
  if (!to || !lead || !['descartado', 'nao_contatar'].includes(lead.stage)) return stale();
  if (lead.stage === 'descartado' && (await getContactContext(db, lead)).blocked) return { ok: false, error: BLOCKED_LEAD };
  if (to === 'pagina' || to === 'video') {
    const check = canCompleteInfo(lead, await listAssets(db, leadId));
    if (!check.ok) return { ok: false, error: check.reason };
  }
  if (to === 'video' && !lead.page_url) return { ok: false, error: 'Este lead ainda não tem página. Solte em Página.' };
  if (lead.stage === 'nao_contatar' && !(await unblockLead(all, lead))) return { ok: false, error: OPTED_OUT_LEAD };
  await moveLead(db, lead, to, { exit_reason: null }, { restaurado: true }, { by, automatico: false });
  return { ok: true };
}

/** Tira da lista global o bloqueio marcado no painel. `false`, sem tirar nada, se a pessoa pediu para parar ou outro lead também o bloqueou. */
async function unblockLead(all: Db, lead: Lead): Promise<boolean> {
  const phones = lead.phone_e164 ? phoneMatchCandidates(lead.phone_e164) : [];
  const handle = instagramHandle(lead.instagram_url);
  const email = lead.email?.trim().toLowerCase();
  // Coluna em do_not_contact, coluna em leads e os valores.
  const keys: ['phone_e164' | 'place_id' | 'instagram_handle' | 'email', string, string[]][] = [
    ['phone_e164', 'phone_e164', phones], ['place_id', 'place_id', lead.place_id ? [lead.place_id] : []], ['instagram_handle', 'instagram_handle', handle ? [handle] : []],
    ['email', 'email_key', email ? [email] : []],
  ];
  const check = async <T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data ?? []) as T[];
  };
  const blocks: string[] = [];
  for (const [column, leadColumn, values] of keys) {
    if (!values.length) continue;
    const rows = await check<{ id: string; reason: string | null }>(all.from('do_not_contact').select('id, reason').in(column, values));
    if (rows.some((r) => r.reason === OPT_OUT_REASON)) return false;
    blocks.push(...rows.map((r) => r.id));
    const others = await check(all.from('leads').select('id').in(leadColumn, values).eq('stage', 'nao_contatar').neq('id', lead.id));
    if (others.length) return false;
  }
  if ((await check(all.from('contacts').select('id').eq('lead_id', lead.id).eq('status', 'nao_contatar'))).length) return false;
  if (phones.length && (await check(all.from('contacts').select('id').in('phone_e164', phones).eq('status', 'nao_contatar'))).length) return false;
  if (blocks.length) await check(all.from('do_not_contact').delete().in('id', blocks));
  return true;
}

/**
 * Descartar na Comercial: a entrada vai para Perdido (motivo Descartado) e o lead para Descartado.
 * moveLead já leva a entrada; sem a transição (ex.: vendido), só a entrada muda.
 */
export async function discardFromPipeline(db: Db, leadId: string, by: string): Promise<void> {
  const lead = await getLead(db, leadId);
  if (!lead) throw new Error('Lead não encontrado.');
  if (canTransition(lead.stage, 'descartado')) {
    await moveLead(db, lead, 'descartado', { exit_reason: 'Descartado por você' }, {}, { by, automatico: false });
    return;
  }
  await moveEntry(db, leadId, 'perdido', { by, automatico: false, lostReason: DISCARD_REASON });
}
