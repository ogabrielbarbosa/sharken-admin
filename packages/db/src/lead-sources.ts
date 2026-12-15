import { batchName, MANUAL_LOCATION, type Batch, type NewLeadInput } from '@lps/domain';
import type { Db } from './client';
import { createLead } from './lead-edit';
import { createManualBatch } from './batches';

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

export type CreatedLead = { ok: true; id: string; known: boolean } | { ok: false; error: string };

/** Cria vários leads (como o Novo lead da tela), um por vez; o erro de um não para os outros. */
export async function createLeadsFromSource(db: Db, inputs: NewLeadInput[], opts: { batchId: string | null; by: string; via?: string }): Promise<CreatedLead[]> {
  if (inputs.length > MAX_LEADS_PER_CALL) throw new Error(`No máximo ${MAX_LEADS_PER_CALL} leads por vez.`);
  const out: CreatedLead[] = [];
  for (const input of inputs) {
    const r = await createLead(db, input, opts);
    out.push('error' in r ? { ok: false, error: r.error } : { ok: true, ...r });
  }
  return out;
}
