import type { Lead } from './types';

// Email do lead: endereços, corpo, links rastreados, devoluções e modelos.

const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

const unescapeHtml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

/** Endereços de um campo como `"Fulano" <a@b.com>, c@d.com` (o Zoho manda com &lt; &gt;). Minúsculos, sem repetir. */
export function parseAddresses(raw: string | null | undefined): string[] {
  if (!raw || raw === 'Not Provided') return [];
  const found = unescapeHtml(raw).match(EMAIL_RE) ?? [];
  return [...new Set(found.map((e) => e.toLowerCase().replace(/^['.]+|['.]+$/g, '')))];
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  return parseAddresses(raw)[0] ?? null;
}

export function isValidEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw.trim());
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Link no texto: http(s)://… ou www.…, sem a pontuação do fim da frase.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
const trimUrl = (u: string) => u.replace(/[.,;:!?)\]]+$/, '');
const hrefOf = (u: string) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);

/** Links do texto, na ordem em que aparecem (repetidos contam uma vez). */
export function extractUrls(text: string): string[] {
  return [...new Set((text.match(URL_RE) ?? []).map((u) => hrefOf(trimUrl(u))))];
}

/**
 * Texto digitado no painel vira HTML simples: parágrafos, quebras de linha e links clicáveis.
 * `hrefFor` troca o destino de cada link (o link rastreado); sem ele, o link vai direto.
 */
export function textToEmailHtml(text: string, hrefFor?: (url: string) => string): string {
  const linked = (line: string) => {
    let out = '';
    let last = 0;
    for (const m of line.matchAll(URL_RE)) {
      const shown = trimUrl(m[0]);
      out += escapeHtml(line.slice(last, m.index));
      const url = hrefOf(shown);
      out += `<a href="${escapeHtml(hrefFor ? hrefFor(url) : url)}">${escapeHtml(shown)}</a>`;
      last = m.index! + shown.length;
    }
    return out + escapeHtml(line.slice(last));
  };
  return text
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${p.split('\n').map(linked).join('<br>')}</p>`)
    .join('\n');
}

/** Texto corrido de um HTML de email, para o resumo e a leitura do pedido para parar. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return '';
  return unescapeHtml(
    html
      .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Só a mensagem nova de uma resposta: corta a citação do email anterior ("Em ... escreveu:", "On ... wrote:",
 * "-----Original Message-----", linhas com >). Assim "parar" citado do nosso próprio texto não conta.
 */
export function stripQuoted(text: string): string {
  const lines = text.split('\n');
  const cut = lines.findIndex((l) =>
    /^\s*>/.test(l) ||
    /^\s*(em|on)\s.+(escreveu|wrote)\s*:?\s*$/i.test(l) ||
    /^-{2,}\s*(original message|mensagem original)/i.test(l) ||
    /^\s*(de|from):\s.+@/i.test(l));
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n').trim();
}

/** Remetente de aviso de devolução (o servidor que não conseguiu entregar). */
export function isBounceSender(address: string | null | undefined): boolean {
  return !!address && /^(mailer-daemon|postmaster|mail-daemon|bounce[s]?)(@|[+.-])/i.test(address);
}

/** Endereços citados num aviso de devolução, tirando os da própria caixa. */
export function bouncedAddresses(text: string, own: string[]): string[] {
  const mine = new Set(own.map((o) => o.toLowerCase()));
  return parseAddresses(text).filter((a) => !mine.has(a) && !isBounceSender(a));
}

// Clique de robô: filtros antivírus dos servidores abrem os links logo que o email chega.
const BOT_UA = /bot|crawler|spider|preview|scanner|proofpoint|mimecast|barracuda|safelinks|urldefense|fortiguard|symantec|trendmicro|microsoft office|outlook-ios|headless|python|curl|wget|go-http|java\//i;
export const BOT_CLICK_WINDOW_MS = 60_000;

/** Conta o clique? Não conta o que chega no primeiro minuto depois do envio nem o que vem de robô conhecido. */
export function countsAsClick(input: { sentAt: Date; now: Date; userAgent: string | null }): boolean {
  if (!input.userAgent || BOT_UA.test(input.userAgent)) return false;
  return input.now.getTime() - input.sentAt.getTime() >= BOT_CLICK_WINDOW_MS;
}

// Zoho: o servidor de login (accounts.zoho.com, .eu, .in...) diz o data center; a API do Mail fica no mesmo domínio.
// Lista fechada: o código de autorização e o token só vão para servidores do Zoho.
const ZOHO_DOMAINS = ['zoho.com', 'zoho.eu', 'zoho.in', 'zoho.com.au', 'zoho.com.cn', 'zoho.jp', 'zoho.sa', 'zoho.uk', 'zohocloud.ca'];

const zohoDomain = (url: string): string | null => {
  try {
    const u = new URL(url);
    const domain = u.hostname.replace(/^accounts\./, '');
    return u.protocol === 'https:' && u.hostname.startsWith('accounts.') && ZOHO_DOMAINS.includes(domain) ? domain : null;
  } catch {
    return null;
  }
};

export function zohoMailBase(accountsServer: string): string {
  const domain = zohoDomain(accountsServer);
  if (!domain) throw new Error(`Servidor do Zoho desconhecido: ${accountsServer}`);
  return `https://mail.${domain}`;
}

export function isZohoAccountsServer(url: string): boolean {
  return zohoDomain(url) !== null;
}

/** Assunto de resposta: um "Re:" só. */
export function replySubject(subject: string | null | undefined): string {
  const s = (subject ?? '').trim();
  return /^(re|res|resp)\s*:/i.test(s) ? s : `Re: ${s}`.trim();
}

// Modelos do email. [seu nome] vem das Configurações; quem envia edita antes de mandar.
// O primeiro contato e o follow-up só oferecem o material, sem link (como no WhatsApp).
// RASCUNHO: texto final é do Gabriel
export type EmailTemplateKey = 'primeiro_contato' | 'follow_up' | 'em_branco';
export const EMAIL_TEMPLATES: Record<EmailTemplateKey, { label: string; subject: string; body: string }> = {
  primeiro_contato: {
    label: 'Primeiro contato',
    subject: 'Uma página para a [nome do negócio]',
    body:
      'Olá, tudo bem?\n\nAqui é o [seu nome], faço sites para negócios locais em [cidade]. Vi a [nome do negócio] e preparei um modelo de página com os dados públicos de vocês, com um vídeo curto explicando.\n\nEste email chega ao responsável ou a quem cuida do marketing? Se fizer sentido, posso enviar o material por aqui. Se preferir não receber mais emails, é só responder pedindo.\n\nAbraço,\n[seu nome]',
  },
  follow_up: {
    label: 'Follow-up',
    subject: 'Re: Uma página para a [nome do negócio]',
    body:
      'Olá! Aqui é o [seu nome] de novo.\n\nAinda tenho aqui o modelo de página e o vídeo que preparei para a [nome do negócio]. Posso enviar para o responsável ou para quem cuida do marketing?\n\nSe não fizer sentido, é só responder que não mando mais.\n\nAbraço,\n[seu nome]',
  },
  em_branco: { label: 'Em branco', subject: '', body: '' },
};

/** Preenche o modelo com os dados do lead. Campo sem valor fica entre colchetes, para quem envia completar. */
export function fillEmailTemplate(text: string, lead: Pick<Lead, 'name' | 'city' | 'business_type' | 'page_url' | 'loom_url'>, signer: string | null): string {
  const values: Record<string, string | null | undefined> = {
    '[nome do negócio]': lead.name,
    '[cidade]': lead.city,
    '[tipo de negócio]': lead.business_type,
    '[link]': lead.page_url ?? lead.loom_url,
    '[seu nome]': signer,
  };
  return text.replace(/\[[^\]]+\]/g, (field) => values[field]?.trim() || field);
}

/** Campos do modelo que ficaram sem valor (o painel não deixa enviar com eles). */
export function unfilledFields(text: string): string[] {
  return [...new Set(text.match(/\[(nome do negócio|cidade|tipo de negócio|link|seu nome)\]/g) ?? [])];
}

// Ligações.
export const CALL_OUTCOMES = {
  atendeu: 'Atendeu',
  nao_atendeu: 'Não atendeu',
  caixa_postal: 'Caixa postal',
  ocupado: 'Ocupado',
  numero_errado: 'Número errado',
  pediu_para_parar: 'Pediu para parar',
} as const;
export type CallOutcome = keyof typeof CALL_OUTCOMES;
export const isCallOutcome = (v: string): v is CallOutcome => v in CALL_OUTCOMES;

/** "3:05" ou "12 min"; aceita "3:05", "3m", "185s", "3" (minutos). */
export function parseDuration(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  let m = /^(\d{1,3}):([0-5]\d)$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,4})\s*s(eg)?$/.exec(s);
  if (m) return Number(m[1]);
  m = /^(\d{1,3})\s*(m|min)?$/.exec(s);
  if (m) return Number(m[1]) * 60;
  return null;
}

export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Próxima ação a partir de "em N dias" às 9h de São Paulo (UTC−3). */
export function nextActionInDays(days: number, now = new Date()): Date {
  const sp = new Date(now.getTime() - 3 * 3_600_000);
  return new Date(Date.UTC(sp.getUTCFullYear(), sp.getUTCMonth(), sp.getUTCDate() + days, 12));
}

/** Data e hora de um <input type="datetime-local"> em São Paulo. */
export function parseLocalDateTime(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]! + 3, +m[5]!));
}
