import type { ChatState, CommercialStage, Contact, ContactStatus, Message, WhatsAppProvider } from '@lps/domain';
import type { Db } from './client';
import { closeChat, getContact, setChatState, setContactStatus, updateContact } from './contacts';
import { getLead } from './leads';
import { ensureEntry, moveEntry } from './pipeline-entries';
import { openChat } from './responsible';
import { requireWorkspace } from './scope';
import { sendMessage, type MessageSender } from './send-message';

/**
 * Agente de IA externo (OpenBot) conversando pelo MCP (enviar_mensagem, atualizar_atendimento).
 * Só mexe em conversas de prospecção (com lead ou batch); conversas pessoais e de clientes ficam de fora.
 * O envio passa pelo mesmo `sendMessage` do painel: Não contatar, pedido para parar e limite de follow-up valem igual.
 */
export const AGENT_LIMITS = { perContactSeconds: 20, perWorkspaceHour: 30 } as const;

export type AgentChatErrorCode = 'nao_encontrado' | 'sem_lead' | 'bloqueado' | 'rate_limited' | 'chave_repetida' | 'invalido';

export class AgentChatError extends Error {
  constructor(message: string, public code: AgentChatErrorCode, public retryAfterS?: number) {
    super(message);
  }
}

const BLOCKED: ContactStatus[] = ['nao_contatar', 'perdido'];

/** Conversa de prospecção: tem lead ou batch. */
export function isProspectChat(c: Pick<Contact, 'lead_id' | 'batch_id'>): boolean {
  return !!(c.lead_id || c.batch_id);
}

async function requireProspectChat(db: Db, contactId: string): Promise<Contact> {
  const contact = await getContact(db, contactId);
  if (!contact) throw new AgentChatError('Conversa não encontrada.', 'nao_encontrado');
  if (!isProspectChat(contact)) {
    throw new AgentChatError('Conversa sem lead e sem batch (pessoal ou de cliente): o agente não pode mexer nela.', 'sem_lead');
  }
  return contact;
}

/** A chave de idempotência vale no workspace todo (client_message_id é único). */
export const agentClientMessageId = (workspaceId: string, key: string) => `ia:${workspaceId}:${key}`;

/** Segundos até poder enviar de novo, ou null se está dentro do limite. Mensagens com erro não contam. */
export async function agentRetryAfter(db: Db, contactId: string, now: Date): Promise<number | null> {
  const perContactMs = AGENT_LIMITS.perContactSeconds * 1000;
  const { data: last, error } = await db.from('messages').select('at').eq('contact_id', contactId).eq('sent_by_agent', true)
    .neq('status', 'erro').gte('at', new Date(now.getTime() - perContactMs).toISOString()).order('at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const lastAt = (last as { at: string }[] | null)?.[0]?.at;
  if (lastAt) return Math.max(1, Math.ceil((new Date(lastAt).getTime() + perContactMs - now.getTime()) / 1000));

  const hourMs = 3_600_000;
  const { data: recent, error: recentError } = await db.from('messages').select('at').eq('sent_by_agent', true).eq('direction', 'saida')
    .neq('status', 'erro').gte('at', new Date(now.getTime() - hourMs).toISOString()).order('at', { ascending: false }).limit(AGENT_LIMITS.perWorkspaceHour);
  if (recentError) throw new Error(recentError.message);
  const rows = (recent as { at: string }[] | null) ?? [];
  if (rows.length < AGENT_LIMITS.perWorkspaceHour) return null;
  // A mais antiga das 30 da última hora: quando ela sair da janela, abre uma vaga.
  const oldest = new Date(rows[rows.length - 1]!.at).getTime();
  return Math.max(1, Math.ceil((oldest + hourMs - now.getTime()) / 1000));
}

async function findByClientMessageId(db: Db, clientMessageId: string): Promise<Message | null> {
  const { data, error } = await db.from('messages').select().eq('client_message_id', clientMessageId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Message | null;
}

export type AgentSendInput = {
  contactId: string;
  text: string;
  idempotencyKey: string;
  /** Id (do Sharken) da mensagem da conversa a citar. */
  replyToId?: string | null;
  /** Usuário do token do MCP: fica como autor, ao lado da marca da IA. */
  sender: MessageSender;
  typingMs?: number;
};

/** Envia pelo agente. Repetir a chave devolve a mensagem do primeiro envio, sem enviar de novo. */
export async function sendAgentMessage(
  db: Db,
  provider: Pick<WhatsAppProvider, 'sendText'>,
  input: AgentSendInput,
  now: Date,
): Promise<{ message: Message; repeated: boolean }> {
  const contact = await requireProspectChat(db, input.contactId);
  const clientMessageId = agentClientMessageId(requireWorkspace(db), input.idempotencyKey);

  const previous = await findByClientMessageId(db, clientMessageId);
  if (previous) {
    if (previous.contact_id !== contact.id) throw new AgentChatError('Essa idempotency_key já foi usada em outra conversa.', 'chave_repetida');
    return { message: previous, repeated: true };
  }

  if (BLOCKED.includes(contact.status)) {
    throw new AgentChatError(contact.status === 'nao_contatar' ? 'Contato em Não contatar: nada foi enviado.' : 'Contato perdido: nada foi enviado.', 'bloqueado');
  }

  const retryAfter = await agentRetryAfter(db, contact.id, now);
  if (retryAfter !== null) throw new AgentChatError(`Limite de envio do agente: tente de novo em ${retryAfter} s.`, 'rate_limited', retryAfter);

  let quotedExternalId: string | null = null;
  if (input.replyToId) {
    const { data, error } = await db.from('messages').select('external_id, direction').eq('contact_id', contact.id).eq('id', input.replyToId).maybeSingle();
    if (error) throw new Error(error.message);
    const quoted = data as Pick<Message, 'external_id' | 'direction'> | null;
    if (!quoted?.external_id || quoted.direction === 'nota' || quoted.direction === 'log') {
      throw new AgentChatError('Mensagem a citar não encontrada nesta conversa.', 'invalido');
    }
    quotedExternalId = quoted.external_id;
  }

  try {
    const message = await sendMessage(db, provider, {
      contactId: contact.id, text: input.text, clientMessageId, quotedExternalId, sender: input.sender, byAgent: true, typingMs: input.typingMs,
    }, now);
    return { message, repeated: false };
  } catch (err) {
    // As recusas do sendMessage (Não contatar, sem conexão, follow-up já feito, número sem WhatsApp) são mensagens para quem chamou.
    if (err instanceof AgentChatError) throw err;
    throw new AgentChatError((err as Error).message || 'Não foi possível enviar.', 'bloqueado');
  }
}

export type AgentChatUpdate = {
  status?: ContactStatus;
  estado?: ChatState;
  nota?: string;
  /** ISO 8601, ou null para limpar. Ausente: não muda. */
  followUpAt?: string | null;
  etapa?: CommercialStage;
};

/** Status, estado, follow-up, etapa da Comercial e nota, com o usuário do token como autor. Devolve o contato atualizado. */
export async function updateAgentChat(db: Db, contactId: string, input: AgentChatUpdate, by: MessageSender): Promise<Contact> {
  let contact = await requireProspectChat(db, contactId);
  const via = { via: 'agente_ia' };

  if (input.etapa) {
    if (!contact.lead_id) throw new AgentChatError('Conversa sem lead: não há etapa da Pipeline para mover.', 'invalido');
    const lead = await getLead(db, contact.lead_id);
    if (!lead) throw new AgentChatError('Lead não encontrado.', 'nao_encontrado');
    await ensureEntry(db, lead, { by: by.id });
    await moveEntry(db, lead.id, input.etapa, { by: by.id, automatico: false });
    contact = (await getContact(db, contactId)) ?? contact;
  }

  if (input.status && input.status !== contact.status) {
    if (input.status === 'fechado') throw new AgentChatError('Fechar negócio é feito no painel (contrato e cobrança). Use etapa_comercial "ganho" para marcar a venda.', 'invalido');
    try {
      await setContactStatus(db, contact, input.status, via, by.id);
    } catch (err) {
      throw new AgentChatError((err as Error).message, 'invalido');
    }
    contact = (await getContact(db, contactId)) ?? contact;
  }

  if (input.estado && input.estado !== contact.chat_state) {
    if (input.estado === 'aberto') await openChat(db, contactId, by.id);
    else if (input.estado === 'fechado') await closeChat(db, contactId, by.id);
    else await setChatState(db, contactId, 'pendente', { by: by.id });
  }

  if (input.followUpAt !== undefined) {
    if (input.followUpAt === null) {
      await updateContact(db, contactId, { follow_up_at: null, follow_up_note: null });
    } else {
      const at = new Date(input.followUpAt);
      if (Number.isNaN(at.getTime())) throw new AgentChatError('follow_up_em inválido (use ISO 8601).', 'invalido');
      await updateContact(db, contactId, { follow_up_at: at.toISOString() });
    }
  }

  const note = input.nota?.trim();
  if (note) {
    const { error } = await db.from('messages').insert({
      contact_id: contactId, direction: 'nota', kind: 'texto', body: note, status: 'recebida', sent_from: 'painel',
      sent_by: by.id, sent_by_email: by.email, sent_by_agent: true, at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
  }

  return (await getContact(db, contactId)) ?? contact;
}
