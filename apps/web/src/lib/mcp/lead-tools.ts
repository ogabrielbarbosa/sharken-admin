import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  createLeadsFromSource,
  deleteBatchWithReport,
  deleteLeads,
  ensureLeadSource,
  listLeadSources,
  MAX_LEADS_PER_CALL,
  scopeDb,
  workspaceFilter,
  type Access,
  type CreatedLead,
  type Db,
} from '@lps/db';
import { AGENT_SITE_SIGNAL_KEYS, batchName, type AgentLeadData, type NewLeadInput } from '@lps/domain';

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
/** `writeDb` é o cliente admin, usado sempre preso a um workspace do usuário (scopeDb). */
type Ctx = { writeDb: Db; access: Access; baseUrl: string };

const ok = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

class Known extends Error {}

function safe<A>(fn: (args: A) => Promise<ToolResult>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof Known) return fail(e.message);
      console.error('Erro numa ferramenta de leads do MCP:', e);
      return fail('Erro ao gravar ou apagar os leads.');
    }
  };
}

const workspaceArg = z.string().optional()
  .describe('id ou slug do workspace (de listar_workspaces); obrigatório quando o usuário tem mais de um');

/** O workspace pedido, entre os do usuário; sem pedido, só vale quando ele tem um só. */
function pickWorkspace(access: Access, workspace?: string): { id: string; name: string } {
  if (!workspace) {
    if (access.workspaces.length === 1) return access.workspaces[0]!;
    throw new Known('Informe o workspace (veja listar_workspaces).');
  }
  const [id] = workspaceFilter(access, workspace);
  if (!id) throw new Known('Workspace não encontrado.');
  return access.workspaces.find((w) => w.id === id)!;
}

const text = (max: number) => z.string().max(max).optional();

/**
 * Campo do agente com tipo errado: vira INVALID em vez de derrubar o lote, e a resposta diz qual campo foi ignorado.
 * O JSON Schema mostrado ao cliente continua com o tipo certo.
 */
const INVALID = Object.freeze({ invalido: true });
const soft = <T extends z.ZodType>(schema: T) => schema.optional().catch(INVALID as never);

/** Booleano que também aceita "true"/"false" em texto (cliente com a lista de ferramentas antiga manda assim). */
const flag = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());

const isoDate = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'data inválida');
const email = z.string().trim().toLowerCase().pipe(z.email());
const origin = z.enum(['site', 'whois', 'cnpj']);
const MAX_REVIEWS = 10;
const MAX_PHOTOS = 30;
const MAX_ITEMS = 30;

const agentFields = {
  sem_apify: soft(flag).describe('true: não lê o Google pelo Apify para este lead (vale também o sem_apify da chamada)'),
  // Google
  place_id: soft(z.string().min(1).max(300)).describe('place_id do Google'),
  nota_google: soft(z.number().min(0).max(5)).describe('nota no Google, 0 a 5'),
  avaliacoes_google: soft(z.number().int().min(0)).describe('número de avaliações no Google'),
  fotos_google: soft(z.number().int().min(0)).describe('número de fotos no Google'),
  categorias: soft(z.array(z.string().max(120)).max(MAX_ITEMS)),
  descricao_google: soft(z.string().max(5000)).describe('texto do perfil no Google'),
  avaliacoes: soft(z.array(z.object({
    autor: z.string().max(200).nullish(), nota: z.number().min(1).max(5), texto: z.string().max(3000), data: z.string().max(40).nullish(),
  })).transform((a) => a.slice(0, MAX_REVIEWS))).describe(`até ${MAX_REVIEWS} avaliações (as excedentes são ignoradas)`),
  fotos: soft(z.array(z.url()).transform((a) => a.slice(0, MAX_PHOTOS))).describe(`URLs das fotos, até ${MAX_PHOTOS}`),
  aberto: soft(z.boolean()),
  // Instagram
  instagram_seguidores: soft(z.number().int().min(0)),
  instagram_posts: soft(z.number().int().min(0)),
  instagram_ultimo_post: soft(isoDate).describe('data ISO do último post'),
  // Site
  site_status: soft(z.enum(['funcionando', 'fora_do_ar', 'sem_site'])),
  site_sinais: soft(z.array(z.object({ key: z.enum(AGENT_SITE_SIGNAL_KEYS), ok: z.boolean(), label: z.string().max(120) })).max(20))
    .describe(`keys: ${AGENT_SITE_SIGNAL_KEYS.join(', ')}. Com site_status, a análise não lê o site de novo`),
  site_tempo_carregamento_ms: soft(z.number().int().min(0)),
  // Empresa e contatos (gravados em enrichment)
  cnpj: soft(z.string().max(30)), razao_social: soft(z.string().max(300)), nome_fantasia: soft(z.string().max(300)),
  situacao: soft(z.string().max(60)), atividade: soft(z.string().max(300)), data_abertura: soft(z.string().max(40)), porte: soft(z.string().max(60)),
  socios: soft(z.array(z.object({ nome: z.string().min(1).max(200), cargo: z.string().max(120).nullish() })).max(MAX_ITEMS)),
  dominio_titular: soft(z.object({ nome: z.string().max(200).nullish(), email: email.nullish() })),
  emails: soft(z.array(z.object({ email, origem: origin, nota: z.string().max(300).nullish() })).max(MAX_ITEMS)),
  telefones: soft(z.array(z.object({ e164: z.string().regex(/^\+\d{8,15}$/, 'e164 como +5511999998888'), celular: z.boolean(), origem: origin })).max(MAX_ITEMS)),
  // Análise
  resumo: soft(z.string().max(4000)).describe('com ele a IA do Sharken não refaz o resumo'),
  motivo: soft(z.string().max(2000)).describe('o motivo que aparece para o lead na mensagem'),
  fluxo: soft(z.enum(['criar_site', 'melhorar_site'])),
  score: soft(z.number().int().min(0).max(100)).describe('com ele a pontuação não é recalculada'),
  score_motivos: soft(z.array(z.object({ label: z.string().max(200), met: z.boolean(), points: z.number() })).max(MAX_ITEMS)),
};

const leadInput = z.object({
  nome: text(200).describe('nome do negócio; sem ele, vem do link até a análise achar o de verdade'),
  telefone: text(40).describe('celular ou fixo; sem DDI conta como do Brasil'),
  email: text(200),
  instagram: text(300).describe('link ou @ do perfil'),
  site: text(500),
  google_maps: text(1000).describe('link do lugar no Google Maps'),
  tipo_de_negocio: text(120),
  cidade: text(120),
  endereco: text(300),
  descricao: text(2000),
  ...agentFields,
});
type LeadArg = z.infer<typeof leadInput>;

const isInvalid = (v: unknown) => v === INVALID;
/** Campos do agente que vieram com tipo errado. */
const invalidFields = (l: LeadArg) => Object.keys(agentFields).filter((k) => isInvalid(l[k as keyof LeadArg]));
/** O valor, ou undefined se não veio ou veio inválido. */
const val = <T,>(v: T): Exclude<T, typeof INVALID> | undefined => (isInvalid(v) || v === null ? undefined : v) as never;

function toAgent(l: LeadArg): AgentLeadData {
  const titular = val(l.dominio_titular);
  const company = {
    cnpj: val(l.cnpj), legal_name: val(l.razao_social), trade_name: val(l.nome_fantasia), status: val(l.situacao),
    activity: val(l.atividade), opened_at: val(l.data_abertura), size: val(l.porte),
  };
  return {
    place_id: val(l.place_id), rating: val(l.nota_google), reviews_count: val(l.avaliacoes_google), images_count: val(l.fotos_google),
    categories: val(l.categorias), google_description: val(l.descricao_google),
    reviews: val(l.avaliacoes)?.map((r) => ({ author: r.autor ?? null, stars: r.nota, text: r.texto, date: r.data ?? null })),
    photos: val(l.fotos), is_open: val(l.aberto),
    instagram_followers: val(l.instagram_seguidores), instagram_posts: val(l.instagram_posts),
    instagram_last_post_at: val(l.instagram_ultimo_post) ? new Date(val(l.instagram_ultimo_post)!).toISOString() : undefined,
    site_status: val(l.site_status), site_signals: val(l.site_sinais), site_load_ms: val(l.site_tempo_carregamento_ms),
    company: Object.values(company).some(Boolean) ? company : undefined,
    partners: val(l.socios)?.map((p) => ({ name: p.nome, role: p.cargo ?? null })),
    domain_owner: titular && (titular.nome || titular.email) ? { name: titular.nome ?? null, email: titular.email ?? null } : undefined,
    emails: val(l.emails)?.map((e) => ({ email: e.email, source: e.origem, note: e.nota ?? null })),
    phones: val(l.telefones)?.map((t) => ({ e164: t.e164, mobile: t.celular, source: t.origem })),
    summary: val(l.resumo), reason: val(l.motivo), flow: val(l.fluxo), score: val(l.score), score_reasons: val(l.score_motivos),
  };
}

const toInput = (l: LeadArg): NewLeadInput => ({
  name: l.nome, phone: l.telefone, email: l.email, instagram_url: l.instagram, website_url: l.site, maps_url: l.google_maps,
  business_type: l.tipo_de_negocio, city: l.cidade, address: l.endereco, description: l.descricao,
});

/** Apagar é só para o dono do workspace (ou o administrador da plataforma). */
function requireOwner(access: Access, ws: { id: string }) {
  const role = access.workspaces.find((w) => w.id === ws.id)?.role;
  if (role !== 'owner' && !access.isAdmin) throw new Known('Só o dono do workspace pode apagar.');
}

/** Arquivos dos leads apagados (o mesmo bucket que o painel limpa ao apagar um batch). */
async function removeFiles(db: Db, paths: string[]) {
  if (!paths.length) return;
  const { error } = await db.storage.from('lead-assets').remove(paths);
  if (error) console.error('MCP: arquivos dos leads apagados ficaram no storage:', error.message);
}

const confirmArg = z.literal(true).describe('precisa ser true: a exclusão não tem como desfazer');

/** Leads pelo MCP: criar e apagar. Nenhuma mensagem é enviada ao lead. */
export function registerLeadTools(server: McpServer, { writeDb, access, baseUrl }: Ctx): void {
  server.registerTool('listar_fontes', {
    title: 'Listar fontes de leads',
    description:
      'Fontes personalizadas (batches manuais) onde os leads criados por criar_leads ficam agrupados. ' +
      'A fonte aparece como origem na Pipeline e em Batches.',
    inputSchema: z.object({ workspace: workspaceArg }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, safe(async ({ workspace }) => {
    const ws = pickWorkspace(access, workspace);
    const sources = await listLeadSources(scopeDb(writeDb, ws.id));
    return ok({
      workspace: ws.name,
      fontes: sources.map((b) => ({ id: b.id, nome: batchName(b), tipo_de_negocio: b.business_type, criada_em: b.created_at })),
    });
  }));

  server.registerTool('criar_leads', {
    title: 'Criar leads',
    description:
      `Cadastra até ${MAX_LEADS_PER_CALL} leads de uma vez, como o Novo lead do painel: cada um precisa de um nome ou de um link ` +
      '(site, Instagram ou Google Maps). Quem já existe no workspace (mesmo Google, @, domínio ou telefone) não é duplicado: ' +
      'é ligado à fonte e completado só nos campos vazios; com `sobrescrever: true`, os campos enviados substituem os de antes ' +
      '(nunca muda a etapa da Pipeline, o responsável nem os dados comerciais). Os novos vão para a análise e depois entram em ' +
      'Novo lead na Pipeline. Nenhuma mensagem é enviada. ' +
      '`fonte` é o nome da origem (ex.: "Agente IA · dentistas SP"): se não existir no workspace, é criada; sem `fonte`, ' +
      'o lead fica sem batch ("Manual").\n\n' +
      'Dados já coletados (todos opcionais) são gravados no lead e a análise não refaz o que veio: com nota_google e ' +
      'avaliacoes_google o Google não é lido pelo Apify; com site_status (e site_sinais, se funcionando) o site não é lido; ' +
      'com resumo/motivo a IA não reescreve; com score a pontuação não é recalculada. `sem_apify: true` (na chamada ou no lead) ' +
      'nunca usa o Apify, mesmo sem esses dados. Campo com tipo errado é ignorado e listado em `campos_ignorados`, sem derrubar o lote.',
    inputSchema: z.object({
      workspace: workspaceArg,
      fonte: z.string().max(120).optional().describe('nome da fonte personalizada; criada se ainda não existir'),
      tipo_de_negocio_da_fonte: z.string().max(120).optional().describe('só usado ao criar a fonte'),
      sem_apify: flag.optional().describe('true: nenhum lead da chamada é lido pelo Apify'),
      sobrescrever: flag.optional().describe('true: lead que já existe tem os campos enviados substituídos'),
      leads: z.array(leadInput).min(1).max(MAX_LEADS_PER_CALL),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safe(async ({ workspace, fonte, tipo_de_negocio_da_fonte, sem_apify, sobrescrever, leads }) => {
    const ws = pickWorkspace(access, workspace);
    const db = scopeDb(writeDb, ws.id);
    const source = fonte?.trim() ? await ensureLeadSource(db, fonte, tipo_de_negocio_da_fonte) : null;
    const results: CreatedLead[] = [];
    // Um por vez, porque o sem_apify pode ser de cada lead.
    for (const l of leads) {
      const [r] = await createLeadsFromSource(db, [{ ...toInput(l), agent: toAgent(l) }], {
        batchId: source?.batch.id ?? null, by: access.userId, via: 'mcp', overwrite: !!sobrescrever, noApify: !!sem_apify || val(l.sem_apify) === true,
      });
      results.push(r!);
    }
    const situacao = (r: CreatedLead) => (!r.ok ? 'erro' : !r.known ? 'criado' : r.updated ? 'atualizado' : 'ja_existia');
    return ok({
      workspace: ws.name,
      fonte: source ? { id: source.batch.id, nome: batchName(source.batch), criada_agora: source.created } : null,
      criados: results.filter((r) => situacao(r) === 'criado').length,
      atualizados: results.filter((r) => situacao(r) === 'atualizado').length,
      ja_existiam: results.filter((r) => situacao(r) === 'ja_existia').length,
      com_erro: results.filter((r) => !r.ok).length,
      leads: results.map((r, i) => {
        const ignored = invalidFields(leads[i]!);
        return {
          nome_enviado: leads[i]!.nome ?? null,
          situacao: situacao(r),
          ...(r.ok ? { id: r.id, ficha: `${baseUrl}/painel/leads/${r.id}` } : { erro: r.error }),
          ...(ignored.length ? { campos_ignorados: ignored } : {}),
        };
      }),
    });
  }));

  server.registerTool('apagar_leads', {
    title: 'Apagar leads',
    description:
      `Apaga até ${MAX_LEADS_PER_CALL} leads pelo id (de listar_leads), com o histórico, a entrada da Pipeline e as estratégias. ` +
      'Não apaga o lead que já tem conversa no WhatsApp, email, ligação, página publicada ou que virou cliente: ele volta como ' +
      '"mantido" com o motivo. Só o dono do workspace. Não tem como desfazer.',
    inputSchema: z.object({
      workspace: workspaceArg,
      lead_ids: z.array(z.uuid()).min(1).max(MAX_LEADS_PER_CALL),
      confirmar: confirmArg,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, safe(async ({ workspace, lead_ids }) => {
    const ws = pickWorkspace(access, workspace);
    requireOwner(access, ws);
    const db = scopeDb(writeDb, ws.id);
    const results = await deleteLeads(db, lead_ids);
    await removeFiles(writeDb, results.flatMap((r) => r.storagePaths ?? []));
    return ok({
      workspace: ws.name,
      apagados: results.filter((r) => r.result === 'apagado').length,
      mantidos: results.filter((r) => r.result === 'mantido').length,
      nao_encontrados: results.filter((r) => r.result === 'nao_encontrado').length,
      leads: results.map((r) => ({ id: r.id, situacao: r.result, ...(r.reason ? { motivo: r.reason } : {}) })),
    });
  }));

  server.registerTool('apagar_batch', {
    title: 'Apagar batch',
    description:
      'Apaga um batch ou fonte (id de listar_batches ou listar_fontes) e os leads que só ele encontrou, pela mesma regra do ' +
      'painel: o lead que também está em outro batch fica, ligado a esse outro; o que já tem conversa no WhatsApp ou virou ' +
      'cliente fica sem batch (volta em leads_mantidos). ' +
      'Batch ainda buscando no Apify não pode ser apagado. Só o dono do workspace. Não tem como desfazer.',
    inputSchema: z.object({ workspace: workspaceArg, batch_id: z.uuid(), confirmar: confirmArg }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, safe(async ({ workspace, batch_id }) => {
    const ws = pickWorkspace(access, workspace);
    requireOwner(access, ws);
    const db = scopeDb(writeDb, ws.id);
    const r = await deleteBatchWithReport(db, batch_id);
    if ('error' in r) throw new Known(r.error);
    await removeFiles(writeDb, r.storagePaths);
    return ok({ workspace: ws.name, batch_apagado: r.batch, leads_apagados: r.apagados, leads_mantidos: r.mantidos });
  }));
}
