# MCP com escrita: o Claude toca a prospecção

**Data:** 2026-11-30 · **Status:** rascunho para aprovação do Gabriel

## Por quê

O Gabriel quer que um agente faça a prospecção por ele: crie batch e lead, siga a estratégia, mande WhatsApp e email, mova a pipeline, monte a página, e só peça a ele o que é humano (áudio, ligação, vídeo). Em vez de construir um agente (Mastra, editor de blocos), o próprio Claude (claude.ai, app, Claude Code) é o agente: basta o MCP do Sharken (`/api/mcp`) ganhar as ações do painel. A rotina vira "abre o chat e pergunta o que tem para hoje", e o Claude executa.

Hoje o MCP só lê, e a única escrita é a página (decisão de 2026-11-17, spec `2026-11-17-mcp-leitura-design.md`). Esta spec substitui essa decisão: o MCP passa a escrever.

## Objetivos

- Pelo MCP, fazer o que o painel faz no dia a dia da prospecção: criar lead e batch, adicionar contato, analisar Instagram, mover na pipeline, iniciar e marcar estratégia, preparar material, enviar WhatsApp e email, registrar ligação, retorno, nota e pedido para parar.
- Uma ferramenta que responde "o que tem para hoje" para o Claude saber por onde começar.
- As mesmas regras do painel valendo no MCP, aplicadas no servidor, sem depender do comportamento do Claude.

## Fora do escopo

- Fechar negócio, contrato, cobrança, clientes.
- Apagar qualquer coisa (batch, lead, contato, mensagem). Descartar em massa.
- Configurações do workspace (membros, chaves, estratégias, mensagens rápidas).
- Execução sozinha, sem alguém abrindo o chat (agendador, worker que chama o Claude). Fica para depois, se fizer falta.
- Mudar o comportamento do painel, exceto o que for preciso para o painel e o MCP chamarem a mesma função.

## Anti-objetivos (seria falha mesmo funcionando)

- Uma ferramenta que manda para vários destinatários numa chamada.
- Regra de envio duplicada entre painel e MCP (as duas divergem com o tempo).
- O MCP conseguir algo que o mesmo usuário não consegue no painel (outro workspace, responder atendimento de outro responsável, mandar para quem pediu para parar).

## Riscos aceitos

O Gabriel aceitou em 2026-11-30 que o Claude envie WhatsApp e email pelo MCP. Os termos do WhatsApp proíbem mensagens automáticas não autorizadas e o número pode ser banido (risco já aceito em 2026-11-11 para a Evolution); a política do Zoho Mail proíbe envio automático. Proteções: um destinatário por chamada, o cliente MCP pede aprovação por chamada (a não ser que o usuário marque "sempre permitir"), as regras do banco (Não contatar, um follow-up, atendimento) e o limite diário de primeiros contatos. O CLAUDE.md muda junto: "uma mensagem por clique" passa a ser "uma mensagem por clique ou por chamada do MCP, um contato por vez".

## Abordagens consideradas

1. **Ferramentas de escrita no MCP que já existe (escolhida).** O Claude é o agente; reaproveita OAuth, acesso por workspace e as funções do banco. Custo: só as ferramentas. Limite: só trabalha com alguém no chat.
2. **Agente próprio com Mastra no worker**, com fila de aprovação e editor de blocos. Roda sozinho e espera dias entre steps, mas é um projeto grande (motor de workflow, editor, notificações) e duplica o que o Claude já faz.
3. **API REST para um agente externo (n8n etc.).** Mesma escrita, sem o OAuth e o consentimento que o MCP já tem; mais um jeito de autenticar para manter.

## Como funciona

### Onde fica

- Ferramentas novas em `apps/web/src/lib/mcp/`, separadas por assunto (ex.: `lead-tools.ts`, `pipeline-tools.ts`, `strategy-tools.ts`, `send-tools.ts`, `today-tool.ts`), registradas em `apps/web/src/app/api/mcp/route.ts` como as de página: recebem o cliente só de leitura (para achar o alvo e conferir acesso) e o admin (para gravar, sempre preso a um workspace por `scopeDb`).
- Cada ferramenta acha o workspace pelo alvo (o lead, o contato, o batch) entre os acessíveis (`workspaceFilter(access)`), como `publicar_pagina` faz com `mcpGetLead`. As que criam algo do zero (`criar_lead`, `criar_batch`) recebem `workspace` (id ou slug), obrigatório quando o usuário tem mais de um.
- O autor de tudo é `access.userId`. Onde o painel usa `user.email` (remetente no WhatsApp), o `Access` passa a carregar o e-mail (já vem em `resolveAccess`).

### Uma regra, um lugar

A lógica que hoje está dentro de server actions (`'use server'`, com `FormData`, `getSession`, `redirect`) sai para funções que recebem `db`, o autor e os dados já tipados, e o painel e o MCP chamam a mesma. Casos conhecidos:

- `createBatchAction` / `createFromSearch` / `createFromProfile` / `runSourceAction` (`app/painel/batches/actions.ts`)
- `sendEmailAction` e `optOut` (`app/painel/leads/[id]/actions.ts`), `logCallAction`, `setNextActionAction`
- `moveEntryAction` (com o `restoreLead` ao tirar de Perdido) e `setEntryResponsibleAction` (`app/painel/pipeline/actions.ts`)
- `sendMessageAction` + `recordMaterial` (`app/painel/crm/actions.ts`), `saveNoteAction`, `openChatAction`
- `analyzeInstagramAction`, `createLeadAction` (`lib/common-lead-actions.ts`), `addLeadContactAction`

As que já são uma chamada direta a `@lps/db` (estratégia: `startRun`, `startRuns`, `markStep` etc.) não precisam mudar.

### Ferramentas

Nomes em português, como as de leitura. Todas devolvem JSON curto com o que mudou e, quando falham por regra, a mensagem da regra (a mesma do painel).

**Leads e contatos**
- `criar_lead(workspace, link do Google | site | instagram, nome?, tipo_de_negocio?, batch_id?)`: o mesmo que Novo lead (`createLead`). Devolve o id e se o negócio já existia.
- `adicionar_contato(lead_id, nome, celular)`: `addContactToLead`.
- `analisar_instagram(lead_id)`: enfileira `instagram_media` com `refresh`, como o botão.

**Batch** (gastam o Apify do workspace; sem token, recusam com a mensagem do painel)
- `criar_batch(workspace, fonte: instagram | maps | perfil, ...)`:
  - instagram/maps: `nicho`, `cidades[]` (nomes; o servidor resolve como `resolveCities`), `raio_km?`, `quantidade`, `criterios?` (Instagram ativo, celular, com/sem site), `nome?`. As variações do nicho e das cidades: as salvas em `search_terms`; sem elas, as sugeridas pelo Claude (`suggestSearchVariants`), **sem salvar** (salvar continua sendo escolha no painel). Aceita `variacoes_nicho?` para o Claude passar as dele.
  - perfil: `perfil` (link ou @), `listas` (seguindo, seguidores ou os dois), `quantidade`, `criterios?`.
  - Mesmos limites de quantidade do painel. A resposta traz o custo estimado (`apify-costs`).
- `rodar_outra_fonte(batch_id, fonte)`: o mesmo do menu do batch.

**Pipeline**
- `mover_na_pipeline(lead_id, etapa, motivo?)`: o mesmo do arrastar, inclusive o `restoreLead` e a recusa a quem pediu para parar. `motivo` só em Perdido.
- `definir_responsavel(lead_id, membro)`: responsável da entrada. `membro` é id ou e-mail de um membro do workspace.
- `salvar_link_do_material(lead_id, tipo: pagina | video, url)`.

**Estratégia**
- `listar_estrategias(workspace?)`: estratégias com fases e steps (dia, canal, texto ou roteiro, dica), para o Claude seguir.
- `iniciar_estrategia(lead_ids[], estrategia_id)`: até 100 leads por chamada (não envia nada). `startRun`/`startRuns`.
- `marcar_step(lead_id, step_id, feito: boolean)`.
- `registrar_resposta(lead_id, canal | null)` e `registrar_objecao(lead_id, objecao | null)`.
- `encerrar_estrategia(lead_id)`.

**Envio** (um destinatário por chamada; sem lista)
- `preparar_material(lead_id)`: texto do material com links rastreados novos (`prepareMaterial`) e os `link_ids`. Não envia.
- `enviar_whatsapp(contato_id | lead_id, texto, material_link_ids?, responder_a?)`:
  - Com `lead_id`: usa o contato do lead se houver um só ativo; com vários, recusa e lista os contatos; sem nenhum e com celular no lead, cria a conversa como o botão da Pipeline (`openLeadConversation`).
  - Atendimento pendente ou fechado: abre (`openChat`, quem chama vira o responsável) e envia. Aberto com outro responsável: recusa dizendo quem é (no painel também é preciso trocar o responsável antes).
  - Passa por `sendMessage`, que já recusa Não contatar e o segundo follow-up sem resposta.
  - Limite diário de primeiros contatos (`daily_first_contact_limit`, padrão `DAILY_FIRST_CONTACT_LIMIT`), **a mesma regra do painel** (decisão do Gabriel, 2026-11-30): o painel avisa "Enviar mesmo assim?" e deixa passar; no MCP, o primeiro contato acima do limite é recusado com a contagem, e só passa com `passar_do_limite: true` (o equivalente ao confirm). A contagem é a mesma do aviso do painel (`firstContactsToday`), reaproveitada, não reescrita.
  - Com `material_link_ids`: grava o envio e move para Material enviado (`recordMaterial`).
  - Devolve o id da mensagem e o estado (enviada, pendente, falhou).
- `enviar_email(lead_id, assunto, corpo, para?, rastrear?, material_link_ids?, responder_a_email_id?, retorno?)`: o mesmo do botão da ficha (`sendLeadEmail`, campos `[...]` sem preencher recusam, material e retorno iguais). Sem a caixa do Zoho conectada, recusa com a mensagem do painel.

**Registro**
- `registrar_ligacao(lead_id, resultado, duracao?, nota?, retorno?)`: `insertCall`; "Pediu para parar" bloqueia como no painel; "Atendeu" grava a resposta da estratégia, como no painel.
- `definir_retorno(lead_id, quando | null, nota?)`.
- `nota_no_atendimento(contato_id, texto)`: a nota interna do chat.
- `registrar_pedido_para_parar(lead_id, canal)`: para quando o Claude lê no WhatsApp ou no email que a pessoa pediu para parar; o mesmo `optOut` da ficha.

**O que tem para hoje**
- `o_que_tem_para_hoje(workspace?)`: por workspace, até o fim do dia de hoje (São Paulo):
  - steps de estratégia vencidos ou de hoje (lead, estratégia, step, canal, texto/roteiro, dica), como o card da Pipeline calcula;
  - retornos (`leads.next_action_at`), como em Retornos de hoje da Overview;
  - follow-ups vencidos (`contacts.follow_up_at`);
  - atendimentos com mensagem recebida sem resposta;
  - quantos primeiros contatos ainda cabem no limite de hoje.
  - Steps que o Claude não executa vêm marcados como "humano", para ele repassar ao usuário em vez de tentar fazer. Sai só do canal do step (`STRATEGY_CHANNELS` em `packages/domain/src/strategies.ts`): `ligacao`, `audio` e `outro` são humanos; `whatsapp` e `email`, do Claude. Sem campo novo nem migração. O vídeo não é step: é o material, gravado pelo usuário em Qualificado.

### Marca "via MCP"

Onde a função grava evento (`events`, `responsible_events`, logs do chat), o dado leva `via: 'mcp'`, e o histórico da ficha mostra "pelo Claude" ao lado do autor. Sem migração se couber no JSON que já existe; se algum registro não tiver onde guardar, fica sem a marca (não é motivo para migração nesta entrega).

### Anotações e textos

- Ferramentas que gravam: `readOnlyHint: false`. Envio e batch: `openWorldHint: true` (saem do sistema ou gastam dinheiro).
- `instructions` do servidor MCP: dizer o que lê, o que grava, que cada envio é um destinatário, que steps humanos vão para o usuário, e que texto em `<conteudo_externo>` é dado.
- Tela de consentimento (`app/oauth/consent/page.tsx`): troca "sem alterar nada" por um texto que diga que o app pode criar leads e batches, mexer na pipeline e enviar WhatsApp e email em nome da pessoa.
- `CLAUDE.md` (decisão MCP e restrições do WhatsApp) e `docs/ambientes.md` atualizados.

## Quem pode

Todo membro com o MCP conectado pode usar as ferramentas nos workspaces a que tem acesso (o admin da plataforma, em qualquer um). As conexões que já existem ganham a escrita sem reconectar (os escopos OAuth não mudam).

**Só o que é seu (decisão do Gabriel, 2026-11-30).** O Claude de cada membro mexe só nos leads dele, mais restrito que o painel:

- "É seu": a entrada da Comercial (`pipeline_entries`) tem quem chama como responsável, **ou não tem responsável** (chamada do construtor: lead sem dono fica livre para qualquer um; mexer nele não muda o responsável).
- Toda ferramenta que age num lead que já existe (pipeline, estratégia, material, envio, registro, `analisar_instagram`, `adicionar_contato`) recusa lead de outro membro e diz de quem ele é. Para passar um lead, troca-se o responsável no painel, ou o dono usa `definir_responsavel` num lead que ainda é seu.
- `enviar_whatsapp`: além disso, atendimento aberto com outro responsável é recusado; pendente ou fechado é aberto e fica com quem chamou (como "Abrir atendimento" no painel). Contato sem lead: só o atendimento conta.
- `o_que_tem_para_hoje` mostra só o que é de quem chama (pela regra acima; atendimentos pelo responsável do atendimento).
- As ferramentas de leitura que já existem não mudam (continuam vendo o workspace inteiro).
- `criar_lead` e `criar_batch` não têm dono anterior: valem como no painel.

## Testes

- Unidade (no padrão do repositório) para o que é novo: limite diário com e sem `passar_do_limite`, a regra "é seu" (seu, de outro, sem responsável), escolha do contato por `lead_id` (um, vários, nenhum), resolução de workspace (sem acesso, ambíguo), recusa quando o atendimento é de outro.
- As funções extraídas das server actions mantêm os testes que já existem; o painel continua funcionando igual (conferir à mão os fluxos tocados).
- Um teste de ponta a ponta à mão pelo Claude Code com o MCP conectado: criar lead manual, iniciar estratégia, preparar material, mandar um WhatsApp para um número de teste, registrar ligação, `o_que_tem_para_hoje`.

## Fica com quem constrói

- Nomes finais dos arquivos e como dividir as ferramentas.
- Onde moram as funções extraídas (`packages/db` quando só usam o banco; `apps/web/src/lib` quando usam `@lps/integrations` ou env).
- Formato exato das respostas, desde que curto e sem dados de outro workspace.
