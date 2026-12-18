import { batchName, MANUAL_LOCATION, type AgentLeadData, type Batch, type NewLeadInput } from '@lps/domain';
import type { Db } from './client';
import { createLead, type CreateLeadOpts } from './lead-edit';
import { createManualBatch, deleteBatch, getBatch } from './batches';

/** Leads por chamada de criação em lote (cada um faz uma consulta de duplicados e põe a análise na fila). */
export const MAX_LEADS_PER_CALL = 50;
/** Tipo de negócio de uma fonte criada sem um. */
const DEFAULT_SOURCE_NICHE = 'Vários';

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('pt-BR') === b.trim().toLocaleLowerCase('pt-BR');

/** Fontes personalizadas: os batches manuais do workspace, mais novos primeiro. */
export async function listLeadSources(db: Db): Promise<Batch[]> {
  const { data, error } = await db.from('batches').select().eq('location', MANUAL_LOCATION).order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return data as Batch[];
}

/** Acha a fonte pelo nome (sem diferenciar maiúsculas) ou cria um batch manual com esse nome. */
export async function ensureLeadSource(db: Db, name: string, businessType?: string | null): Promise<{ batch: Batch; created: boolean }> {
  const clean = name.trim();
  if (!clean) throw new Error('O nome da fonte está vazio.');
  const found = (await listLeadSources(db)).find((b) => sameName(batchName(b), clean));
  if (found) return { batch: found, created: false };
  return { batch: await createManualBatch(db, businessType?.trim() || DEFAULT_SOURCE_NICHE, clean), created: true };
}

export type CreatedLead = { ok: true; id: string; known: boolean; updated: boolean } | { ok: false; error: string };
/** Um lead do lote: os campos do Novo lead e, opcionalmente, o que o agente de prospecção já coletou. */
export type LeadSourceItem = NewLeadInput & { agent?: AgentLeadData };

/** Cria vários leads (como o Novo lead da tela), um por vez; o erro de um não para os outros. */
export async function createLeadsFromSource(db: Db, items: LeadSourceItem[], opts: Omit<CreateLeadOpts, 'agent'>): Promise<CreatedLead[]> {
  if (items.length > MAX_LEADS_PER_CALL) throw new Error(`No máximo ${MAX_LEADS_PER_CALL} leads por vez.`);
  const out: CreatedLead[] = [];
  for (const { agent, ...input } of items) {
    try {
      const r = await createLead(db, input, { ...opts, agent });
      out.push('error' in r ? { ok: false, error: r.error } : { ok: true, ...r });
    } catch (e) {
      out.push({ ok: false, error: friendly((e as Error).message) });
    }
  }
  return out;
}

const friendly = (message: string) =>
  /duplicate key|unique/i.test(message) ? 'Outro lead do workspace já tem esse Google, Instagram ou site.' : 'Erro ao gravar o lead.';

// --- Exclusão (MCP apagar_leads e apagar_batch) ---

export type DeletedLead = { id: string; result: 'apagado' | 'mantido' | 'nao_encontrado'; reason?: string; storagePaths?: string[] };

/**
 * Lead que já teve contato ou virou cliente não é apagado: a conversa, o email, a ligação, a página e o cliente
 * ficariam sem o negócio.
 */
async function keepReason(db: Db, leadId: string): Promise<string | null> {
  const checks: [string, string][] = [
    ['contacts', 'tem conversa no WhatsApp'], ['emails', 'tem email'], ['calls', 'tem ligação registrada'],
    ['clients', 'virou cliente'], ['pages', 'tem página publicada'],
  ];
  for (const [table, reason] of checks) {
    const { count, error } = await db.from(table).select('id', { count: 'exact', head: true }).eq('lead_id', leadId);
    if (error) throw new Error(error.message);
    if (count) return reason;
  }
  return null;
}

async function removeLeadRows(db: Db, leadId: string): Promise<string[]> {
  const assets = await db.from('lead_assets').select('storage_path').eq('lead_id', leadId).not('storage_path', 'is', null);
  if (assets.error) throw new Error(assets.error.message);
  // Tarefas da fila desse lead (análise, imagens) não têm mais o que fazer.
  const jobs = await db.from('jobs').delete().eq('payload->>lead_id', leadId).neq('status', 'executando');
  if (jobs.error) throw new Error(jobs.error.message);
  const { error } = await db.from('leads').delete().eq('id', leadId);
  if (error) throw new Error(error.message);
  return (assets.data as { storage_path: string }[]).map((a) => a.storage_path);
}

/** Apaga os leads (com o histórico, a Comercial e as estratégias deles), menos os que já tiveram contato. */
export async function deleteLeads(db: Db, ids: string[]): Promise<DeletedLead[]> {
  if (ids.length > MAX_LEADS_PER_CALL) throw new Error(`No máximo ${MAX_LEADS_PER_CALL} leads por vez.`);
  const out: DeletedLead[] = [];
  for (const id of [...new Set(ids)]) {
    const { data, error } = await db.from('leads').select('id').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) { out.push({ id, result: 'nao_encontrado' }); continue; }
    const reason = await keepReason(db, id);
    if (reason) { out.push({ id, result: 'mantido', reason }); continue; }
    out.push({ id, result: 'apagado', storagePaths: await removeLeadRows(db, id) });
  }
  return out;
}

export type DeletedBatch = { batch: string; apagados: number; mantidos: { id: string; nome: string }[]; storagePaths: string[] };

/**
 * Apaga o batch pela mesma regra do painel (`deleteBatch`): os leads que só ele encontrou vão junto; o que também está
 * em outro batch fica nesse outro, e o que já tem conversa ou cliente fica sem batch. Devolve quantos saíram e quem ficou.
 */
export async function deleteBatchWithReport(db: Db, batchId: string): Promise<DeletedBatch | { error: string }> {
  const batch = await getBatch(db, batchId);
  if (!batch) return { error: 'Batch não encontrado.' };
  if (batch.status === 'buscando') return { error: 'O batch ainda está buscando no Apify. Espere terminar para apagar.' };
  const { data: links, error } = await db.from('batch_leads').select('lead_id').eq('batch_id', batchId);
  if (error) throw new Error(error.message);
  const ids = (links as { lead_id: string }[]).map((l) => l.lead_id);
  const { storagePaths } = await deleteBatch(db, batchId);
  const { data: left, error: e2 } = ids.length ? await db.from('leads').select('id, name').in('id', ids) : { data: [], error: null };
  if (e2) throw new Error(e2.message);
  const mantidos = (left as { id: string; name: string }[]).map((l) => ({ id: l.id, nome: l.name }));
  return { batch: batchName(batch), apagados: ids.length - mantidos.length, mantidos, storagePaths };
}
