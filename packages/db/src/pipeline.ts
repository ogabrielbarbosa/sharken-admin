import { canDiscard, canTransition, DISCARD_REASON, normalizeLinkUrl, parseLoomUrl, parsePageUrl, phoneMatchCandidates, instagramHandle, type Lead } from '@lps/domain';
import type { Db } from './client';
import { getContactContext } from './contact';
import { OPT_OUT_REASON, createContactFromLead, listContactsOfLeads } from './contacts';
import { getLead, moveLead, updateLead } from './leads';
import { LEAD_NOT_FOUND } from './pages';
import { ensureEntry, getEntry, moveEntry, setEntryResponsible } from './pipeline-entries';

export type PipelineResult = { ok: true; warning?: string } | { ok: false; error: string };

export const STALE = 'Este lead já mudou de etapa.';
export const INVALID_LINK = 'Esse link não parece válido.';
export const NOT_LOOM = 'Use um link do Loom (loom.com/share/…).';
export const OTHER_LEAD_CONTACT = 'Este telefone já é contato de outro lead: os links mostrados no CRM são os dele.';
export const OPTED_OUT_LEAD = 'Esta pessoa pediu para não receber mensagens, ou o negócio também foi bloqueado em outro lugar. Ele continua em Não contatar.';
export const BLOCKED_LEAD = 'Este negócio está na lista de não contatar.';
export const NO_LEAD_PHONE = 'Este lead não tem celular. Adicione um número.';

const stale = (): PipelineResult => ({ ok: false, error: STALE });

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

/**
 * Conversa do lead no CRM: a que já existe (a mais recente) ou uma nova pelo celular do lead.
 * A entrada da Comercial sem responsável fica com quem abriu.
 */
export async function openLeadConversation(db: Db, leadId: string, actor: string): Promise<{ contactId: string } | { error: string }> {
  const lead = await getLead(db, leadId);
  if (!lead) return { error: LEAD_NOT_FOUND };
  const existing = (await listContactsOfLeads(db, [leadId]))[leadId]?.[0];
  if (!existing && !lead.phone_e164) return { error: NO_LEAD_PHONE };
  const contactId = existing ? existing.id : (await createContactFromLead(db, lead, actor)).id;
  await claimEntry(db, leadId, actor);
  return { contactId };
}

/** Responsável da entrada para quem abriu a conversa, se ela não tem um. Quem não é membro (administrador da plataforma) não vira; a conversa abre mesmo assim. */
async function claimEntry(db: Db, leadId: string, actor: string) {
  try {
    const entry = await getEntry(db, leadId);
    if (!entry || entry.responsible_id) return;
    const { data, error } = await db.from('workspace_members').select('user_id').eq('workspace_id', entry.workspace_id).eq('user_id', actor).maybeSingle();
    if (error) throw new Error(error.message);
    if (data) await setEntryResponsible(db, leadId, actor, actor);
  } catch (err) {
    console.error('pipeline: responsável da entrada ao abrir a conversa falhou', err);
  }
}

/**
 * Descartado ou Não contatar marcado no painel → de volta para Novo lead (`revisar`); a entrada volta junto para Novo lead.
 * `all` enxerga todos os workspaces, porque o bloqueio é global.
 */
export async function restoreLead(db: Db, leadId: string, all: Db = db, by: string | null = null): Promise<PipelineResult> {
  const lead = await getLead(db, leadId);
  if (!lead || !['descartado', 'nao_contatar'].includes(lead.stage)) return stale();
  if (lead.stage === 'descartado' && (await getContactContext(db, lead)).blocked) return { ok: false, error: BLOCKED_LEAD };
  if (lead.stage === 'nao_contatar' && !(await unblockLead(all, lead))) return { ok: false, error: OPTED_OUT_LEAD };
  await moveLead(db, lead, 'revisar', { exit_reason: null }, { restaurado: true }, { by, automatico: false });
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
 * moveLead já leva a entrada; sem a transição (ex.: vendido), só a entrada muda. `false`, sem mudar nada, quando não cabe
 * descartar (`canDiscard`: ganho, perdido ou fora da Comercial).
 */
export async function discardFromPipeline(db: Db, leadId: string, by: string): Promise<boolean> {
  const lead = await getLead(db, leadId);
  if (!lead) throw new Error('Lead não encontrado.');
  const current = await getEntry(db, leadId);
  if (!canDiscard(lead.stage, current?.stage)) return false;
  // Sem entrada (lead que ficou de fora da Comercial): cria antes, para ela ficar perdida pelo descarte.
  if (!current) await ensureEntry(db, lead, { by });
  if (canTransition(lead.stage, 'descartado')) {
    await moveLead(db, lead, 'descartado', { exit_reason: 'Descartado por você' }, {}, { by, automatico: false });
    return true;
  }
  await moveEntry(db, leadId, 'perdido', { by, automatico: false, lostReason: DISCARD_REASON });
  return true;
}
