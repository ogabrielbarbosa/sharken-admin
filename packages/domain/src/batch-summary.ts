import { COMMERCIAL_STAGES, type CommercialStage } from './pipelines';
import type { LeadStage } from './stages';

export type BatchSummary = { counts: Record<CommercialStage, number>; nextAction: string | null };

/** `commercial`: etapa na Pipeline Comercial; nula para quem ainda não entrou nela (ex.: em análise). */
export function summarizeBatch(leads: { stage: LeadStage; commercial: CommercialStage | null }[]): BatchSummary {
  const counts = Object.fromEntries(COMMERCIAL_STAGES.map((s) => [s.key, 0])) as Record<CommercialStage, number>;
  for (const { commercial } of leads) if (commercial) counts[commercial] += 1;
  const actions: [number, string][] = [
    [counts.novo_lead, 'para avaliar'],
    [counts.em_conversa, 'em conversa'],
    [counts.material_enviado, 'com material enviado'],
  ];
  const next = actions.find(([n]) => n > 0);
  return { counts, nextAction: next ? `${next[0]} ${next[1]}` : null };
}
