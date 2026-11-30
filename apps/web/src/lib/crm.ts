import { commercialStageLabel, firstContactText, followUpText, looksLikeStopRequest, type ChatState, type CommercialStage, type Contact, type ContactStatus, type ChatLog, type Lead, type Message } from '@lps/domain';
import type { Tone } from '@/components/ui';

export const CHAT_TABS: { key: ChatState; label: string }[] = [
  { key: 'aberto', label: 'Abertos' },
  { key: 'pendente', label: 'Pendentes' },
  { key: 'fechado', label: 'Fechados' },
];

/** Filtros da lista de conversas, como ficam na URL (valores separados por vírgula). */
export type ChatFilters = { conexao: string[]; responsavel: string[]; status: string[] };
export const FILTER_KEYS = ['conexao', 'responsavel', 'status'] as const;

export function parseChatTab(value: string | null | undefined): ChatState {
  return CHAT_TABS.find((t) => t.key === value)?.key ?? 'aberto';
}

/** Ordena e tira repetidos, para a mesma escolha dar sempre a mesma URL. */
export function parseChatFilters(get: (key: keyof ChatFilters) => string | null | undefined): ChatFilters {
  const list = (key: keyof ChatFilters) => [...new Set((get(key) ?? '').split(',').filter(Boolean))].sort();
  return { conexao: list('conexao'), responsavel: list('responsavel'), status: list('status').filter((v) => v in STATUS_LABEL) };
}

/** O que a lista usa de cada conversa. */
export type ChatRow = Pick<Contact, 'id' | 'name' | 'avatar_url' | 'status' | 'chat_state' | 'responsible_id' | 'unread_count' | 'last_message_at' | 'last_message_preview' | 'last_outbound_at' | 'follow_up_at' | 'created_at'>;

export function toChatRow(c: Contact): ChatRow {
  const { id, name, avatar_url, status, chat_state, responsible_id, unread_count, last_message_at, last_message_preview, last_outbound_at, follow_up_at, created_at } = c;
  return { id, name, avatar_url, status, chat_state, responsible_id, unread_count, last_message_at, last_message_preview, last_outbound_at, follow_up_at, created_at };
}

/**
 * Filtros da lista: dentro de cada um vale qualquer valor; entre eles, todos. A mensagem recebida não grava conexão:
 * a conversa sem envio registrado conta na conexão atual, que é por onde ela seria respondida.
 */
export function matchesChatFilters(c: Pick<ChatRow, 'id' | 'status' | 'responsible_id'>, filters: ChatFilters, use: { current: string | null; byContact: ReadonlyMap<string, readonly string[]> }): boolean {
  if (filters.status.length && !filters.status.includes(c.status)) return false;
  if (filters.responsavel.length && !(c.responsible_id && filters.responsavel.includes(c.responsible_id))) return false;
  if (!filters.conexao.length) return true;
  const phones = use.byContact.get(c.id) ?? (use.current ? [use.current] : []);
  return phones.some((p) => filters.conexao.includes(p));
}

export function crmHref(tab: 'aberto' | 'pendente' | 'fechado', extra: { contato?: string; q?: string; filters?: ChatFilters } = {}) {
  const p = new URLSearchParams({ aba: tab });
  if (extra.q) p.set('q', extra.q);
  for (const key of FILTER_KEYS) if (extra.filters?.[key].length) p.set(key, extra.filters[key].join(','));
  if (extra.contato) p.set('contato', extra.contato);
  return `/painel/crm?${p}`;
}

export const STATUS_LABEL: Record<ContactStatus, { label: string; tone: Tone }> = {
  novo: { label: 'Novo', tone: 'neutral' },
  contatado: { label: 'Contatado', tone: 'neutral' },
  follow_up: { label: 'Follow-up enviado', tone: 'warning' },
  em_conversa: { label: 'Em conversa', tone: 'success' },
  fechado: { label: 'Fechado', tone: 'success' },
  perdido: { label: 'Perdido', tone: 'danger' },
  nao_contatar: { label: 'Não contatar', tone: 'danger' },
};

/** Cor da etapa da Comercial, no CRM e na ficha. */
export const STAGE_TONE: Record<CommercialStage, Tone> = {
  novo_lead: 'neutral', tentando_contato: 'neutral', em_conversa: 'brand', qualificado: 'brand',
  material_enviado: 'warning', negociacao: 'warning', ganho: 'success', perdido: 'danger',
};

/** Links de material (`/api/m/<id>`) que seguem no texto enviado: o que foi apagado na edição não conta como enviado. */
export function materialIdsIn(body: string, ids: readonly string[]): string[] {
  return [...new Set(ids)].filter((id) => body.includes(`/api/m/${id}`));
}

/** URL (caminho e busca) sem o texto e o material que vieram da ficha, para um reload não encher o campo de novo; `null` se não tem. */
export function withoutDraftParams(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has('texto') && !url.searchParams.has('material')) return null;
  url.searchParams.delete('texto');
  url.searchParams.delete('material');
  const query = url.searchParams.toString();
  return `${url.pathname}${query ? `?${query}` : ''}`;
}

export const TONE_DOT: Record<Tone, string> = { neutral: 'bg-neutral-500', brand: 'bg-brand-soft', warning: 'bg-warning', success: 'bg-success', danger: 'bg-destructive' };

export function isFollowUpDue(c: Pick<Contact, 'status' | 'follow_up_at'>, now: Date): boolean {
  return !!c.follow_up_at && new Date(c.follow_up_at).getTime() <= now.getTime() && c.status !== 'perdido' && c.status !== 'nao_contatar' && c.status !== 'fechado';
}

/**
 * Texto que já vem no campo. O `texto` da URL vence; depois, primeiro contato em `novo` e follow-up vencido
 * em `contatado` (os dois só oferecem o material, sem link). Sem lead não há mensagem pronta.
 */
export function composerDraft(input: {
  contact: Pick<Contact, 'status' | 'follow_up_at'>;
  lead: Lead | null;
  texto?: string;
  now: Date;
  signer: string;
}): string {
  if (input.texto?.trim()) return input.texto;
  const { contact, lead, now } = input;
  if (!lead) return '';
  try {
    if (contact.status === 'novo') return firstContactText(lead, input.signer);
    if (contact.status === 'contatado' && isFollowUpDue(contact, now)) return followUpText(input.signer);
  } catch {
    // Lead sem cidade, motivo ou outro campo da mensagem: o campo começa vazio.
  }
  return '';
}

/** A última mensagem recebida parece pedido para parar e o Gabriel ainda não respondeu depois dela. */
export function stopRequestPending(messages: Pick<Message, 'direction' | 'body' | 'at'>[]): boolean {
  const lastIn = [...messages].reverse().find((m) => m.direction === 'entrada');
  if (!lastIn?.body || !looksLikeStopRequest(lastIn.body)) return false;
  return !messages.some((m) => m.direction === 'saida' && new Date(m.at) > new Date(lastIn.at));
}

const TZ = 'America/Sao_Paulo';
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
}
const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ });

export function dayLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(now)) return 'Hoje';
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: TZ });
}
export { dayKey };

/** Horário na lista: hora hoje, "ontem", dia da semana nos últimos 6 dias, data depois. */
export function listTime(iso: string | null, now: Date): string {
  if (!iso) return '';
  const d = new Date(iso);
  const days = Math.round((Date.parse(dayKey(now)) - Date.parse(dayKey(d))) / 86_400_000);
  if (days <= 0) return clock(iso);
  if (days === 1) return 'ontem';
  if (days < 7) return d.toLocaleDateString('pt-BR', { weekday: 'short', timeZone: TZ }).replace('.', '');
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: TZ });
}

/** Eventos gravados que ficam fora do histórico de propósito (internos, de erro ou de andamento do batch). */
export const HIDDEN_EVENTS: ReadonlySet<string> = new Set([
  'encontrado', 'mensagem_recebida', 'erro_analise', 'erro_pagina', 'erro_video', 'video_convertido', 'video_renderizado',
  'etapa_analisando', 'etapa_revisar', 'etapa_gerando_material', 'etapa_revisar_material',
]);

export type CrmEvent = { type: string; data: Record<string, unknown> };

/** Texto do histórico do contato para cada evento do lead. Eventos internos, sem texto, ficam de fora (null). */
export function eventLabel(e: CrmEvent): string | null {
  switch (e.type) {
    case 'abertura': return 'Página aberta';
    case 'mensagem_enviada': return e.data.kind === 'primeiro' ? 'Primeiro contato enviado' : e.data.kind === 'follow_up' ? 'Follow-up enviado' : e.data.kind === 'normal' ? 'Mensagem enviada' : null;
    case 'pedido_parar':
    case 'pediu_para_parar': return 'Pediu para parar';
    case 'numero_invalido': return 'Número sem WhatsApp';
    case 'conversa_aberta': return 'Conversa aberta';
    case 'contato_enviado': return 'Primeiro contato enviado';
    case 'follow_up_enviado': return 'Follow-up enviado';
    case 'etapa_vendido': return 'Vendido';
    case 'etapa_sem_interesse': return 'Sem interesse';
    case 'etapa_nao_contatar': return 'Não contatar';
    case 'etapa_descartado': return 'Descartado';
    case 'modelo_removido': return 'Página removida';
    case 'pagina_gerada': return 'Página gerada';
    case 'etapa_crm': return 'Material aprovado';
    case 'etapa_completar': return 'Lead avançado';
    case 'contrato_criado': return 'Contrato criado';
    case 'contrato_assinado': return 'Contrato assinado';
    case 'pagamento_recebido': return 'Pagamento recebido';
    case 'contato_criado': return 'Contato criado';
    case 'contato_ligado': return e.data.vinculado === false ? null : 'Contato ligado ao lead';
    case 'contato_desligado': return 'Contato desligado do lead';
    case 'pipeline_etapa': return `Etapa: ${commercialStageLabel(e.data.to as string | undefined)}`;
    case 'material_aberto': return e.data.kind === 'video' ? 'Abriu o vídeo do material' : 'Abriu a página do material';
  }
  if (e.type.startsWith('contato_')) {
    const status = STATUS_LABEL[e.type.slice(8) as ContactStatus];
    return status ? `Status: ${status.label}` : null;
  }
  return null;
}

/** Troca de responsável no Histórico, com quem trocou. */
export function responsibleLabel(e: { to_id: string | null; by_id: string | null }, nameOf: (id: string) => string): string {
  const to = e.to_id ? `Responsável: ${nameOf(e.to_id)}` : 'Sem responsável';
  return `${to} · ${e.by_id ? `por ${nameOf(e.by_id)}` : 'automático'}`;
}

const CHAT_STATE_LABEL: Record<string, string> = { aberto: 'Aberto', pendente: 'Pendente', fechado: 'Fechado' };

/** Texto do log na conversa: quem mudou, o quê, de qual valor para qual. */
export function chatLogLabel(log: ChatLog, by: string | null, nameOf: (id: string) => string): string {
  const who = by ? nameOf(by) : 'Sistema';
  if (log.field === 'responsavel') {
    if (!log.to) return `${who} removeu o responsável ${log.from ? nameOf(log.from) : ''}`.trim();
    return log.from ? `${who} alterou o responsável de ${nameOf(log.from)} para ${nameOf(log.to)}` : `${who} definiu ${nameOf(log.to)} como responsável`;
  }
  const label = (v: string | null) => (log.field === 'estado' ? CHAT_STATE_LABEL[v ?? ''] : STATUS_LABEL[v as ContactStatus]?.label) ?? v ?? '—';
  const change = `de ${label(log.from)} para ${label(log.to)}`;
  if (log.field === 'status') return `${who} alterou o status ${change}`;
  const verb = log.to === 'aberto' ? 'abriu o atendimento' : log.to === 'fechado' ? 'fechou o atendimento' : 'marcou o atendimento como pendente';
  const why = [log.reason, log.note].filter(Boolean).join(' — ');
  return `${who} ${verb} (${change})${why ? ` · ${why}` : ''}`;
}

/** Mudança de etapa da Comercial como log da conversa (contato com lead): quem moveu, de qual etapa para qual. */
export function stageLogLabel(data: { from?: string | null; to?: string; by?: string | null; automatico?: boolean }, nameOf: (id: string) => string): string {
  const who = data.by ? nameOf(data.by) : 'Sistema';
  const to = commercialStageLabel(data.to);
  return data.from ? `${who} alterou a etapa de ${commercialStageLabel(data.from)} para ${to}` : `${who} colocou o lead em ${to}`;
}

/** Tempo relativo: há 33 minutos, há 2 horas, há 3 dias. */
export function ago(iso: string | null, now: Date): string {
  if (!iso) return '—';
  const min = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} minuto${min === 1 ? '' : 's'}`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h} hora${h === 1 ? '' : 's'}`;
  const d = Math.floor(h / 24);
  return `há ${d} dia${d === 1 ? '' : 's'}`;
}

/** +55 11 98765-4321 */
export function formatPhone(e164: string): string {
  const d = e164.replace(/\D/g, '');
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : `+${d}`;
}
