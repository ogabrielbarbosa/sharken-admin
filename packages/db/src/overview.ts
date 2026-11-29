import type { CommercialStage, Flow, LeadStage, ResultRow } from '@lps/domain';
import type { Db } from './client';
import { fetchAll } from './fetch-all';

export type OverviewLead = { id: string; batch_id: string | null; stage: LeadStage; flow: Flow | null; business_type: string | null; batches: { location_key: string } | null;
  /** Etapa na Pipeline Comercial; nula para quem ainda não entrou nela. */
  commercial: CommercialStage | null;
};
export type OverviewEvent = { lead_id: string; type: string; created_at: string; data: { kind?: string } | null };

export async function listOverviewLeads(db: Db): Promise<OverviewLead[]> {
  type Row = Omit<OverviewLead, 'commercial'> & { entries: { stage: CommercialStage }[] | { stage: CommercialStage } | null };
  const rows = await fetchAll((from, to) =>
    db.from('leads').select('id, batch_id, stage, flow, business_type, batches!leads_batch_id_fkey(location_key), entries:pipeline_entries(stage)').eq('entries.pipeline', 'comercial').order('id').range(from, to),
  ) as unknown as Row[];
  // `unique (pipeline, lead_id)` volta como lista (de no máximo um).
  return rows.map(({ entries, ...lead }) => ({ ...lead, commercial: (Array.isArray(entries) ? entries[0] : entries)?.stage ?? null }));
}

export function listEventsSince(db: Db, since: Date): Promise<OverviewEvent[]> {
  return fetchAll((from, to) =>
    db.from('events').select('lead_id, type, created_at, data').gte('created_at', since.toISOString()).order('id').range(from, to),
  ) as Promise<OverviewEvent[]>;
}

/** Transforma os eventos de um período em uma linha por lead. */
export function rowsFromEvents(leads: OverviewLead[], events: OverviewEvent[]): ResultRow[] {
  const byLead = new Map<string, Set<string>>();
  for (const e of events) {
    if (!byLead.has(e.lead_id)) byLead.set(e.lead_id, new Set());
    byLead.get(e.lead_id)!.add(e.type);
  }
  return leads.flatMap((lead) => {
    const types = byLead.get(lead.id);
    if (!types) return [];
    return [{
      flow: lead.flow,
      business_type: lead.business_type,
      contacted: types.has('contato_contatado'),
      opened: types.has('abertura'),
      replied: types.has('mensagem_recebida') || types.has('contato_em_conversa'),
      sold: types.has('contato_fechado'),
    }];
  });
}
