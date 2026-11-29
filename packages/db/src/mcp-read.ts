import {
  columnOf,
  PIPELINE_COLUMNS,
  type Batch,
  type BatchStatus,
  type ChatState,
  type Contact,
  type ContactStatus,
  type Flow,
  type Lead,
  type LeadAsset,
  type LeadStage,
  type Message,
  type PipelineColumn,
  batchName,
  COMMERCIAL_STAGES,
  type CommercialStage,
} from '@lps/domain';
import type { Db } from './client';
import { fetchAll } from './fetch-all';
import type { Workspace } from './scope';

/**
 * Leituras do MCP. Recebem o cliente sem `scopeDb` (já passado por `readOnlyDb`) e filtram cada consulta,
 * explicitamente, pelos workspaces a que o usuário tem acesso. Nunca leem cobrança, convites, jobs nem clientes.
 */
export type Access = { userId: string; isAdmin: boolean; workspaces: Pick<Workspace, 'id' | 'name' | 'slug' | 'role'>[] };

export type LeadSummary = {
  id: string;
  workspace: string;
  /** Batch de origem; null quando o lead não tem um. */
  batch_id: string | null;
  /** Todos os batches em que o lead aparece; vazio = lead sem batch. */
  batches: { id: string; label: string }[];
  source: 'google' | 'instagram' | 'manual';
  email: string | null;
  rating: number | null;
  reviews_count: number;
  site_status: string | null;
  maps_url: string | null;
  name: string;
  /** Coluna do quadro antigo (pela etapa do lead). */
  column: PipelineColumn;
  stage: LeadStage;
  /** Etapa na Pipeline Comercial; null para quem ainda não entrou nela (ex.: em análise). */
  comercial: CommercialStage | null;
  flow: Flow | null;
  score: number | null;
  city: string | null;
  business_type: string | null;
  phone: string | null;
  website_url: string | null;
  instagram_url: string | null;
  has_instagram_media: boolean;
  page_url: string | null;
  loom_url: string | null;
  contacts: number;
  created_at: string;
  stage_changed_at: string;
};

const LIST_LIMIT = 50;
const LIST_MAX = 200;
const MESSAGES_LIMIT = 100;
const MESSAGES_MAX = 500;
/** Listas de ids no `in` vão em pedaços para a URL da REST não estourar (uuid ~37 bytes; 100 ≈ 4 KB). */
const IN_CHUNK = 100;

const SUMMARY_COLUMNS =
  'id, workspace_id, batch_id, name, stage, flow, score, city, business_type, phone_e164, phone_raw, website_url, instagram_url, instagram_media, page_url, loom_url, stage_changed_at, email, rating, reviews_count, site_status, maps_url, place_id, created_at';

type SummaryRow = Pick<Lead, 'id' | 'batch_id' | 'name' | 'stage' | 'flow' | 'score' | 'city' | 'business_type' | 'phone_e164' | 'phone_raw' | 'website_url' | 'instagram_url' | 'instagram_media' | 'page_url' | 'loom_url' | 'stage_changed_at' | 'email' | 'rating' | 'reviews_count' | 'site_status' | 'maps_url' | 'place_id' | 'created_at'> & { workspace_id: string };

/** Filtro de coluna do MCP: uma etapa da Comercial ou uma coluna do quadro antigo. `qualificado` é a da Comercial. */
export type McpColumn = CommercialStage | PipelineColumn;
export const MCP_COLUMNS = [...new Set<McpColumn>([...COMMERCIAL_STAGES.map((s) => s.key), ...PIPELINE_COLUMNS.map((c) => c.key)])];
const commercialOf = (column?: McpColumn): CommercialStage | null =>
  COMMERCIAL_STAGES.find((s) => s.key === column)?.key ?? null;
const legacyStages = (column: McpColumn): LeadStage[] => PIPELINE_COLUMNS.find((c) => c.key === column)?.stages ?? [];

/** Restringe ao workspace pedido (id ou slug) ou devolve todos os acessíveis; pedido fora do acesso → []. */
export function workspaceFilter(access: Access, workspace?: string): string[] {
  if (!workspace) return access.workspaces.map((w) => w.id);
  return access.workspaces.filter((w) => w.id === workspace || w.slug === workspace).map((w) => w.id);
}

const nameOf = (access: Access, workspaceId: string) => access.workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId;

const clamp = (n: number | undefined, fallback: number, max: number) =>
  Math.min(Math.max(1, Math.floor(n ?? fallback)), max);

const encodeCursor = (offset: number) => btoa(`o:${offset}`);
function decodeCursor(cursor?: string): number {
  if (!cursor) return 0;
  let text = '';
  try {
    text = atob(cursor);
  } catch {
    // cai no erro abaixo
  }
  const n = text.startsWith('o:') ? Number(text.slice(2)) : NaN;
  if (!Number.isInteger(n) || n < 0) throw new Error('Cursor inválido.');
  return n;
}

/** Pede uma linha a mais para saber se há próxima página. */
function page<T>(rows: T[], offset: number, limit: number): { items: T[]; next: string | null } {
  return { items: rows.slice(0, limit), next: rows.length > limit ? encodeCursor(offset + limit) : null };
}

const emptyColumns = <T>(make: () => T) =>
  Object.fromEntries(PIPELINE_COLUMNS.map((c) => [c.key, make()])) as Record<PipelineColumn, T>;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IN_CHUNK) out.push(items.slice(i, i + IN_CHUNK));
  return out;
}

function check<T>({ data, error }: { data: unknown; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data as T;
}

/** Quantos contatos cada lead tem, só nos workspaces acessíveis. */
async function contactCounts(db: Db, ids: string[], leadIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const part of chunks(leadIds)) {
    const rows = check<{ lead_id: string }[]>(await db.from('contacts').select('lead_id').in('workspace_id', ids).in('lead_id', part));
    for (const r of rows) counts.set(r.lead_id, (counts.get(r.lead_id) ?? 0) + 1);
  }
  return counts;
}

/** Etapa de cada lead na Comercial, só nos workspaces acessíveis. */
async function entriesOf(db: Db, ids: string[], leadIds: string[]): Promise<Map<string, CommercialStage>> {
  const stages = new Map<string, CommercialStage>();
  for (const part of chunks(leadIds)) {
    const rows = check<{ lead_id: string; stage: CommercialStage }[]>(await db.from('pipeline_entries').select('lead_id, stage')
      .in('workspace_id', ids).eq('pipeline', 'comercial').in('lead_id', part));
    for (const r of rows) stages.set(r.lead_id, r.stage);
  }
  return stages;
}

/** Batches em que cada lead aparece, só nos workspaces acessíveis. */
async function batchesOf(db: Db, ids: string[], leadIds: string[]): Promise<Map<string, { id: string; label: string; source: string }[]>> {
  const links: { lead_id: string; batch_id: string }[] = [];
  for (const part of chunks(leadIds)) {
    links.push(...await fetchAll<{ lead_id: string; batch_id: string }>((from, to) =>
      db.from('batch_leads').select('lead_id, batch_id').in('workspace_id', ids).in('lead_id', part).order('lead_id').order('batch_id').range(from, to)));
  }
  const batches = new Map<string, { id: string; label: string; source: string }>();
  for (const part of chunks([...new Set(links.map((l) => l.batch_id))])) {
    for (const b of check<{ id: string; name: string | null; location: string; business_type: string; source: string }[]>(await db.from('batches').select('id, name, location, business_type, source').in('workspace_id', ids).in('id', part))) {
      batches.set(b.id, { id: b.id, label: batchName(b), source: b.source });
    }
  }
  const out = new Map<string, { id: string; label: string; source: string }[]>();
  for (const l of links) {
    const b = batches.get(l.batch_id);
    if (b) out.set(l.lead_id, [...(out.get(l.lead_id) ?? []), b]);
  }
  return out;
}

async function summarize(db: Db, access: Access, ids: string[], rows: SummaryRow[]): Promise<LeadSummary[]> {
  const leadIds = rows.map((r) => r.id);
  const [counts, batches, entries] = await Promise.all([contactCounts(db, ids, leadIds), batchesOf(db, ids, leadIds), entriesOf(db, ids, leadIds)]);
  return rows.map((r) => ({
    id: r.id,
    workspace: nameOf(access, r.workspace_id),
    batch_id: r.batch_id,
    batches: (batches.get(r.id) ?? []).map(({ id, label }) => ({ id, label })),
    source: sourceOf(batches.get(r.id)?.find((b) => b.id === r.batch_id)?.source),
    email: r.email,
    rating: r.rating,
    reviews_count: r.reviews_count,
    site_status: r.site_status,
    maps_url: r.maps_url ?? null,
    name: r.name,
    column: columnOf(r.stage),
    stage: r.stage,
    comercial: entries.get(r.id) ?? null,
    flow: r.flow,
    score: r.score,
    city: r.city,
    business_type: r.business_type,
    phone: r.phone_e164 ?? r.phone_raw,
    website_url: r.website_url,
    instagram_url: r.instagram_url,
    has_instagram_media: (r.instagram_media?.length ?? 0) > 0,
    page_url: r.page_url,
    loom_url: r.loom_url,
    contacts: counts.get(r.id) ?? 0,
    created_at: r.created_at,
    stage_changed_at: r.stage_changed_at,
  }));
}

/** De onde o lead veio: a fonte do batch de origem; sem batch, foi cadastrado à mão. */
const sourceOf = (batchSource?: string): LeadSummary['source'] => (batchSource === 'maps' ? 'google' : batchSource?.startsWith('instagram') ? 'instagram' : 'manual');

/** Vírgula, parênteses e curingas têm sentido na sintaxe do filtro; saem da busca. */
const cleanSearch = (s?: string) => s?.replace(/[,()%*"\\]/g, ' ').trim();

export async function mcpListBatches(
  db: Db,
  access: Access,
  o: { workspace?: string; status?: BatchStatus; limit?: number },
): Promise<(Batch & { workspace: string; columns: Record<PipelineColumn, number> })[]> {
  const ids = workspaceFilter(access, o.workspace);
  if (!ids.length) return [];
  let query = db.from('batches').select('*').in('workspace_id', ids);
  if (o.status) query = query.eq('status', o.status);
  const batches = check<Batch[]>(await query.order('created_at', { ascending: false }).limit(clamp(o.limit, LIST_LIMIT, LIST_MAX)));
  if (!batches.length) return [];

  const columns = new Map(batches.map((b) => [b.id, emptyColumns(() => 0)]));
  for (const part of chunks(batches.map((b) => b.id))) {
    const links = await fetchAll<{ batch_id: string; lead_id: string }>((from, to) =>
      db.from('batch_leads').select('batch_id, lead_id').in('workspace_id', ids).in('batch_id', part).order('batch_id').order('lead_id').range(from, to),
    );
    const stageOf = new Map<string, LeadStage>();
    for (const leadPart of chunks([...new Set(links.map((l) => l.lead_id))])) {
      for (const l of check<{ id: string; stage: LeadStage }[]>(await db.from('leads').select('id, stage').in('workspace_id', ids).in('id', leadPart))) stageOf.set(l.id, l.stage);
    }
    for (const l of links) if (stageOf.has(l.lead_id)) columns.get(l.batch_id)![columnOf(stageOf.get(l.lead_id)!)] += 1;
  }
  return batches.map((b) => ({ ...b, workspace: nameOf(access, b.workspace_id), columns: columns.get(b.id)! }));
}

/** Leads de um batch (pela ligação lead–batch), por pontuação. */
async function batchRows(db: Db, ids: string[], batchId: string): Promise<SummaryRow[]> {
  const links = await fetchAll<{ lead_id: string }>((from, to) =>
    db.from('batch_leads').select('lead_id').in('workspace_id', ids).eq('batch_id', batchId).order('lead_id').range(from, to));
  const rows: SummaryRow[] = [];
  for (const part of chunks(links.map((l) => l.lead_id))) rows.push(...check<SummaryRow[]>(await db.from('leads').select(SUMMARY_COLUMNS).in('workspace_id', ids).in('id', part)));
  return rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.id.localeCompare(b.id));
}

export async function mcpGetBatch(
  db: Db,
  access: Access,
  batchId: string,
): Promise<{ batch: Batch & { workspace: string }; columns: Record<PipelineColumn, LeadSummary[]> } | null> {
  const ids = workspaceFilter(access);
  if (!ids.length) return null;
  const batch = check<Batch | null>(await db.from('batches').select('*').in('workspace_id', ids).eq('id', batchId).maybeSingle());
  if (!batch) return null;
  const rows = await batchRows(db, ids, batchId);
  const columns = emptyColumns<LeadSummary[]>(() => []);
  for (const lead of await summarize(db, access, ids, rows)) columns[lead.column].push(lead);
  return { batch: { ...batch, workspace: nameOf(access, batch.workspace_id) }, columns };
}

export async function mcpListLeads(
  db: Db,
  access: Access,
  o: { batchId?: string; noBatch?: boolean; column?: McpColumn; workspace?: string; search?: string; limit?: number; cursor?: string },
): Promise<{ leads: LeadSummary[]; next: string | null }> {
  const ids = workspaceFilter(access, o.workspace);
  if (!ids.length) return { leads: [], next: null };
  const limit = clamp(o.limit, LIST_LIMIT, LIST_MAX);
  const offset = decodeCursor(o.cursor);
  const term = cleanSearch(o.search);
  const commercial = commercialOf(o.column);
  if (o.batchId) {
    // Os leads do batch vêm pela ligação lead–batch (um lead pode estar em vários); o resto é filtrado aqui.
    const stages = o.column && !commercial ? legacyStages(o.column) : null;
    const plain = (v: string | null) => (v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    let all = (await batchRows(db, ids, o.batchId))
      .filter((r) => !stages || stages.includes(r.stage))
      .filter((r) => !term || plain(r.name).includes(plain(term)) || plain(r.city).includes(plain(term)));
    if (commercial) {
      const entries = await entriesOf(db, ids, all.map((r) => r.id));
      all = all.filter((r) => entries.get(r.id) === commercial);
    }
    const { items, next } = page(all.slice(offset, offset + limit + 1), offset, limit);
    return { leads: await summarize(db, access, ids, items), next };
  }
  const select = [
    SUMMARY_COLUMNS,
    ...(o.noBatch ? ['found:batch_leads(batch_id)'] : []),
    ...(commercial ? ['entry:pipeline_entries!inner(stage)'] : []),
  ].join(', ');
  let query = db.from('leads').select(select).in('workspace_id', ids);
  if (o.noBatch) query = query.is('found', null);
  if (commercial) query = query.eq('entry.pipeline', 'comercial').eq('entry.stage', commercial);
  else if (o.column) query = query.in('stage', legacyStages(o.column));
  if (term) query = query.or(`name.ilike.%${term}%,city.ilike.%${term}%`);
  const rows = check<SummaryRow[]>((await query
    .order('score', { ascending: false, nullsFirst: false }).order('id').range(offset, offset + limit)) as never);
  const { items, next } = page(rows, offset, limit);
  return { leads: await summarize(db, access, ids, items), next };
}

export async function mcpGetLead(
  db: Db,
  access: Access,
  leadId: string,
): Promise<{ lead: Lead; workspace: string; comercial: CommercialStage | null; assets: LeadAsset[]; contacts: Contact[]; batches: { id: string; label: string }[]; history: { created_at: string; type: string; data: unknown }[] } | null> {
  const ids = workspaceFilter(access);
  if (!ids.length) return null;
  const lead = check<(Lead & { workspace_id: string }) | null>(await db.from('leads').select('*').in('workspace_id', ids).eq('id', leadId).maybeSingle());
  if (!lead) return null;
  const assets = check<LeadAsset[]>(await db.from('lead_assets').select('*').in('workspace_id', ids).eq('lead_id', leadId).eq('status', 'pronto').order('created_at'));
  const contacts = check<Contact[]>(await db.from('contacts').select('*').in('workspace_id', ids).eq('lead_id', leadId).order('created_at'));
  const batches = ((await batchesOf(db, ids, [leadId])).get(leadId) ?? []).map(({ id, label }) => ({ id, label }));
  const history = check<{ created_at: string; type: string; data: unknown }[]>(await db.from('events').select('created_at, type, data').in('workspace_id', ids).eq('lead_id', leadId).order('created_at', { ascending: false }).limit(50));
  const comercial = (await entriesOf(db, ids, [leadId])).get(leadId) ?? null;
  return { lead, workspace: nameOf(access, lead.workspace_id), comercial, assets, contacts, batches, history };
}

export async function mcpListChats(
  db: Db,
  access: Access,
  o: { workspace?: string; state?: ChatState; status?: ContactStatus; batchId?: string; limit?: number; cursor?: string },
): Promise<{ chats: (Contact & { workspace: string; lead: { id: string; name: string } | null })[]; next: string | null }> {
  const ids = workspaceFilter(access, o.workspace);
  if (!ids.length) return { chats: [], next: null };
  const limit = clamp(o.limit, LIST_LIMIT, LIST_MAX);
  const offset = decodeCursor(o.cursor);
  let query = db.from('contacts').select('*').in('workspace_id', ids);
  if (o.state) query = query.eq('chat_state', o.state);
  if (o.status) query = query.eq('status', o.status);
  if (o.batchId) query = query.eq('batch_id', o.batchId);
  const rows = check<(Contact & { workspace_id: string })[]>(await query
    .order('last_message_at', { ascending: false, nullsFirst: false }).order('id').range(offset, offset + limit));
  const { items, next } = page(rows, offset, limit);

  const leadIds = [...new Set(items.map((c) => c.lead_id).filter((id): id is string => !!id))];
  const leads = new Map<string, { id: string; name: string }>();
  for (const part of chunks(leadIds)) {
    for (const l of check<{ id: string; name: string }[]>(await db.from('leads').select('id, name').in('workspace_id', ids).in('id', part))) {
      leads.set(l.id, { id: l.id, name: l.name });
    }
  }
  return {
    chats: items.map((c) => ({ ...c, workspace: nameOf(access, c.workspace_id), lead: (c.lead_id && leads.get(c.lead_id)) || null })),
    next,
  };
}

export async function mcpGetChat(
  db: Db,
  access: Access,
  contactId: string,
  limit?: number,
): Promise<{ contact: Contact; workspace: string; lead: LeadSummary | null; messages: Message[] } | null> {
  const ids = workspaceFilter(access);
  if (!ids.length) return null;
  const contact = check<(Contact & { workspace_id: string }) | null>(await db.from('contacts').select('*').in('workspace_id', ids).eq('id', contactId).maybeSingle());
  if (!contact) return null;
  // As N mais recentes, devolvidas em ordem cronológica (notas internas incluídas).
  const recent = check<Message[]>(await db.from('messages').select('*').in('workspace_id', ids).eq('contact_id', contactId)
    .neq('direction', 'log').order('at', { ascending: false }).order('id').limit(clamp(limit, MESSAGES_LIMIT, MESSAGES_MAX)));
  let lead: LeadSummary | null = null;
  if (contact.lead_id) {
    const row = check<SummaryRow | null>(await db.from('leads').select(SUMMARY_COLUMNS).in('workspace_id', ids).eq('id', contact.lead_id).maybeSingle());
    if (row) [lead] = await summarize(db, access, ids, [row]);
  }
  return { contact, workspace: nameOf(access, contact.workspace_id), lead, messages: recent.reverse() };
}
