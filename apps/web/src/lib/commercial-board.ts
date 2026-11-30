import { COMMERCIAL_STAGES, type CommercialStage, type Lead, type PipelineEntry } from '@lps/domain';

export type BoardEntry = PipelineEntry & { lead: Lead };

const DAY = 86_400_000;
const time = (iso: string) => new Date(iso).getTime();

/**
 * Entradas por coluna, na ordem do quadro: Novo lead pela pontuação (maior primeiro, sem pontuação no fim),
 * as outras pelo tempo na etapa (quem está há mais tempo primeiro).
 */
export function groupEntries<T extends Pick<PipelineEntry, 'id' | 'stage' | 'stage_changed_at'> & { lead: Pick<Lead, 'score'> }>(entries: T[]): Record<CommercialStage, T[]> {
  const out = Object.fromEntries(COMMERCIAL_STAGES.map((s) => [s.key, [] as T[]])) as Record<CommercialStage, T[]>;
  for (const e of entries) out[e.stage]?.push(e);
  const byTime = (a: T, b: T) => time(a.stage_changed_at) - time(b.stage_changed_at) || a.id.localeCompare(b.id);
  for (const s of COMMERCIAL_STAGES) {
    out[s.key].sort(s.key === 'novo_lead' ? (a, b) => (b.lead.score ?? -1) - (a.lead.score ?? -1) || byTime(a, b) : byTime);
  }
  return out;
}

/** "Na etapa desde hoje", "1 dia na etapa", "12 dias na etapa". */
export function daysInStage(since: string, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - time(since)) / DAY));
  if (days === 0) return 'Na etapa desde hoje';
  return `${days} ${days === 1 ? 'dia' : 'dias'} na etapa`;
}

export type MaterialLinkRow = { lead_id: string; kind: 'pagina' | 'video'; sent_at: string | null; first_clicked_at: string | null };
/** O que o card de Material enviado mostra: o primeiro clique de cada material enviado. `null` se nada foi enviado pelo link rastreado. */
export type MaterialOpened = { kind: 'pagina' | 'video'; at: string }[];

export function materialOpened(links: MaterialLinkRow[]): Record<string, MaterialOpened> {
  const out: Record<string, MaterialOpened> = {};
  for (const l of links) {
    if (!l.sent_at) continue;
    const list = (out[l.lead_id] ??= []);
    if (!l.first_clicked_at) continue;
    const same = list.find((o) => o.kind === l.kind);
    if (!same) list.push({ kind: l.kind, at: l.first_clicked_at });
    else if (time(l.first_clicked_at) < time(same.at)) same.at = l.first_clicked_at;
  }
  for (const list of Object.values(out)) list.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'pagina' ? -1 : 1));
  return out;
}

export type PipelineFilters = { origem?: string; responsavel?: string; estrategia?: string };

/** O que o card mostra da estratégia do lead: o nome e o próximo step (com o prazo). */
export type CardStrategy = { name: string; next: string | null; due: string | null; late: boolean };

/** Endereço do quadro com os filtros e, opcionalmente, o lead aberto (e qual material colar). */
/** `lead`: o drawer com a ficha; com `material`, o campo do link; com `conversas`, a lista de conversas do lead. */
export function pipelineHref(filters: PipelineFilters, open: { lead?: string; material?: 'pagina' | 'video'; conversas?: boolean } = {}): string {
  const p = new URLSearchParams();
  if (filters.origem) p.set('origem', filters.origem);
  if (filters.responsavel) p.set('responsavel', filters.responsavel);
  if (filters.estrategia) p.set('estrategia', filters.estrategia);
  if (open.lead) p.set('lead', open.lead);
  if (open.lead && open.material) p.set('material', open.material);
  if (open.lead && open.conversas) p.set('conversas', '1');
  return p.size ? `/painel/pipeline?${p}` : '/painel/pipeline';
}
