import { BLOCK_REASON, DISCARD_REASON, OPT_OUT_LOST_REASON, stageAfter, type AutoTrigger, type CommercialStage, type ContactStatus, type Lead, type LeadStage, type PipelineEntry, type PipelineKey } from '@lps/domain';
import type { Db } from './client';
import { fetchAll } from './fetch-all';
import { enqueueJob, INSTAGRAM_MEDIA_JOB } from './jobs';
import { workspaceOf } from './scope';

// Não importa de leads.ts: leads.ts (moveLead) chama este arquivo.

/** Etapas do lead (preparação) que ainda não entram na Comercial. */
const OUTSIDE: LeadStage[] = ['analisando', 'descartado', 'nao_contatar'];
const CHUNK = 150;
const RESTORED_FROM: LeadStage[] = ['descartado', 'nao_contatar'];
const BOARD: LeadStage[] = ['revisar', 'completar', 'pagina', 'video'];

export async function getEntry(db: Db, leadId: string, pipeline: PipelineKey = 'comercial'): Promise<PipelineEntry | null> {
  const { data, error } = await db.from('pipeline_entries').select().eq('pipeline', pipeline).eq('lead_id', leadId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as PipelineEntry | null) ?? null;
}

async function requireEntry(db: Db, leadId: string): Promise<PipelineEntry> {
  const entry = await getEntry(db, leadId);
  if (!entry) throw new Error('Este lead não está na pipeline.');
  return entry;
}

/** Registra a troca de etapa no histórico do lead; campos a mais (ex.: `juntado`) vão junto no evento. */
export async function logStage(db: Db, leadId: string, data: { from: CommercialStage | null; to: CommercialStage; by: string | null; automatico: boolean } & Record<string, unknown>) {
  const { error } = await db.from('events').insert({ lead_id: leadId, type: 'pipeline_etapa', data: { pipeline: 'comercial', ...data } });
  if (error) throw new Error(error.message);
}

/** Entrada do lead na Comercial; cria em Novo lead se ainda não existe. */
export async function ensureEntry(db: Db, lead: Pick<Lead, 'id' | 'responsible_id'>, opts: { by?: string | null } = {}): Promise<PipelineEntry> {
  const current = await getEntry(db, lead.id);
  if (current) return current;
  const row: Record<string, unknown> = { pipeline: 'comercial', lead_id: lead.id, stage: 'novo_lead', responsible_id: lead.responsible_id ?? null };
  // Cliente sem escopo (worker, webhooks): a entrada fica no workspace do lead.
  if (!workspaceOf(db)) {
    const { data, error } = await db.from('leads').select('workspace_id').eq('id', lead.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('Lead não encontrado.');
    row.workspace_id = (data as { workspace_id: string }).workspace_id;
  }
  const { data, error } = await db.from('pipeline_entries').upsert(row, { onConflict: 'pipeline,lead_id', ignoreDuplicates: true }).select();
  if (error) throw new Error(error.message);
  const created = ((data as PipelineEntry[] | null) ?? [])[0];
  // Outra chamada criou ao mesmo tempo: fica a dela, sem outro evento.
  if (!created) return requireEntry(db, lead.id);
  await logStage(db, lead.id, { from: null, to: 'novo_lead', by: opts.by ?? null, automatico: true });
  return created;
}

/** Contatos que acompanham a etapa: Ganho fecha, Perdido perde. Não contatar e quem já fechou ou perdeu ficam como estão. */
const KEEP: ContactStatus[] = ['nao_contatar', 'fechado', 'perdido'];

/**
 * Ganho fecha só quem já respondeu: fechado não conta limite de alcance, e quem nunca respondeu segue no limite
 * de um follow-up. Perdido perde todos os ativos. Devolve os ids que mudou, que vão no evento da etapa
 * (`contatos`) para a saída manual desfazer só eles.
 */
export async function syncContacts(db: Db, leadId: string, status: 'fechado' | 'perdido', by: string | null): Promise<string[]> {
  const { data, error } = await db.from('contacts').select('id, status, responded_at').eq('lead_id', leadId);
  if (error) throw new Error(error.message);
  const ids = ((data ?? []) as { id: string; status: ContactStatus; responded_at: string | null }[])
    .filter((c) => !KEEP.includes(c.status) && (status === 'perdido' || !!c.responded_at))
    .map((c) => c.id);
  if (!ids.length) return [];
  // Direto no banco, sem setContactStatus: ele é quem chama a pipeline.
  const res = await db.from('contacts').update({ status, status_at: new Date().toISOString(), follow_up_at: null, changed_by: by }).in('id', ids);
  if (res.error) throw new Error(res.error.message);
  return ids;
}

/** Ids gravados em `contatos` pelo evento que levou a entrada à etapa atual; `null` se o evento não tem (entrada de antes, ou da 0038). */
async function syncedIds(db: Db, leadId: string, stage: CommercialStage): Promise<string[] | null> {
  const { data, error } = await db.from('events').select('data, created_at').eq('lead_id', leadId).eq('type', 'pipeline_etapa').order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  const last = ((data ?? []) as { data: { to?: string; contatos?: unknown } }[]).find((e) => e.data?.to === stage);
  return last && Array.isArray(last.data.contatos) ? (last.data.contatos as string[]) : null;
}

/**
 * Saída manual de Ganho ou Perdido: voltam para Em conversa (se já responderam) ou Contatado os contatos que a etapa
 * marcou (`syncedIds`) e todo fechado (fechado pula os limites de alcance e o negócio já não está ganho).
 * Número perdido um a um fica perdido. Sem o registro (entrada antiga), volta todo perdido, como antes. Não contatar fica.
 */
async function reopenContacts(db: Db, leadId: string, stage: CommercialStage, by: string | null) {
  const { data, error } = await db.from('contacts').select('id, status, responded_at').eq('lead_id', leadId).in('status', ['fechado', 'perdido']);
  if (error) throw new Error(error.message);
  const synced = await syncedIds(db, leadId, stage);
  const rows = ((data ?? []) as { id: string; status: ContactStatus; responded_at: string | null }[])
    .filter((c) => c.status === 'fechado' || !synced || synced.includes(c.id));
  const now = new Date().toISOString();
  for (const status of ['em_conversa', 'contatado'] as const) {
    const ids = rows.filter((c) => (status === 'em_conversa') === !!c.responded_at).map((c) => c.id);
    if (!ids.length) continue;
    const res = await db.from('contacts').update({ status, status_at: now, changed_by: by }).in('id', ids);
    if (res.error) throw new Error(res.error.message);
  }
}

const CLOSED: CommercialStage[] = ['ganho', 'perdido'];

/** Muda a etapa e registra. Qualificado põe na fila as imagens do Instagram; Ganho e Perdido levam os contatos junto, e a saída manual deles os traz de volta. */
export async function moveEntry(db: Db, leadId: string, to: CommercialStage, opts: { by: string | null; automatico: boolean; lostReason?: string | null }): Promise<PipelineEntry> {
  const entry = await requireEntry(db, leadId);
  if (entry.stage === to) return entry;
  const patch = { stage: to, lost_reason: to === 'perdido' ? (opts.lostReason ?? null) : null };
  // Só se ninguém mudou a etapa no meio: senão fica a mudança do outro, sem evento nem efeitos.
  const { data, error } = await db.from('pipeline_entries').update(patch).eq('id', entry.id).eq('stage', entry.stage).select();
  if (error) throw new Error(error.message);
  const moved = ((data as PipelineEntry[] | null) ?? [])[0];
  if (!moved) return requireEntry(db, leadId);
  if (!opts.automatico && CLOSED.includes(entry.stage)) await reopenContacts(db, leadId, entry.stage, opts.by);
  // Qualificado: o worker salva no R2 a foto de perfil e os posts do Instagram (pula quem não tem ou já salvou).
  if (to === 'qualificado') await enqueueJob(db, { type: INSTAGRAM_MEDIA_JOB, payload: { lead_id: leadId }, dedupeKey: `${INSTAGRAM_MEDIA_JOB}:${leadId}` });
  const contatos = CLOSED.includes(to) ? await syncContacts(db, leadId, to === 'ganho' ? 'fechado' : 'perdido', opts.by) : undefined;
  await logStage(db, leadId, { from: entry.stage, to, by: opts.by, automatico: opts.automatico, ...(contatos ? { contatos } : {}) });
  return moved;
}

/** Avanço por um acontecimento (envio, resposta, material, fechamento, pedido para parar). `null` se não mudou. */
export async function advanceEntry(db: Db, leadId: string, trigger: AutoTrigger, by: string | null = null): Promise<PipelineEntry | null> {
  let entry = await getEntry(db, leadId);
  if (!entry) {
    const { data, error } = await db.from('leads').select('id, stage, responsible_id').eq('id', leadId).maybeSingle();
    if (error) throw new Error(error.message);
    const lead = data as Pick<Lead, 'id' | 'stage' | 'responsible_id'> | null;
    if (!lead || OUTSIDE.includes(lead.stage)) return null;
    entry = await ensureEntry(db, lead, { by });
  }
  const to = stageAfter(entry.stage, trigger);
  if (!to) return null;
  // Resposta de um perdido só reabre quem não pediu para parar nem foi descartado ou bloqueado.
  if (entry.stage === 'perdido' && trigger === 'resposta' && !(await canReopen(db, entry))) return null;
  return moveEntry(db, leadId, to, { by, automatico: true });
}

async function canReopen(db: Db, entry: PipelineEntry): Promise<boolean> {
  if (entry.lost_reason === OPT_OUT_LOST_REASON) return false;
  const { data, error } = await db.from('leads').select('stage').eq('id', entry.lead_id).maybeSingle();
  if (error) throw new Error(error.message);
  const stage = (data as Pick<Lead, 'stage'> | null)?.stage;
  return !!stage && stage !== 'descartado' && stage !== 'nao_contatar';
}

/** Acompanha na Comercial a mudança de etapa do lead (chamado por moveLead). */
export async function syncEntryWithLead(db: Db, lead: Pick<Lead, 'id' | 'stage'> & Partial<Pick<Lead, 'responsible_id'>>, to: LeadStage, opts: { by: string | null; automatico: boolean; lostReason?: string }) {
  if (to === 'descartado') {
    const entry = await getEntry(db, lead.id);
    if (entry && entry.stage !== 'perdido') await moveEntry(db, lead.id, 'perdido', { ...opts, lostReason: DISCARD_REASON });
    return;
  }
  if (to === 'nao_contatar') {
    const entry = await getEntry(db, lead.id);
    if (!entry) return;
    const reason = opts.lostReason ?? BLOCK_REASON;
    const next = stageAfter(entry.stage, 'parou');
    if (next) await moveEntry(db, lead.id, next, { by: opts.by, automatico: opts.automatico, lostReason: reason });
    // Já perdido (ex.: bloqueado no painel) e agora a pessoa pediu para parar: só troca o motivo, sem outro evento.
    else if (entry.stage === 'perdido' && reason === OPT_OUT_LOST_REASON && entry.lost_reason !== reason) {
      const res = await db.from('pipeline_entries').update({ lost_reason: reason }).eq('id', entry.id).eq('stage', 'perdido');
      if (res.error) throw new Error(res.error.message);
    }
    return;
  }
  // Só entra pela Revisão ou ao restaurar (descartado ou não contatar de volta ao quadro); as outras etapas antigas não mexem na Comercial.
  const restoring = RESTORED_FROM.includes(lead.stage) && BOARD.includes(to);
  if (to !== 'revisar' && !restoring) return;
  const entry = await ensureEntry(db, { id: lead.id, responsible_id: lead.responsible_id ?? null }, { by: opts.by });
  // A restauração traz de volta a entrada perdida pelo descarte ou pelo bloqueio; perdido por outro motivo fica.
  // Descartado que voltou à análise (reprocess-leads) e passou nela de novo também volta.
  const reanalysed = lead.stage === 'analisando' && entry.lost_reason === DISCARD_REASON;
  if (entry.stage === 'perdido' && ((restoring && (entry.lost_reason === DISCARD_REASON || entry.lost_reason === BLOCK_REASON)) || reanalysed)) {
    await moveEntry(db, lead.id, 'novo_lead', { by: opts.by, automatico: opts.automatico });
  }
}

/** Troca o responsável da entrada e registra em responsible_events (como a troca no lead). Só membro do workspace. */
export async function setEntryResponsible(db: Db, leadId: string, userId: string | null, by: string): Promise<void> {
  const entry = await requireEntry(db, leadId);
  if (entry.responsible_id === userId) return;
  if (userId) {
    const { data, error } = await db.from('workspace_members').select('user_id').eq('workspace_id', entry.workspace_id).eq('user_id', userId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('Essa pessoa não é membro do workspace.');
  }
  const { error } = await db.from('pipeline_entries').update({ responsible_id: userId }).eq('id', entry.id);
  if (error) throw new Error(error.message);
  const res = await db.from('responsible_events').insert({ workspace_id: entry.workspace_id, lead_id: leadId, from_id: entry.responsible_id, to_id: userId, by_id: by });
  if (res.error) throw new Error(res.error.message);
}

/**
 * Cria a entrada de quem está em revisar sem ela (lead que o worker ou o web antigos levaram a revisar na janela do
 * deploy, ou um ensureEntry que falhou em moveLead). Chamado ao abrir a Pipeline; devolve quantas criou.
 */
export async function ensureMissingEntries(db: Db): Promise<number> {
  const [leads, entries] = await Promise.all([
    fetchAll<Pick<Lead, 'id' | 'responsible_id'>>((from, to) => db.from('leads').select('id, responsible_id').eq('stage', 'revisar').order('id').range(from, to)),
    fetchAll<{ lead_id: string }>((from, to) => db.from('pipeline_entries').select('lead_id').eq('pipeline', 'comercial').order('lead_id').range(from, to)),
  ]);
  const has = new Set(entries.map((e) => e.lead_id));
  const missing = leads.filter((l) => !has.has(l.id));
  for (const lead of missing) await ensureEntry(db, lead);
  return missing.length;
}

/** Entradas da Comercial com o lead. `origin`: id do batch do lead, ou 'manual' para os sem batch. */
export async function listEntries(db: Db, f: { origin?: string; responsible?: string } = {}): Promise<(PipelineEntry & { lead: Lead })[]> {
  const entries = await fetchAll<PipelineEntry>((from, to) => {
    let q = db.from('pipeline_entries').select().eq('pipeline', 'comercial');
    if (f.responsible) q = q.eq('responsible_id', f.responsible);
    return q.order('stage_changed_at', { ascending: true }).order('id').range(from, to);
  });
  const ids = entries.map((e) => e.lead_id);
  const leads = new Map<string, Lead>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await db.from('leads').select().in('id', ids.slice(i, i + CHUNK));
    if (error) throw new Error(error.message);
    for (const l of data as Lead[]) leads.set(l.id, l);
  }
  const matches = (l: Lead) => !f.origin || (f.origin === 'manual' ? !l.batch_id : l.batch_id === f.origin);
  return entries.flatMap((e) => {
    const lead = leads.get(e.lead_id);
    return lead && matches(lead) ? [{ ...e, lead }] : [];
  });
}
