import { COMMERCIAL_STAGES, type CommercialStage } from './pipelines';

export type ResultRow = {
  flow: string | null;
  business_type: string | null;
  contacted: boolean;
  opened: boolean;
  replied: boolean;
  sold: boolean;
};

export type Summary = { key: string; contacts: number; opens: number; replies: number; sales: number };
export type FunnelStep = { label: string; count: number; rate: number | null };

function summarize(key: string, rows: ResultRow[]): Summary {
  const contacted = rows.filter((r) => r.contacted);
  return {
    key,
    contacts: contacted.length,
    opens: contacted.filter((r) => r.opened).length,
    replies: contacted.filter((r) => r.replied).length,
    sales: rows.filter((r) => r.sold).length,
  };
}

function groupBy(rows: ResultRow[], keyOf: (r: ResultRow) => string | null): Summary[] {
  const groups = new Map<string, ResultRow[]>();
  for (const row of rows) {
    const key = keyOf(row) ?? 'sem tipo';
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, list]) => summarize(key, list)).sort((a, b) => b.contacts - a.contacts);
}

/** Quantos leads há em cada etapa da Comercial; a taxa é a parte do total que está na pipeline. Sem entrada (nulo) não conta. */
export function commercialFunnel(stages: (CommercialStage | null | undefined)[]): FunnelStep[] {
  const inPipeline = stages.filter((s): s is CommercialStage => !!s);
  return COMMERCIAL_STAGES.map(({ key, label }) => {
    const count = inPipeline.filter((s) => s === key).length;
    return { label, count, rate: inPipeline.length ? Math.round((count / inPipeline.length) * 100) : null };
  });
}

export function summarizeResults(rows: ResultRow[]) {
  return {
    totals: summarize('total', rows),
    byFlow: groupBy(rows.filter((r) => r.contacted), (r) => r.flow),
    byBusinessType: groupBy(rows.filter((r) => r.contacted), (r) => r.business_type),
  };
}

export type Pendency = {
  kind: 'hoje' | 'novos' | 'em_conversa' | 'revisar' | 'cobranca';
  label: string;
  count: number;
  batchIds: string[];
  step?: CommercialStage;
};
type PendingLead = { batch_id: string | null; commercial: CommercialStage | null };
export type CrmCounts = { hoje: number; novos: number; em_conversa: number };

const CRM_PENDENCIES: { kind: 'hoje' | 'novos' | 'em_conversa'; label: string }[] = [
  { kind: 'hoje', label: 'Contatos para hoje' },
  { kind: 'novos', label: 'Contatos novos' },
  { kind: 'em_conversa', label: 'Em conversa' },
];

export function buildPendencies(input: { leads: PendingLead[]; crm: CrmCounts; overdueCharges: number }): Pendency[] {
  const list: Pendency[] = CRM_PENDENCIES.filter((p) => input.crm[p.kind] > 0).map((p) => ({ ...p, count: input.crm[p.kind], batchIds: [] }));
  const toReview = input.leads.filter((l) => l.commercial === 'novo_lead');
  if (toReview.length) list.push({ kind: 'revisar', label: 'Leads para avaliar', step: 'novo_lead', count: toReview.length, batchIds: [...new Set(toReview.map((l) => l.batch_id).filter((b): b is string => !!b))] });
  if (input.overdueCharges) list.push({ kind: 'cobranca', label: 'Cobranças vencidas', count: input.overdueCharges, batchIds: [] });
  return list;
}

export function pendencyHref(p: Pendency): string {
  if (p.kind === 'cobranca') return '/painel/clientes?situacao=em_atraso';
  if (!p.step) return `/painel/crm?aba=${p.kind === 'hoje' ? 'pendente' : 'aberto'}`;
  // Só leads sem batch.
  if (!p.batchIds.length) return `/painel/leads?batch=sem&etapa=${p.step}`;
  return p.batchIds.length === 1 ? `/painel/leads?batch=${p.batchIds[0]}&etapa=${p.step}` : `/painel/leads?etapa=${p.step}`;
}
