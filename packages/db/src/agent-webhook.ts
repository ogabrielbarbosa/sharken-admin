import type { Contact, Message, MessageKind } from '@lps/domain';
import { isProspectChat } from './agent-chat';
import type { Db } from './client';
import { getContact } from './contacts';
import { enqueueJob } from './jobs';
import { requireWorkspace } from './scope';

/**
 * Aviso de mensagem recebida para o agente de IA externo (OpenBot). O recebimento do WhatsApp só põe o job na
 * fila (nunca espera o POST); o worker espera 20 s sem mensagem nova e manda um evento só, com a última.
 */
export const AGENT_WEBHOOK_JOB = 'openbot_webhook';
export const AGENT_WEBHOOK_QUIET_MS = 20_000;

/** Workspaces (slugs) que disparam, de OPENBOT_WEBHOOK_WORKSPACES; vazio = nenhum. */
export function agentWebhookWorkspaces(source: Record<string, string | undefined> = process.env): string[] {
  return (source.OPENBOT_WEBHOOK_WORKSPACES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Ligado só com URL, segredo e ao menos um workspace (o segredo não sai daqui: só o worker assina). */
const enabled = (source: Record<string, string | undefined> = process.env) =>
  !!source.OPENBOT_WEBHOOK_URL && !!source.OPENBOT_WEBHOOK_SECRET && agentWebhookWorkspaces(source).length > 0;

/** Chamado a cada mensagem recebida (não do histórico). Uma rajada cai no mesmo job (dedupe por conversa). */
export async function queueAgentWebhook(db: Db, contact: Pick<Contact, 'id' | 'lead_id' | 'batch_id' | 'status'>, now: Date): Promise<void> {
  if (!enabled() || !isProspectChat(contact) || contact.status === 'nao_contatar') return;
  await enqueueJob(db, {
    type: AGENT_WEBHOOK_JOB,
    payload: { contact_id: contact.id },
    dedupeKey: `${AGENT_WEBHOOK_JOB}:${contact.id}`,
    runAfter: new Date(now.getTime() + AGENT_WEBHOOK_QUIET_MS),
  });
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
export async function planAgentWebhook(db: Db, contactId: string, now: Date, deliveredId?: string | null, source = process.env): Promise<AgentWebhookPlan> {
  const contact = await getContact(db, contactId);
  if (!contact) return { action: 'pular', reason: 'conversa não encontrada' };
  if (!isProspectChat(contact)) return { action: 'pular', reason: 'conversa sem lead e sem batch' };
  if (contact.status === 'nao_contatar') return { action: 'pular', reason: 'não contatar' };

  const { data: ws, error } = await db.from('workspaces').select('slug').eq('id', requireWorkspace(db)).maybeSingle();
  if (error) throw new Error(error.message);
  const slug = (ws as { slug: string } | null)?.slug;
  if (!slug || !agentWebhookWorkspaces(source).includes(slug)) return { action: 'pular', reason: 'workspace fora de OPENBOT_WEBHOOK_WORKSPACES' };

  const last = await lastInbound(db, contactId);
  if (!last) return { action: 'pular', reason: 'sem mensagem recebida' };
  if (last.id === deliveredId) return { action: 'pular', reason: 'já avisado' };
  // Conta da hora em que chegou ao Sharken (created_at), não do horário do WhatsApp, que pode vir atrasado.
  const quietFor = now.getTime() - new Date(last.created_at).getTime();
  if (quietFor < AGENT_WEBHOOK_QUIET_MS) return { action: 'esperar', waitMs: AGENT_WEBHOOK_QUIET_MS - quietFor };
  return { action: 'enviar', deliveryId: `msg_${last.id}`, messageId: last.id, messageAt: last.at, event: buildAgentWebhookEvent(slug, contact, last) };
}
