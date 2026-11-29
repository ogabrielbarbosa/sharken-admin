import { parseAddresses, type CallOutcome, type Lead } from '@lps/domain';
import type { Db } from './client';
import { logEvent } from './leads';

const unwrap = <T>({ data, error }: { data: unknown; error: { message: string } | null }): T => {
  if (error) throw new Error(error.message);
  return data as T;
};

// Caixa de email do workspace. Só com o cliente sem escopo (service role): guarda o refresh token.

export type WorkspaceEmail = {
  workspace_id: string;
  updated_at: string;
  provider: 'zoho';
  email_address: string;
  display_name: string | null;
  account_id: string;
  accounts_server: string;
  mail_base: string;
  refresh_token: string;
  access_token: string | null;
  access_expires_at: string | null;
  inbox_folder_id: string | null;
  sent_folder_id: string | null;
  sync_cursor: Record<string, number>;
  synced_at: string | null;
  sync_error: string | null;
  connected_by: string | null;
};

export async function getWorkspaceEmail(db: Db, workspaceId: string) {
  return unwrap<WorkspaceEmail | null>(await db.from('workspace_email').select().eq('workspace_id', workspaceId).maybeSingle());
}
export async function listWorkspaceEmails(db: Db) {
  return unwrap<WorkspaceEmail[]>(await db.from('workspace_email').select());
}
export async function saveWorkspaceEmail(db: Db, row: Omit<WorkspaceEmail, 'updated_at' | 'sync_cursor' | 'synced_at' | 'sync_error'>) {
  // Conta nova começa a leitura do zero (os últimos 30 dias); a mesma conta reconectada continua de onde parou.
  const previous = await getWorkspaceEmail(db, row.workspace_id);
  const same = previous?.account_id === row.account_id;
  unwrap(await db.from('workspace_email').upsert({
    ...row,
    updated_at: new Date().toISOString(),
    sync_cursor: same ? previous!.sync_cursor : {},
    sync_error: null,
  }, { onConflict: 'workspace_id' }));
}
export async function updateWorkspaceEmail(db: Db, workspaceId: string, patch: Partial<WorkspaceEmail>) {
  unwrap(await db.from('workspace_email').update(patch).eq('workspace_id', workspaceId));
}
export async function deleteWorkspaceEmail(db: Db, workspaceId: string) {
  unwrap(await db.from('workspace_email').delete().eq('workspace_id', workspaceId));
}
/** Endereço conectado, sem nada secreto: para as telas. */
export async function workspaceEmailAddress(db: Db, workspaceId: string): Promise<string | null> {
  const { data } = await db.from('workspace_email').select('email_address').eq('workspace_id', workspaceId).maybeSingle();
  return (data as { email_address: string } | null)?.email_address ?? null;
}

// Emails do lead (cliente com escopo).

export type EmailStatus = 'enviando' | 'enviado' | 'erro' | 'devolvido' | 'recebido';
export type EmailRow = {
  id: string;
  created_at: string;
  workspace_id: string;
  lead_id: string;
  direction: 'entrada' | 'saida';
  sent_from: 'painel' | 'zoho' | null;
  status: EmailStatus;
  from_address: string | null;
  to_addresses: string[];
  cc_addresses: string[];
  subject: string | null;
  summary: string | null;
  body_html: string | null;
  external_id: string | null;
  folder_id: string | null;
  thread_id: string | null;
  reply_to_id: string | null;
  sent_by: string | null;
  error: string | null;
  stop_hint: boolean;
  tracked: boolean;
  click_count: number;
  first_clicked_at: string | null;
  at: string;
};
export type NewEmail = Partial<Omit<EmailRow, 'id' | 'created_at' | 'workspace_id'>> & Pick<EmailRow, 'lead_id' | 'direction' | 'status'>;

export async function insertEmail(db: Db, row: NewEmail): Promise<EmailRow> {
  return unwrap<EmailRow>(await db.from('emails').insert(row).select().single());
}
/** Insere sem repetir o mesmo email do Zoho (a sincronização pode ler duas vezes). Devolve null se já existia. */
export async function insertSyncedEmail(db: Db, row: NewEmail & { external_id: string }): Promise<EmailRow | null> {
  const rows = unwrap<EmailRow[]>(await db.from('emails').upsert(row, { onConflict: 'workspace_id,external_id', ignoreDuplicates: true }).select());
  return rows[0] ?? null;
}
export async function updateEmail(db: Db, id: string, patch: Partial<EmailRow>) {
  unwrap(await db.from('emails').update(patch).eq('id', id));
}
export async function getEmail(db: Db, id: string) {
  return unwrap<EmailRow | null>(await db.from('emails').select().eq('id', id).maybeSingle());
}
export async function emailByExternalId(db: Db, externalId: string) {
  return unwrap<EmailRow | null>(await db.from('emails').select().eq('external_id', externalId).maybeSingle());
}
export async function listLeadEmails(db: Db, leadId: string, limit = 200) {
  return unwrap<EmailRow[]>(await db.from('emails').select().eq('lead_id', leadId).order('at', { ascending: false }).limit(limit));
}
/** Lead de uma conversa já conhecida (resposta que veio de outro endereço do mesmo negócio). */
export async function leadOfThread(db: Db, threadId: string): Promise<string | null> {
  const { data } = await db.from('emails').select('lead_id').eq('thread_id', threadId).order('at', { ascending: false }).limit(1);
  return (data as { lead_id: string }[] | null)?.[0]?.lead_id ?? null;
}
/** Envio do painel que a sincronização ainda não ligou ao email do Zoho (o envio não devolve o id). */
export async function unmatchedPanelEmail(db: Db, input: { subject: string | null; to: string[]; at: Date }): Promise<EmailRow | null> {
  const from = new Date(input.at.getTime() - 15 * 60_000).toISOString();
  const until = new Date(input.at.getTime() + 15 * 60_000).toISOString();
  const rows = unwrap<EmailRow[]>(await db.from('emails').select()
    .eq('sent_from', 'painel').eq('status', 'enviado').is('external_id', null).gte('at', from).lte('at', until).order('at'));
  const subject = (input.subject ?? '').trim();
  return rows.find((r) => (r.subject ?? '').trim() === subject && r.to_addresses.some((t) => input.to.includes(t))) ?? null;
}
/** Último email enviado para o endereço que ainda não foi marcado como devolvido. */
export async function lastSentTo(db: Db, address: string): Promise<EmailRow | null> {
  const rows = unwrap<EmailRow[]>(await db.from('emails').select().eq('direction', 'saida').eq('status', 'enviado').contains('to_addresses', [address]).order('at', { ascending: false }).limit(1));
  return rows[0] ?? null;
}
export async function countPanelEmailsSince(db: Db, since: Date): Promise<number> {
  const { count, error } = await db.from('emails').select('id', { count: 'exact', head: true }).eq('sent_from', 'painel').neq('status', 'erro').gte('at', since.toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export type EmailLink = { id: string; email_id: string; url: string; clicks: number; first_clicked_at: string | null };
export async function insertEmailLinks(db: Db, emailId: string, urls: string[]): Promise<EmailLink[]> {
  if (!urls.length) return [];
  return unwrap<EmailLink[]>(await db.from('email_links').insert(urls.map((url) => ({ email_id: emailId, url }))).select());
}
export async function listEmailLinks(db: Db, emailIds: string[]): Promise<EmailLink[]> {
  if (!emailIds.length) return [];
  return unwrap<EmailLink[]>(await db.from('email_links').select().in('email_id', emailIds));
}

/** Leads do workspace com estes e-mails (comparados em minúsculas). */
export async function leadsByEmails(db: Db, addresses: string[]): Promise<Pick<Lead, 'id' | 'email' | 'stage'>[]> {
  const keys = [...new Set(addresses.flatMap(parseAddresses))];
  if (!keys.length) return [];
  return unwrap<Pick<Lead, 'id' | 'email' | 'stage'>[]>(await db.from('leads').select('id, email, stage').in('email_key', keys));
}

/** Endereço na lista de não contatar (global). */
export async function isEmailBlocked(db: Db, address: string): Promise<boolean> {
  const key = parseAddresses(address)[0];
  if (!key) return false;
  const { data } = await db.from('do_not_contact').select('id').eq('email', key).limit(1);
  return !!data?.length;
}

// Ligações.

export type CallRow = {
  id: string;
  created_at: string;
  lead_id: string;
  direction: 'saida' | 'entrada';
  phone: string | null;
  outcome: CallOutcome;
  duration_seconds: number | null;
  note: string | null;
  by_id: string | null;
  at: string;
};

export async function insertCall(db: Db, row: Omit<CallRow, 'id' | 'created_at' | 'at'> & { at?: string }): Promise<CallRow> {
  return unwrap<CallRow>(await db.from('calls').insert(row).select().single());
}
export async function listLeadCalls(db: Db, leadId: string) {
  return unwrap<CallRow[]>(await db.from('calls').select().eq('lead_id', leadId).order('at', { ascending: false }));
}

// Próxima ação (retorno).

export async function setNextAction(db: Db, leadId: string, at: Date | null, note: string | null, by: string | null) {
  unwrap(await db.from('leads').update({ next_action_at: at?.toISOString() ?? null, next_action_note: at ? note?.trim() || null : null }).eq('id', leadId));
  await logEvent(db, leadId, at ? 'retorno_marcado' : 'retorno_concluido', { ...(at ? { quando: at.toISOString(), nota: note?.trim() || null } : {}), por: by });
}

export type DueLead = Pick<Lead, 'id' | 'name' | 'city' | 'next_action_at' | 'next_action_note' | 'responsible_id'>;
/** Leads com retorno até a data, do mais atrasado ao mais novo. */
export async function listDueActions(db: Db, until: Date, limit = 50): Promise<DueLead[]> {
  return unwrap<DueLead[]>(await db.from('leads').select('id, name, city, next_action_at, next_action_note, responsible_id')
    .not('next_action_at', 'is', null).lte('next_action_at', until.toISOString()).order('next_action_at').limit(limit));
}

/** Emails recebidos de leads desde a data, os mais novos primeiro (para a Overview). */
export async function listRecentReplies(db: Db, since: Date, limit = 10) {
  return unwrap<(Pick<EmailRow, 'id' | 'lead_id' | 'subject' | 'summary' | 'at' | 'stop_hint'> & { leads: { name: string } | null })[]>(
    await db.from('emails').select('id, lead_id, subject, summary, at, stop_hint, leads (name)').eq('direction', 'entrada').gte('at', since.toISOString()).order('at', { ascending: false }).limit(limit));
}

// WhatsApp do lead, para a linha do tempo da ficha (as conversas completas ficam no CRM).

export type LeadWhatsAppMessage = { id: string; contact_id: string; direction: 'entrada' | 'saida'; kind: string; body: string | null; sent_by: string | null; at: string };
export async function listLeadWhatsApp(db: Db, leadId: string, limit = 100): Promise<LeadWhatsAppMessage[]> {
  const contacts = unwrap<{ id: string }[]>(await db.from('contacts').select('id').eq('lead_id', leadId));
  if (!contacts.length) return [];
  return unwrap<LeadWhatsAppMessage[]>(await db.from('messages').select('id, contact_id, direction, kind, body, sent_by, at')
    .in('contact_id', contacts.map((c) => c.id)).in('direction', ['entrada', 'saida']).order('at', { ascending: false }).limit(limit));
}
