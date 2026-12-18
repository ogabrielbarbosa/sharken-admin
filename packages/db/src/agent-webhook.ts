import type { Contact, Message, MessageKind } from '@lps/domain';
import { isProspectChat } from './agent-chat';
import type { Db } from './client';
import { getContact } from './contacts';
import { enqueueJob } from './jobs';
import { requireWorkspace } from './scope';

/**
 * Webhooks de saída (Configurações › Webhooks): cada workspace cadastra os seus (o OpenBot é um deles).
 * A cada mensagem recebida numa conversa com lead ou batch, o recebimento do WhatsApp só põe um job na fila
 * (nunca espera o POST); o worker espera 20 s sem mensagem nova e cria uma entrega por webhook ativo, com a última.
 */
export const AGENT_WEBHOOK_JOB = 'webhook_mensagem';
export const WEBHOOK_DELIVERY_JOB = 'webhook_entrega';
export const AGENT_WEBHOOK_QUIET_MS = 20_000;

export const WEBHOOK_EVENTS = [{ value: 'mensagem_recebida', label: 'Mensagem recebida' }] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]['value'];

export type WorkspaceWebhook = {
  id: string;
  workspace_id: string;
  created_at: string;
  updated_at: string;
  name: string;
  url: string;
  secret: string;
  events: WebhookEvent[];
  active: boolean;
  last_delivery_at: string | null;
  last_status: number | null;
  last_error: string | null;
};

const unwrap = <T>({ data, error }: { data: unknown; error: { message: string } | null }): T => {
  if (error) throw new Error(error.message);
  return data as T;
};

// A tabela não está em WORKSPACE_TABLES: filtra pelo workspace aqui. Só o servidor e o worker (service role) leem.

export async function listWebhooks(db: Db, workspaceId: string): Promise<WorkspaceWebhook[]> {
  return unwrap<WorkspaceWebhook[] | null>(await db.from('workspace_webhooks').select('*').eq('workspace_id', workspaceId).order('created_at')) ?? [];
}

export async function getWebhook(db: Db, workspaceId: string, id: string): Promise<WorkspaceWebhook | null> {
  return unwrap<WorkspaceWebhook | null>(await db.from('workspace_webhooks').select('*').eq('workspace_id', workspaceId).eq('id', id).maybeSingle());
}

/** Webhooks ativos do workspace que escutam o evento. */
export async function activeWebhooks(db: Db, workspaceId: string, event: WebhookEvent): Promise<WorkspaceWebhook[]> {
  return unwrap<WorkspaceWebhook[] | null>(
    await db.from('workspace_webhooks').select('*').eq('workspace_id', workspaceId).eq('active', true).contains('events', [event]).order('created_at'),
  ) ?? [];
}

export type WebhookFields = { name: string; url: string; secret?: string; events: WebhookEvent[]; active: boolean };

/** Confere os campos do formulário; devolve o erro em texto ou os campos limpos. Segredo vazio = manter o atual. */
export function parseWebhookFields(input: { name: string; url: string; secret: string; events: string[]; active: boolean }, creating: boolean): { error: string } | WebhookFields {
  const name = input.name.trim();
  const url = input.url.trim();
  const secret = input.secret.trim();
  if (!name) return { error: 'Dê um nome ao webhook.' };
  if (name.length > 80) return { error: 'Nome com mais de 80 caracteres.' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { error: 'URL inválida.' };
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return { error: 'A URL precisa começar com https://.' };
  if (creating && !secret) return { error: 'Cole o segredo do webhook.' };
  if (secret && secret.length < 16) return { error: 'O segredo precisa ter pelo menos 16 caracteres.' };
  const events = WEBHOOK_EVENTS.map((e) => e.value).filter((v) => input.events.includes(v));
  if (!events.length) return { error: 'Escolha pelo menos um evento.' };
  return { name, url, ...(secret ? { secret } : {}), events, active: input.active };
}

export async function createWebhook(db: Db, workspaceId: string, fields: WebhookFields & { secret: string }) {
  unwrap(await db.from('workspace_webhooks').insert({ ...fields, workspace_id: workspaceId }));
}

export async function updateWebhook(db: Db, workspaceId: string, id: string, patch: Partial<WebhookFields>) {
  unwrap(await db.from('workspace_webhooks').update({ ...patch, updated_at: new Date().toISOString() }).eq('workspace_id', workspaceId).eq('id', id));
}

export async function deleteWebhook(db: Db, workspaceId: string, id: string) {
  unwrap(await db.from('workspace_webhooks').delete().eq('workspace_id', workspaceId).eq('id', id));
}

/** Guarda o resultado da última entrega (e, no 404, desliga o webhook). Nunca lança: é só para a tela. */
export async function recordWebhookDelivery(db: Db, workspaceId: string, id: string, result: { status: number; error: string | null; disable?: boolean }) {
  try {
    unwrap(await db.from('workspace_webhooks').update({
      last_delivery_at: new Date().toISOString(), last_status: result.status, last_error: result.error, ...(result.disable ? { active: false } : {}),
    }).eq('workspace_id', workspaceId).eq('id', id));
  } catch (err) {
    console.error(`[webhook] não gravei o resultado da entrega de ${id}: ${(err as Error).message}`);
  }
}

/** Chamado a cada mensagem recebida (não do histórico). Uma rajada cai no mesmo job (dedupe por conversa). */
export async function queueAgentWebhook(db: Db, contact: Pick<Contact, 'id' | 'lead_id' | 'batch_id' | 'status'>, now: Date): Promise<void> {
  if (!isProspectChat(contact) || contact.status === 'nao_contatar') return;
  if (!(await activeWebhooks(db, requireWorkspace(db), 'mensagem_recebida')).length) return;
  await enqueueJob(db, {
    type: AGENT_WEBHOOK_JOB,
    payload: { contact_id: contact.id },
    dedupeKey: `${AGENT_WEBHOOK_JOB}:${contact.id}`,
    runAfter: new Date(now.getTime() + AGENT_WEBHOOK_QUIET_MS),
  });
}

/** Uma entrega por webhook; o mesmo delivery-id em todas as tentativas (o receptor ignora repetido). */
export async function queueWebhookDeliveries(db: Db, webhooks: Pick<WorkspaceWebhook, 'id'>[], deliveryId: string, body: string): Promise<void> {
  for (const w of webhooks) {
    await enqueueJob(db, {
      type: WEBHOOK_DELIVERY_JOB,
      payload: { webhook_id: w.id, delivery_id: deliveryId, body, tries: '0' },
      dedupeKey: `${WEBHOOK_DELIVERY_JOB}:${w.id}:${deliveryId}`,
    });
  }
}

export type AgentWebhookEvent = {
  type: 'mensagem_recebida';
  occurredAt: string;
  data: {
    workspace: string;
    contact_id: string;
    lead_id: string | null;
    batch_id: string | null;
    telefone: string;
    nome: string;
    status: Contact['status'];
    mensagem: { id: string; tipo: 'texto' | 'audio' | 'imagem' | 'video' | 'documento'; texto: string | null; recebida_em: string };
  };
};

const TIPO: Partial<Record<MessageKind, AgentWebhookEvent['data']['mensagem']['tipo']>> = {
  texto: 'texto', audio: 'audio', imagem: 'imagem', sticker: 'imagem', video: 'video', documento: 'documento',
};

export function buildAgentWebhookEvent(workspace: string, contact: Contact, m: Pick<Message, 'id' | 'kind' | 'body' | 'at'>): AgentWebhookEvent {
  return {
    type: 'mensagem_recebida',
    occurredAt: new Date(m.at).toISOString(),
    data: {
      workspace,
      contact_id: contact.id,
      lead_id: contact.lead_id,
      batch_id: contact.batch_id,
      telefone: contact.phone_e164.replace(/\D/g, ''),
      nome: contact.name,
      status: contact.status,
      mensagem: { id: m.id, tipo: TIPO[m.kind] ?? 'texto', texto: m.body ?? null, recebida_em: new Date(m.at).toISOString() },
    },
  };
}

type Inbound = Pick<Message, 'id' | 'kind' | 'body' | 'at' | 'created_at'>;

async function lastInbound(db: Db, contactId: string): Promise<Inbound | null> {
  const { data, error } = await db.from('messages').select('id, kind, body, at, created_at').eq('contact_id', contactId).eq('direction', 'entrada')
    .order('created_at', { ascending: false }).order('at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return ((data as Inbound[] | null) ?? [])[0] ?? null;
}

export type AgentWebhookPlan =
  | { action: 'esperar'; waitMs: number }
  | { action: 'pular'; reason: string }
  | { action: 'enviar'; deliveryId: string; messageId: string; messageAt: string; event: AgentWebhookEvent };

/**
 * O que fazer com a conversa agora: esperar a rajada acabar, não enviar (fora das regras ou já avisado) ou enviar
 * o evento da última mensagem recebida. `deliveredId`: a última já avisada por este job.
 */
export async function planAgentWebhook(db: Db, contactId: string, now: Date, deliveredId?: string | null): Promise<AgentWebhookPlan> {
  const contact = await getContact(db, contactId);
  if (!contact) return { action: 'pular', reason: 'conversa não encontrada' };
  if (!isProspectChat(contact)) return { action: 'pular', reason: 'conversa sem lead e sem batch' };
  if (contact.status === 'nao_contatar') return { action: 'pular', reason: 'não contatar' };

  const { data: ws, error } = await db.from('workspaces').select('slug').eq('id', requireWorkspace(db)).maybeSingle();
  if (error) throw new Error(error.message);
  const slug = (ws as { slug: string } | null)?.slug;
  if (!slug) return { action: 'pular', reason: 'workspace não encontrado' };

  const last = await lastInbound(db, contactId);
  if (!last) return { action: 'pular', reason: 'sem mensagem recebida' };
  if (last.id === deliveredId) return { action: 'pular', reason: 'já avisado' };
  // Conta da hora em que chegou ao Sharken (created_at), não do horário do WhatsApp, que pode vir atrasado.
  const quietFor = now.getTime() - new Date(last.created_at).getTime();
  if (quietFor < AGENT_WEBHOOK_QUIET_MS) return { action: 'esperar', waitMs: AGENT_WEBHOOK_QUIET_MS - quietFor };
  return { action: 'enviar', deliveryId: `msg_${last.id}`, messageId: last.id, messageAt: last.at, event: buildAgentWebhookEvent(slug, contact, last) };
}
