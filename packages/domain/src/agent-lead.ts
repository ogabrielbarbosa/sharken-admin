import type { Enrichment, EnrichmentSource } from './enrichment';
import { flowFromSiteStatus } from './site-check';
import type { Flow, Lead, ScoreReason, SiteSignal, SiteStatus } from './types';

/**
 * Dados que um agente de prospecção já coletou e manda junto com o lead (MCP criar_leads), já validados.
 * Com eles a análise não precisa ler o Google, o site nem pedir o resumo à IA.
 */
export type AgentLeadData = {
  place_id?: string;
  rating?: number;
  reviews_count?: number;
  images_count?: number;
  categories?: string[];
  google_description?: string;
  reviews?: { author: string | null; stars: number; text: string; date: string | null }[];
  photos?: string[];
  is_open?: boolean;
  instagram_followers?: number;
  instagram_posts?: number;
  instagram_last_post_at?: string;
  site_status?: 'funcionando' | 'fora_do_ar' | 'sem_site';
  site_signals?: SiteSignal[];
  site_load_ms?: number;
  company?: {
    cnpj?: string; legal_name?: string; trade_name?: string; status?: string; activity?: string; opened_at?: string; size?: string;
  };
  partners?: { name: string; role: string | null }[];
  domain_owner?: { name: string | null; email: string | null };
  emails?: { email: string; source: EnrichmentSource; note: string | null }[];
  phones?: { e164: string; mobile: boolean; source: EnrichmentSource }[];
  summary?: string;
  reason?: string;
  flow?: 'criar_site' | 'melhorar_site';
  score?: number;
  score_reasons?: ScoreReason[];
};

/** Chaves dos sinais do site que o agente pode mandar (as mesmas da leitura do site, mais as de rastreio). */
export const AGENT_SITE_SIGNAL_KEYS = ['velocidade', 'https', 'celular', 'whatsapp', 'formulario', 'chat', 'pixel_meta', 'google_tag'] as const;

const AGENT_SITE_STATUS: Record<NonNullable<AgentLeadData['site_status']>, SiteStatus> = {
  funcionando: 'funcionando', fora_do_ar: 'fora_do_ar', sem_site: 'sem_link',
};
const AGENT_FLOW: Record<NonNullable<AgentLeadData['flow']>, Flow> = { criar_site: 'sem_site', melhorar_site: 'melhorar_site' };

const hasCompany = (c: AgentLeadData['company']) => !!c && Object.values(c).some((v) => v);
const hasEnrichment = (d: AgentLeadData) =>
  hasCompany(d.company) || !!d.partners?.length || !!d.domain_owner || !!d.emails?.length || !!d.phones?.length;

/** Monta o `enrichment` no mesmo formato da busca de contatos (site, WHOIS, CNPJ). */
export function agentEnrichment(d: AgentLeadData, websiteUrl: string | null, now = new Date()): Enrichment | null {
  if (!hasEnrichment(d)) return null;
  const emails = [...(d.emails ?? [])];
  const people: Enrichment['people'] = (d.partners ?? []).map((p) => ({ name: p.name, role: p.role ?? 'Sócio', source: 'cnpj' }));
  const owner = d.domain_owner;
  if (owner?.name) people.push({ name: owner.name, role: 'Titular do domínio', source: 'whois' });
  if (owner?.email && !emails.some((e) => e.email.toLowerCase() === owner.email!.toLowerCase())) {
    emails.push({ email: owner.email, source: 'whois', note: 'titular do domínio' });
  }
  const c = d.company;
  let domain: string | null = null;
  try {
    domain = websiteUrl ? new URL(websiteUrl).hostname.replace(/^www\./, '') : null;
  } catch {
    domain = null;
  }
  return {
    at: now.toISOString(),
    domain,
    company: c && hasCompany(c)
      ? {
        cnpj: c.cnpj ?? '', legal_name: c.legal_name ?? null, trade_name: c.trade_name ?? null, status: c.status ?? null,
        activity: c.activity ?? null, ...(c.opened_at ? { opened_at: c.opened_at } : {}), ...(c.size ? { size: c.size } : {}),
      }
      : null,
    emails,
    phones: d.phones ?? [],
    people,
    notes: ['Dados recebidos do agente de prospecção.'],
  };
}

/** Colunas do lead que o agente preenche. Nunca toca etapa, Comercial, contato ou responsável. */
export function agentLeadPatch(d: AgentLeadData, websiteUrl: string | null, now = new Date()): Partial<Lead> {
  const p: Partial<Lead> = {};
  if (d.place_id) p.place_id = d.place_id;
  if (d.rating !== undefined) p.rating = d.rating;
  if (d.reviews_count !== undefined) p.reviews_count = d.reviews_count;
  if (d.images_count !== undefined) p.images_count = d.images_count;
  if (d.categories) p.categories = d.categories;
  if (d.google_description) p.description = d.google_description;
  if (d.reviews) p.reviews = d.reviews.map((r) => ({ text: r.text, stars: r.stars, ...(r.author ? { author: r.author } : {}), ...(r.date ? { date: r.date } : {}) }));
  if (d.photos) p.photos = d.photos;
  if (d.is_open !== undefined) p.is_open = d.is_open;
  if (d.instagram_followers !== undefined) p.instagram_followers = d.instagram_followers;
  if (d.instagram_posts !== undefined) p.instagram_posts = d.instagram_posts;
  if (d.instagram_last_post_at) p.instagram_last_post_at = d.instagram_last_post_at;
  if (d.site_signals) p.site_signals = d.site_signals;
  if (d.site_load_ms !== undefined) p.site_load_ms = d.site_load_ms;
  // Site funcionando sem os sinais: a análise ainda lê o site (sem a situação gravada, ela confere).
  if (d.site_status && (d.site_status !== 'funcionando' || d.site_signals)) {
    p.site_status = AGENT_SITE_STATUS[d.site_status];
    p.flow = flowFromSiteStatus(p.site_status);
  }
  if (d.flow) p.flow = AGENT_FLOW[d.flow];
  const enrichment = agentEnrichment(d, websiteUrl, now);
  if (enrichment) p.enrichment = enrichment;
  if (d.summary) p.summary = d.summary;
  if (d.reason) p.reason = d.reason;
  if (d.score !== undefined) p.score = d.score;
  if (d.score_reasons) p.score_reasons = d.score_reasons;
  return p;
}

/** O que a análise do lead pula por já ter vindo do agente (ou por pedido de não usar o Apify). */
export function agentSkips(d: AgentLeadData, noApify: boolean) {
  return {
    /** Ler o Google pelo Apify. */
    maps: noApify || (d.rating !== undefined && d.reviews_count !== undefined),
    /** Pedir o resumo e o motivo à IA. */
    summary: !!d.summary,
    reason: !!d.reason,
    /** Recalcular a pontuação. */
    score: d.score !== undefined,
  };
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/**
 * Do patch do agente, só o que o lead que já existe ainda não tem (sem `sobrescrever`). Contagens zeradas
 * e a pontuação de antes da análise contam como vazias.
 */
export function fillEmpty(lead: Lead, patch: Partial<Lead>): Partial<Lead> {
  const out: Partial<Lead> = {};
  for (const [k, v] of Object.entries(patch) as [keyof Lead, unknown][]) {
    const current = lead[k];
    const empty = isEmpty(current) || ((k === 'reviews_count' || k === 'images_count') && current === 0);
    if (empty) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}
