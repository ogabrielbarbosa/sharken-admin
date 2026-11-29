import type { CommercialStage } from './pipelines';
import type { Lead } from './types';

const DAY = 86_400_000;
const RETENTION_DAYS = 180;

type RetentionInput = Pick<Lead, 'created_at' | 'contacted_at' | 'follow_up_at' | 'responded_at'> & { hasClient: boolean; commercial: CommercialStage | null };

/** Em conversa ou depois (menos Perdido): o lead segue vivo e não expira. */
const KEPT: CommercialStage[] = ['em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho'];

export function shouldDeleteLead(lead: RetentionInput, now: Date): boolean {
  if (lead.hasClient || lead.responded_at || (lead.commercial !== null && KEPT.includes(lead.commercial))) return false;
  const reference = lead.follow_up_at ?? lead.contacted_at ?? lead.created_at;
  return now.getTime() - new Date(reference).getTime() >= RETENTION_DAYS * DAY;
}
