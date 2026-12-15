import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  createLeadsFromSource,
  ensureLeadSource,
  listLeadSources,
  MAX_LEADS_PER_CALL,
  scopeDb,
  workspaceFilter,
  type Access,
  type Db,
} from '@lps/db';
import { batchName, type NewLeadInput } from '@lps/domain';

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
      return fail('Erro ao gravar os leads.');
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
});
type LeadArg = z.infer<typeof leadInput>;

const toInput = (l: LeadArg): NewLeadInput => ({
  name: l.nome, phone: l.telefone, email: l.email, instagram_url: l.instagram, website_url: l.site, maps_url: l.google_maps,
  business_type: l.tipo_de_negocio, city: l.cidade, address: l.endereco, description: l.descricao,
});

/** Criação de leads: a segunda escrita do MCP (a outra é a página). Nada é enviado ao lead. */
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
      'é completado com o que faltava e ligado à fonte, sem mudar a etapa. Os novos vão para a análise (o sistema lê o Google ' +
      'e o site) e depois entram em Novo lead na Pipeline. Nenhuma mensagem é enviada. ' +
      '`fonte` é o nome da origem (ex.: "Agente IA · dentistas SP"): se não existir no workspace, é criada; sem `fonte`, ' +
      'o lead fica sem batch ("Manual").',
    inputSchema: z.object({
      workspace: workspaceArg,
      fonte: z.string().max(120).optional().describe('nome da fonte personalizada; criada se ainda não existir'),
      tipo_de_negocio_da_fonte: z.string().max(120).optional().describe('só usado ao criar a fonte'),
      leads: z.array(leadInput).min(1).max(MAX_LEADS_PER_CALL),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, safe(async ({ workspace, fonte, tipo_de_negocio_da_fonte, leads }) => {
    const ws = pickWorkspace(access, workspace);
    const db = scopeDb(writeDb, ws.id);
    const source = fonte?.trim() ? await ensureLeadSource(db, fonte, tipo_de_negocio_da_fonte) : null;
    const results = await createLeadsFromSource(db, leads.map(toInput), { batchId: source?.batch.id ?? null, by: access.userId, via: 'mcp' });
    return ok({
      workspace: ws.name,
      fonte: source ? { id: source.batch.id, nome: batchName(source.batch), criada_agora: source.created } : null,
      criados: results.filter((r) => r.ok && !r.known).length,
      ja_existiam: results.filter((r) => r.ok && r.known).length,
      com_erro: results.filter((r) => !r.ok).length,
      leads: results.map((r, i) => ({
        nome_enviado: leads[i]!.nome ?? null,
        ...(r.ok
          ? { id: r.id, situacao: r.known ? 'ja_existia' : 'criado', ficha: `${baseUrl}/painel/leads/${r.id}` }
          : { situacao: 'erro', erro: r.error }),
      })),
    });
  }));
}
