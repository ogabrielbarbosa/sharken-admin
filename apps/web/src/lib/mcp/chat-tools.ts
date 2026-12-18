import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  AgentChatError,
  getActiveInstance,
  scopeDb,
  sendAgentMessage,
  updateAgentChat,
  workspaceFilter,
  type Access,
  type Db,
  type MessageSender,
} from '@lps/db';
import { getWhatsAppProvider } from '@lps/integrations';
import { contactView } from './tools';

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
/** `writeDb` é o cliente admin, usado sempre preso ao workspace da conversa (scopeDb). */
type Ctx = { writeDb: Db; access: Access };

const ok = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const fail = (value: Record<string, unknown>): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify({ ok: false, ...value }, null, 2) }], isError: true });

function safe<A>(fn: (args: A) => Promise<ToolResult>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof AgentChatError) {
        return fail({ erro: e.code, mensagem: e.message, ...(e.retryAfterS !== undefined ? { retry_after_s: e.retryAfterS } : {}) });
      }
      console.error('Erro numa ferramenta de atendimento do MCP:', e);
      return fail({ erro: 'interno', mensagem: 'Erro ao enviar ou atualizar o atendimento.' });
    }
  };
}

/** A conversa, entre os workspaces do usuário, e o cliente preso ao workspace dela. */
async function chatScope(writeDb: Db, access: Access, contactId: string): Promise<{ db: Db; workspaceId: string }> {
  const ids = workspaceFilter(access);
  if (!z.uuid().safeParse(contactId).success || !ids.length) throw new AgentChatError('Conversa não encontrada.', 'nao_encontrado');
  const { data, error } = await writeDb.from('contacts').select('workspace_id').in('workspace_id', ids).eq('id', contactId).maybeSingle();
  if (error) throw new Error(error.message);
  const workspaceId = (data as { workspace_id: string } | null)?.workspace_id;
  if (!workspaceId) throw new AgentChatError('Conversa não encontrada.', 'nao_encontrado');
  return { db: scopeDb(writeDb, workspaceId), workspaceId };
}

/** Usuário do token: fica como autor das mensagens e mudanças, ao lado da marca do agente. */
async function senderOf(writeDb: Db, access: Access): Promise<MessageSender> {
  const { data } = await writeDb.auth.admin.getUserById(access.userId);
  return { id: access.userId, email: data.user?.email ?? '' };
}

/** "digitando..." de 2 a 6 s, para não responder em tempo de robô. */
const typingMs = () => 2000 + Math.floor(Math.random() * 4000);

const contactId = z.uuid().describe('id da conversa (o mesmo de ver_atendimento e listar_atendimentos)');

export function registerChatTools(server: McpServer, { writeDb, access }: Ctx): void {
  server.registerTool('enviar_mensagem', {
    title: 'Enviar mensagem no WhatsApp',
    description:
      'Envia uma mensagem de texto no WhatsApp da conversa, pela conexão do workspace dela, com "digitando..." de 2 a 6 s antes, e grava no histórico marcada como do agente de IA. ' +
      'Só em conversas com lead ou batch; recusa Não contatar e Perdido. Limite: 1 mensagem a cada 20 s por conversa e 30 por hora no workspace (erro rate_limited com retry_after_s). ' +
      'Repetir a mesma idempotency_key não envia de novo: devolve o resultado do primeiro envio.',
    inputSchema: z.object({
      contact_id: contactId,
      texto: z.string().trim().min(1).max(4000),
      idempotency_key: z.string().min(1).max(128).describe('chave única deste envio; repetir devolve o primeiro resultado'),
      responder_mensagem_id: z.string().optional().describe('id (de ver_atendimento) da mensagem a citar'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, safe(async ({ contact_id, texto, idempotency_key, responder_mensagem_id }) => {
    const { db } = await chatScope(writeDb, access, contact_id);
    const provider = getWhatsAppProvider(process.env, await getActiveInstance(db));
    const { message, repeated } = await sendAgentMessage(db, provider, {
      contactId: contact_id, text: texto, idempotencyKey: idempotency_key, replyToId: responder_mensagem_id || null,
      sender: await senderOf(writeDb, access), typingMs: typingMs(),
    }, new Date());
    if (message.status === 'erro') {
      return fail({ erro: 'envio_falhou', mensagem: message.error ?? 'Não foi possível enviar.', message_id: message.id, repetida: repeated });
    }
    return ok({ ok: true, message_id: message.id, status: message.status, enviada_em: new Date(message.at).toISOString(), ...(repeated ? { repetida: true } : {}) });
  }));

  server.registerTool('atualizar_atendimento', {
    title: 'Atualizar atendimento',
    description:
      'Muda o status comercial da conversa, o estado do atendimento, o follow-up e a etapa do lead na Pipeline Comercial, e/ou grava uma nota interna (não vai para o lead). ' +
      'Pelo menos um campo além de contact_id. Só em conversas com lead ou batch. "fechado" no status é recusado: fechar negócio é no painel (use etapa_comercial "ganho"). ' +
      'nao_contatar bloqueia o número em todos os canais e não se desfaz. Devolve o atendimento atualizado.',
    inputSchema: z.object({
      contact_id: contactId,
      status: z.enum(['novo', 'contatado', 'follow_up', 'em_conversa', 'fechado', 'perdido', 'nao_contatar']).optional(),
      estado: z.enum(['aberto', 'pendente', 'fechado']).optional(),
      nota: z.string().trim().min(1).max(2000).optional().describe('nota interna'),
      follow_up_em: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'data inválida (ISO 8601)').nullable().optional()
        .describe('ISO 8601 para agendar; null para limpar'),
      etapa_comercial: z.enum(['novo_lead', 'tentando_contato', 'em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho', 'perdido']).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safe(async ({ contact_id, status, estado, nota, follow_up_em, etapa_comercial }) => {
    if (!status && !estado && !nota && follow_up_em === undefined && !etapa_comercial) {
      throw new AgentChatError('Informe pelo menos um campo além de contact_id.', 'invalido');
    }
    const { db, workspaceId } = await chatScope(writeDb, access, contact_id);
    const contact = await updateAgentChat(db, contact_id, {
      status, estado, nota, followUpAt: follow_up_em, etapa: etapa_comercial,
    }, await senderOf(writeDb, access));
    const workspace = access.workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId;
    return ok({ ...contactView(contact), workspace });
  }));
}
