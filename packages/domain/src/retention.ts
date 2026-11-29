import type { CommercialStage } from './pipelines';
import type { Lead } from './types';

const DAY = 86_400_000;
const RETENTION_DAYS = 180;

type RetentionInput = Pick<Lead, 'created_at' | 'contacted_at' | 'follow_up_at' | 'responded_at'> & { hasClient: boolean; hasContact: boolean; commercial: CommercialStage | null };

/** Em conversa ou depois (menos Perdido): o lead segue vivo e não expira. */
const KEPT: CommercialStage[] = ['em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho'];

export function shouldDeleteLead(lead: RetentionInput, now: Date): boolean {
  // Quem tem contato (conversa no CRM) nunca expira, mesmo em Novo lead (leads antigos do CRM foram para lá).
  if (lead.hasClient || lead.hasContact || lead.responded_at || (lead.commercial !== null && KEPT.includes(lead.commercial))) return false;
  const reference = lead.follow_up_at ?? lead.contacted_at ?? lead.created_at;
  return now.getTime() - new Date(reference).getTime() >= RETENTION_DAYS * DAY;
}

type Embed<T> = T[] | T | null | undefined;
export type RetentionRow = Pick<Lead, 'id' | 'created_at' | 'contacted_at' | 'follow_up_at' | 'responded_at'> & {
  clients?: Embed<{ id: string }>;
  contacts?: Embed<{ id: string }>;
  entries?: Embed<{ stage: CommercialStage }>;
};

const has = (e: Embed<unknown>) => (Array.isArray(e) ? e.length > 0 : !!e);

/**
 * Linhas do cron que expiram. Se um embed (clients, contacts, entries) nem veio na linha (`undefined`),
 * a linha é pulada: um job que apaga falha para o lado seguro.
 */
export function selectExpired<T extends RetentionRow>(rows: T[], now: Date): { expired: T[]; skipped: T[] } {
  const expired: T[] = [];
  const skipped: T[] = [];
  for (const r of rows) {
    if (r.clients === undefined || r.contacts === undefined || r.entries === undefined) { skipped.push(r); continue; }
    const entry = Array.isArray(r.entries) ? r.entries[0] : r.entries;
    if (shouldDeleteLead({ ...r, hasClient: has(r.clients), hasContact: has(r.contacts), commercial: entry?.stage ?? null }, now)) expired.push(r);
  }
  return { expired, skipped };
}
