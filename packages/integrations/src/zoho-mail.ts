import { getEnv } from '@lps/config';
import {
  advanceEntry, createAdminClient, getEntry, getWorkspaceEmail, insertEmail, insertEmailLinks, insertSyncedEmail, isEmailBlocked, lastSentTo, leadOfThread, leadsByEmails, listWorkspaceEmails,
  logEvent, recordStrategyReply, scopeDb, unmatchedPanelEmail, updateEmail, updateWorkspaceEmail, type Db, type EmailRow, type WorkspaceEmail,
} from '@lps/db';
import {
  bouncedAddresses, extractUrls, htmlToText, isBounceSender, isZohoAccountsServer, looksLikeStopRequest, parseAddresses, stripQuoted, textToEmailHtml, zohoMailBase,
  type Lead,
} from '@lps/domain';

// Zoho Mail pela API REST, com OAuth. Um cliente OAuth (o app do Sharken no Zoho) serve todos os workspaces;
// cada workspace autoriza a própria caixa e o refresh token fica em workspace_email.

export const ZOHO_SCOPES = 'ZohoMail.messages.ALL,ZohoMail.accounts.READ,ZohoMail.folders.READ';
const DEFAULT_ACCOUNTS = 'https://accounts.zoho.com';
export const EMAIL_NOT_CONNECTED = 'Conecte o email em Configurações › Email.';

export function zohoCredentials(source: Record<string, string | undefined> = process.env) {
  const clientId = source.ZOHO_CLIENT_ID;
  const clientSecret = source.ZOHO_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export const zohoRedirectUri = () => `${getEnv().APP_URL.replace(/\/+$/, '')}/api/oauth/zoho/callback`;

export function zohoAuthorizeUrl(state: string): string {
  const creds = zohoCredentials();
  if (!creds) throw new Error('Configure ZOHO_CLIENT_ID e ZOHO_CLIENT_SECRET no .env.');
  const q = new URLSearchParams({
    scope: ZOHO_SCOPES, client_id: creds.clientId, response_type: 'code', access_type: 'offline', prompt: 'consent', redirect_uri: zohoRedirectUri(), state,
  });
  return `${DEFAULT_ACCOUNTS}/oauth/v2/auth?${q}`;
}

type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };

async function tokenRequest(accountsServer: string, params: Record<string, string>): Promise<TokenResponse> {
  if (!isZohoAccountsServer(accountsServer)) throw new Error('Servidor de login do Zoho inválido.');
  const res = await fetch(`${accountsServer}/oauth/v2/token`, { method: 'POST', body: new URLSearchParams(params) });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || body.error || !body.access_token) throw new Error(`O Zoho recusou o acesso${body.error ? ` (${body.error})` : ''}.`);
  return body;
}

type ZohoAccount = { accountId: string; primaryEmailAddress?: string; mailboxAddress?: string; displayName?: string; accountDisplayName?: string; enabled?: boolean };
type ZohoFolder = { folderId: string; folderName: string; folderType?: string };
export type ZohoMessage = {
  messageId: string; threadId?: string; folderId?: string; fromAddress?: string; sender?: string; toAddress?: string; ccAddress?: string;
  subject?: string; summary?: string; receivedTime?: string; sentDateInGMT?: string;
};

/** Troca o código da autorização pela conta: tokens, endereço e as pastas Entrada e Enviados. */
export async function connectZohoMailbox(input: { code: string; accountsServer: string | null }) {
  const creds = zohoCredentials();
  if (!creds) throw new Error('Configure ZOHO_CLIENT_ID e ZOHO_CLIENT_SECRET no .env.');
  const accountsServer = input.accountsServer || DEFAULT_ACCOUNTS;
  const token = await tokenRequest(accountsServer, {
    code: input.code, grant_type: 'authorization_code', client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: zohoRedirectUri(), scope: ZOHO_SCOPES,
  });
  if (!token.refresh_token) throw new Error('O Zoho não devolveu o acesso permanente. Tente conectar de novo.');
  const mailBase = zohoMailBase(accountsServer);
  const call = async <T>(path: string) => zohoFetch<T>(mailBase, token.access_token!, path);
  const accounts = await call<ZohoAccount[]>('/api/accounts');
  const account = accounts.find((a) => a.enabled !== false) ?? accounts[0];
  if (!account) throw new Error('Essa conta do Zoho não tem caixa de email.');
  const folders = await call<ZohoFolder[]>(`/api/accounts/${account.accountId}/folders`);
  const folder = (type: string) => folders.find((f) => f.folderType === type || f.folderName === type)?.folderId ?? null;
  return {
    account_id: String(account.accountId),
    email_address: (account.primaryEmailAddress ?? account.mailboxAddress ?? '').toLowerCase(),
    display_name: account.displayName ?? account.accountDisplayName ?? null,
    accounts_server: accountsServer,
    mail_base: mailBase,
    refresh_token: token.refresh_token,
    access_token: token.access_token!,
    access_expires_at: new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString(),
    inbox_folder_id: folder('Inbox'),
    sent_folder_id: folder('Sent'),
  };
}

export async function revokeZohoToken(conn: Pick<WorkspaceEmail, 'accounts_server' | 'refresh_token'>) {
  if (!isZohoAccountsServer(conn.accounts_server)) return;
  await fetch(`${conn.accounts_server}/oauth/v2/token/revoke?${new URLSearchParams({ token: conn.refresh_token })}`, { method: 'POST' }).catch(() => undefined);
}

class ZohoError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function zohoFetch<T>(mailBase: string, accessToken: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${mailBase}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Zoho-oauthtoken ${accessToken}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  // Os ids do Zoho passam do limite do número no JavaScript: lê como texto antes do JSON.
  const json = JSON.parse(text.replace(/"(messageId|threadId|folderId|accountId)"\s*:\s*(\d{15,})/g, '"$1":"$2"') || '{}') as {
    status?: { code?: number; description?: string }; data?: T & { moreInfo?: string; errorCode?: string };
  };
  if (!res.ok || (json.status?.code && json.status.code >= 300)) {
    const why = json.data?.moreInfo ?? json.data?.errorCode ?? json.status?.description ?? res.statusText;
    throw new ZohoError(`Zoho Mail: ${why}`, res.status);
  }
  return json.data as T;
}

/** Caixa conectada: renova o token quando precisa e grava o novo. */
export function zohoMailbox(conn: WorkspaceEmail, admin: Db = createAdminClient()) {
  let current = conn;
  async function accessToken(force = false): Promise<string> {
    const valid = current.access_token && current.access_expires_at && new Date(current.access_expires_at).getTime() > Date.now() + 60_000;
    if (valid && !force) return current.access_token!;
    const creds = zohoCredentials();
    if (!creds) throw new Error('Configure ZOHO_CLIENT_ID e ZOHO_CLIENT_SECRET no .env.');
    let token: TokenResponse;
    try {
      token = await tokenRequest(current.accounts_server, { refresh_token: current.refresh_token, grant_type: 'refresh_token', client_id: creds.clientId, client_secret: creds.clientSecret });
    } catch {
      throw new Error('O acesso ao Zoho expirou ou foi revogado. Reconecte em Configurações › Email.');
    }
    const patch = { access_token: token.access_token!, access_expires_at: new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString() };
    current = { ...current, ...patch };
    await updateWorkspaceEmail(admin, current.workspace_id, patch);
    return token.access_token!;
  }
  async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
    try {
      return await zohoFetch<T>(current.mail_base, await accessToken(), path, init);
    } catch (err) {
      if (err instanceof ZohoError && err.status === 401) return zohoFetch<T>(current.mail_base, await accessToken(true), path, init);
      throw err;
    }
  }
  const account = `/api/accounts/${current.account_id}`;
  return {
    get address() { return current.email_address; },
    list: (folderId: string, start: number, limit: number) =>
      call<ZohoMessage[]>(`${account}/messages/view?${new URLSearchParams({ folderId, start: String(start), limit: String(limit), sortorder: 'false', includeto: 'true' })}`),
    content: async (folderId: string, messageId: string) =>
      (await call<{ content?: string }>(`${account}/folders/${folderId}/messages/${messageId}/content`)).content ?? '',
    send: (mail: { to: string[]; subject: string; html: string }) =>
      call<{ messageId?: string; threadId?: string } | null>(`${account}/messages`, {
        method: 'POST', body: { fromAddress: current.email_address, toAddress: mail.to.join(','), subject: mail.subject, content: mail.html, mailFormat: 'html' },
      }),
    reply: (messageId: string, mail: { to: string[]; subject: string; html: string }) =>
      call<{ messageId?: string; threadId?: string } | null>(`${account}/messages/${messageId}`, {
        method: 'POST', body: { action: 'reply', fromAddress: current.email_address, toAddress: mail.to.join(','), subject: mail.subject, content: mail.html, mailFormat: 'html' },
      }),
  };
}

// Envio pelo painel: um clique, um email, para um lead.

export type SendLeadEmail = {
  lead: Pick<Lead, 'id' | 'stage'>;
  to: string;
  subject: string;
  body: string;
  track: boolean;
  replyTo: EmailRow | null;
  by: string | null;
};

type MailboxSender = Pick<ReturnType<typeof zohoMailbox>, 'send' | 'reply'>;
type SendDeps = { admin?: Db; mailbox?: (conn: WorkspaceEmail, admin: Db) => MailboxSender; appUrl?: string };

export async function sendLeadEmail(db: Db, workspaceId: string, input: SendLeadEmail, deps: SendDeps = {}): Promise<{ error?: string; id?: string }> {
  const admin = deps.admin ?? createAdminClient();
  const conn = await getWorkspaceEmail(admin, workspaceId);
  if (!conn) return { error: EMAIL_NOT_CONNECTED };
  const to = parseAddresses(input.to);
  if (to.length !== 1) return { error: 'Informe um endereço de email válido.' };
  if (input.lead.stage === 'nao_contatar') return { error: 'Este lead está marcado como não contatar.' };
  if (await isEmailBlocked(admin, to[0]!)) return { error: 'Esse endereço pediu para não receber mais mensagens.' };
  if (!input.subject.trim()) return { error: 'Escreva o assunto.' };
  if (!input.body.trim()) return { error: 'Escreva a mensagem.' };

  const row = await insertEmail(db, {
    lead_id: input.lead.id, direction: 'saida', sent_from: 'painel', status: 'enviando', from_address: conn.email_address, to_addresses: to,
    subject: input.subject.trim(), summary: input.body.trim().slice(0, 300), sent_by: input.by, tracked: input.track,
    reply_to_id: input.replyTo?.id ?? null, thread_id: input.replyTo?.thread_id ?? null,
  });
  try {
    const base = (deps.appUrl ?? getEnv().APP_URL).replace(/\/+$/, '');
    // Links do material (/api/m/) já são rastreados: não passam de novo por /api/e/.
    const urls = extractUrls(input.body).filter((u) => !u.startsWith(`${base}/api/m/`));
    const links = input.track ? await insertEmailLinks(db, row.id, urls) : [];
    const tracked = new Map(links.map((l) => [l.url, `${base}/api/e/${l.id}`]));
    const html = textToEmailHtml(input.body, tracked.size ? (url) => tracked.get(url) ?? url : undefined);
    const mailbox = (deps.mailbox ?? zohoMailbox)(conn, admin);
    const mail = { to, subject: input.subject.trim(), html };
    const reply = input.replyTo?.external_id && input.replyTo.direction === 'entrada' ? input.replyTo.external_id : null;
    const sent = reply ? await mailbox.reply(reply, mail) : await mailbox.send(mail);
    await updateEmail(db, row.id, {
      status: 'enviado', body_html: html, at: new Date().toISOString(),
      ...(sent?.messageId ? { external_id: String(sent.messageId) } : {}),
      ...(sent?.threadId ? { thread_id: String(sent.threadId) } : {}),
    });
  } catch (err) {
    const message = (err as Error).message;
    await updateEmail(db, row.id, { status: 'erro', error: message });
    return { error: message, id: row.id };
  }
  // O email já saiu: Novo lead vai para Tentando contato, e uma falha aqui não vira erro para quem enviou.
  try {
    await advanceEntry(db, input.lead.id, 'primeiro_envio', input.by);
  } catch (err) {
    console.error('zoho-mail: envio na pipeline falhou', err);
  }
  return { id: row.id };
}

// Sincronização: lê Entrada e Enviados e guarda só o que é de lead. Roda no worker.

const FIRST_SYNC_DAYS = 30;
const PAGE = 50;
const MAX_PAGES = 6;

const timeOf = (m: ZohoMessage) => Number(m.receivedTime ?? m.sentDateInGMT ?? 0);

async function newMessages(mailbox: MailboxReader, folderId: string, cursor: number): Promise<ZohoMessage[]> {
  const out: ZohoMessage[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await mailbox.list(folderId, page * PAGE + 1, PAGE);
    for (const m of batch) {
      if (timeOf(m) <= cursor) return out.reverse();
      out.push(m);
    }
    if (batch.length < PAGE) break;
  }
  return out.reverse();
}

async function handleBounce(db: Db, mailbox: MailboxReader, folderId: string, m: ZohoMessage) {
  const text = `${m.summary ?? ''}\n${htmlToText(await mailbox.content(folderId, m.messageId))}`;
  for (const address of bouncedAddresses(text, [mailbox.address])) {
    const sent = await lastSentTo(db, address);
    if (!sent) continue;
    await updateEmail(db, sent.id, { status: 'devolvido', error: 'O servidor do destinatário devolveu o email (endereço inexistente ou recusado).' });
    await logEvent(db, sent.lead_id, 'email_devolvido', { email: address });
  }
}

async function storeMessage(db: Db, mailbox: MailboxReader, folderId: string, m: ZohoMessage, direction: 'entrada' | 'saida') {
  const from = parseAddresses(m.fromAddress ?? m.sender)[0] ?? null;
  const to = parseAddresses(m.toAddress);
  const cc = parseAddresses(m.ccAddress);
  const at = new Date(timeOf(m) || Date.now());
  const external = String(m.messageId);
  const thread = m.threadId ? String(m.threadId) : null;

  if (direction === 'saida') {
    // Enviado pelo painel: só liga ao id do Zoho.
    const own = await unmatchedPanelEmail(db, { subject: m.subject ?? null, to, at });
    if (own) {
      await updateEmail(db, own.id, { external_id: external, thread_id: thread ?? own.thread_id, folder_id: folderId });
      return;
    }
  }
  const counterpart = direction === 'entrada' ? (from ? [from] : []) : [...to, ...cc];
  const leads = await leadsByEmails(db, counterpart);
  const leadId = leads[0]?.id ?? (thread ? await leadOfThread(db, thread) : null);
  if (!leadId) return;

  const html = await mailbox.content(folderId, external);
  const text = htmlToText(html);
  const fresh = stripQuoted(text);
  const stored = await insertSyncedEmail(db, {
    lead_id: leadId, direction, sent_from: direction === 'saida' ? 'zoho' : null, status: direction === 'entrada' ? 'recebido' : 'enviado',
    from_address: from, to_addresses: to, cc_addresses: cc, subject: m.subject ?? null, summary: (fresh || text).slice(0, 300), body_html: html,
    external_id: external, folder_id: folderId, thread_id: thread, stop_hint: direction === 'entrada' && looksLikeStopRequest(fresh), at: at.toISOString(),
  });
  // Resposta nova do lead: a Comercial vai para Em conversa. Pedido para parar só avisa (stop_hint); quem marca é o Gabriel.
  if (stored && direction === 'entrada') {
    try {
      // Email antigo (a primeira leitura volta 30 dias) não reabre uma entrada que ficou perdida depois dele, como no WhatsApp.
      const entry = await getEntry(db, leadId);
      const stale = entry?.stage === 'perdido' && at.getTime() < new Date(entry.stage_changed_at).getTime();
      if (!stale) await advanceEntry(db, leadId, 'resposta');
    } catch (err) {
      console.error('zoho-mail: resposta na pipeline falhou', err);
    }
    try {
      await recordStrategyReply(db, leadId, 'email', at);
    } catch (err) {
      console.error('zoho-mail: resposta na estratégia falhou', err);
    }
  }
}

/** Sincroniza uma caixa. Erro fica gravado na conexão (aparece em Configurações › Email) e não para as outras. */
export type MailboxReader = Pick<ReturnType<typeof zohoMailbox>, 'address' | 'list' | 'content'>;

export async function syncMailbox(conn: WorkspaceEmail, admin: Db = createAdminClient(), mailbox: MailboxReader = zohoMailbox(conn, admin)) {
  const db = scopeDb(admin, conn.workspace_id);
  const cursor = { ...conn.sync_cursor };
  const start = Date.now() - FIRST_SYNC_DAYS * 86_400_000;
  try {
    // Enviados antes da Entrada: a resposta que chega na mesma leitura já acha a conversa do envio.
    for (const [folderId, direction] of [[conn.sent_folder_id, 'saida'], [conn.inbox_folder_id, 'entrada']] as const) {
      if (!folderId) continue;
      const messages = await newMessages(mailbox, folderId, cursor[folderId] ?? start);
      for (const m of messages) {
        if (direction === 'entrada' && isBounceSender(parseAddresses(m.fromAddress ?? m.sender)[0])) await handleBounce(db, mailbox, folderId, m);
        else await storeMessage(db, mailbox, folderId, m, direction);
        cursor[folderId] = Math.max(cursor[folderId] ?? start, timeOf(m));
        // Grava o avanço a cada email: se cair no meio, continua dali.
        await updateWorkspaceEmail(admin, conn.workspace_id, { sync_cursor: cursor });
      }
    }
    await updateWorkspaceEmail(admin, conn.workspace_id, { synced_at: new Date().toISOString(), sync_error: null });
  } catch (err) {
    const message = (err as Error).message;
    await updateWorkspaceEmail(admin, conn.workspace_id, { sync_error: message, sync_cursor: cursor });
    throw err;
  }
}

export async function syncAllMailboxes() {
  if (!zohoCredentials()) return;
  const admin = createAdminClient();
  for (const conn of await listWorkspaceEmails(admin)) {
    try {
      await syncMailbox(conn, admin);
    } catch (err) {
      console.error(`[email] ${conn.email_address}: ${(err as Error).message}`);
    }
  }
}
