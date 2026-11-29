import type { CommercialStage, Lead, LeadStage } from '@lps/domain';
import type { Db } from './client';

const COLUMNS = 'id, created_at, batch_id, name, business_type, city, phone_raw, phone_e164, email, rating, reviews_count, place_id, website_url, site_status, instagram_url, stage, score';
export type LeadListRow = Pick<Lead,
  'id' | 'created_at' | 'batch_id' | 'name' | 'business_type' | 'city' | 'phone_raw' | 'phone_e164' | 'email' | 'rating' | 'reviews_count'
  | 'place_id' | 'website_url' | 'site_status' | 'instagram_url' | 'stage' | 'score'> & {
  found: { batch_id: string }[];
  /** Etapa na Pipeline Comercial; nula para quem ainda não entrou nela (ex.: em análise). */
  entry: { stage: CommercialStage } | null;
};

export const LEADS_PAGE = 50;

/**
 * Todos os leads do workspace, do mais novo para o mais antigo, uma página por vez. `batchIds` filtra por onde apareceram;
 * `commercial`, pela etapa na Pipeline Comercial (quem está em análise ou descartado fica de fora, porque a tela mostra essas etapas no lugar);
 * `ids`, a uma lista já escolhida (poucos, uma página: vão na URL da consulta).
 */
export async function listAllLeads(db: Db, f: { q?: string; batchIds?: string[]; noBatch?: boolean; stages?: LeadStage[]; commercial?: CommercialStage[]; ids?: string[]; page: number }): Promise<{ leads: LeadListRow[]; total: number }> {
  if ([f.batchIds, f.commercial, f.ids].some((list) => list && !list.length)) return { leads: [], total: 0 };
  const from = (f.page - 1) * LEADS_PAGE;
  const select = [
    COLUMNS,
    'found:batch_leads(batch_id)',
    `entries:pipeline_entries${f.commercial ? '!inner' : ''}(stage)`,
    ...(f.batchIds ? ['match:batch_leads!inner(batch_id)'] : []),
  ].join(', ');
  let query = db.from('leads').select(select, { count: 'exact' }).eq('entries.pipeline', 'comercial');
  if (f.batchIds) query = query.in('match.batch_id', f.batchIds);
  if (f.commercial) query = query.in('entries.stage', f.commercial).neq('stage', 'analisando').neq('stage', 'descartado');
  // Nenhum vínculo com batch (o batch foi apagado, ou o lead nunca teve um).
  if (f.noBatch) query = query.is('found', null);
  if (f.stages) query = query.in('stage', f.stages);
  if (f.ids) query = query.in('id', f.ids);
  if (f.q) query = query.ilike('name', `%${f.q.replace(/[\\%_]/g, '\\$&')}%`);
  const { data, error, count } = await query.order('created_at', { ascending: false }).order('id').range(from, from + LEADS_PAGE - 1);
  // Página depois do fim.
  if (error?.code === 'PGRST103') return { leads: [], total: count ?? 0 };
  if (error) throw new Error(error.message);
  // `unique (pipeline, lead_id)` não é único só no lead, então o PostgREST devolve uma lista (de no máximo um).
  type Row = Omit<LeadListRow, 'entry'> & { entries: { stage: CommercialStage }[] | { stage: CommercialStage } | null; match?: unknown };
  const leads = (data as unknown as Row[]).map(({ entries, match: _match, ...lead }) => ({ ...lead, entry: (Array.isArray(entries) ? entries[0] : entries) ?? null }));
  return { leads, total: count ?? 0 };
}
