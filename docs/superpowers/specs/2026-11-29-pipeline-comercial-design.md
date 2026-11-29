# Pipeline Comercial: abordar antes de fazer o material

Data: 2026-11-29. Substitui o quadro do batch (spec `2026-11-11-v2-pipeline-design.md`) nas partes que tratam das etapas depois da triagem.

## Por quê

Hoje a página e o vídeo são feitos antes do primeiro contato: o lead só vira conversa quando o link do Loom é colado (`saveLoomUrl` em `packages/db/src/pipeline.ts`), e a primeira mensagem já leva o link. Isso gasta tempo com quem nunca vai responder. O Gabriel quer inverter: primeiro abordar oferecendo o material ao responsável ou ao time de marketing, fazer a página e o vídeo só para quem aceitou, enviar, e acompanhar se a pessoa viu o material para fazer o follow-up até fechar.

Hoje também existem dois funis que não conversam: a etapa do lead (`leads.stage`, até "Pronto para abordar") e o status da conversa no CRM (`contacts.status`: novo, contatado, follow_up, em_conversa, fechado, perdido). A Pipeline Comercial junta os dois num só, do primeiro contato até a venda.

## Objetivos

- Batch volta a ser só de onde os leads vêm: abrir um batch mostra os leads dele em tabela, como a tela Leads.
- Uma tela nova, **Pipeline**, com o quadro da Pipeline Comercial, do primeiro contato até Ganho/Perdido.
- Saber, no card, se o lead abriu a página e o vídeo enviados, para decidir o follow-up de fechamento.
- Estrutura pronta para outras pipelines no futuro: um lead pode estar em várias, uma vez em cada.

## Fora do escopo

- Pipelines configuráveis (criar, renomear, reordenar etapas). A Comercial é fixa, definida no código.
- Tela para criar uma segunda pipeline.
- Saber quanto do vídeo a pessoa assistiu (o Loom não nos dá isso; só sabemos se o link foi aberto).
- Gerar página ou vídeo automaticamente.

## Anti-objetivos

- Qualquer envio automático ou em massa, por WhatsApp ou email. As automações só **movem cards**; toda mensagem sai de um clique, um contato por vez (restrições do WhatsApp no `CLAUDE.md`).
- Dois status comerciais que podem se contradizer para o mesmo lead.
- Perder links de página/vídeo, conversas ou histórico dos leads que já estão no quadro de hoje.

## Abordagens consideradas

- **A. Renomear as etapas de `leads.stage`.** Mais rápido, mas a etapa fica presa ao lead e uma segunda pipeline exigiria refazer tudo.
- **B. Entrada na pipeline como registro próprio (escolhida pelo Gabriel).** Tabela `pipeline_entries` com lead, pipeline e etapa. A Comercial é a única por enquanto, com etapas fixas no código, então as automações continuam simples; outra pipeline depois é só outra chave.
- **C. Pipelines configuráveis já agora.** O Gabriel não quer isso agora, e etapas que o sistema não conhece tornam as automações frágeis.

## O fluxo

```
Lead analisado (de um batch ou manual) ──sozinho──▶
  Novo lead → Tentando contato → Em conversa → Qualificado → Material enviado → Negociação → Ganho
                                                                                            ↘ Perdido (de qualquer etapa)
```

| Etapa | Significa | Como entra |
|---|---|---|
| Novo lead | Lead analisado que passou nos critérios do batch, ainda sem mensagem. A triagem acontece aqui: abordar ou descartar | Sozinho, quando o worker termina a análise (`analisando` → `revisar`), ou ao cadastrar um lead manual |
| Tentando contato | Primeira mensagem enviada, sem resposta | Sozinho, ao enviar a primeira mensagem (WhatsApp ou email) a qualquer contato do lead |
| Em conversa | A pessoa respondeu | Sozinho, ao chegar mensagem ou email do lead estando em Novo lead ou Tentando contato |
| Qualificado | Aceitou receber o material e passou o contato certo. Aqui o Gabriel faz a página e grava o vídeo | Manual (arrastar ou escolher no CRM/ficha) |
| Material enviado | Página e/ou vídeo enviados | Sozinho, ao enviar a mensagem de material pelo botão "Enviar material" |
| Negociação | Conversando sobre fechar | Manual |
| Ganho | Fechou | Sozinho ao concluir "Fechar negócio" no CRM, ou manual |
| Perdido | Não vai fechar, ou descartado na triagem | Manual, com motivo; "Descartar" em Novo lead (motivo "Descartado", e o lead fica `descartado`); sozinho quando a pessoa pede para parar (bloqueio global, como hoje) |

Regras:
- As automações só avançam, nunca voltam um card. Manualmente dá para ir a qualquer etapa (arrastar), registrando quem fez.
- Perdido que volta a falar volta para Em conversa (como o `sem_interesse → crm` de hoje), exceto quem pediu para parar.
- A política de alcance do WhatsApp não muda: primeira mensagem + no máximo um follow-up para quem nunca respondeu (`outreachKind`). Depois que a pessoa respondeu, o follow-up de fechamento em Material enviado é livre.

## Triagem (batch e Leads)

- `/painel/batches/[id]` deixa de ter o quadro (e as subrotas `abordar`, `aguardar`, `completar`, `conversa`, `material`, `revisar`, `vendido`). Mostra a tabela de leads da tela Leads (`listAllLeads`) filtrada pelo batch, com o bloco "Analisando/encontrados" que já existe, os filtros de revisão (`ReviewFilters`) e o menu do batch.
- A tabela (no batch e em Leads) ganha a coluna **Comercial** (etapa) e seleção múltipla com a ação **Descartar**. Não há "enviar para a pipeline": todo lead analisado já entra em Novo lead (decisão do Gabriel em 2026-11-29).
- `leads.stage` fica só com o ciclo do próprio lead: `analisando` → `revisar` (pronto para triagem), `descartado`, `nao_contatar`. Os valores `completar`, `pagina`, `video`, `crm`, `vendido`, `sem_interesse` deixam de ser usados (ver Migração).
- Descartar marca o lead como `descartado` e leva a entrada para Perdido com motivo "Descartado". Restaurar (`restoreLead`) volta o lead para `revisar` e a entrada para Novo lead.

## Tela Pipeline

- Item novo no menu, **Pipeline** (`/painel/pipeline`), acima de Atendimento. Por enquanto mostra só a Comercial, sem seletor de pipeline.
- Quadro com as colunas da tabela acima, reaproveitando `components/pipeline` (board, column, lead-card, drag).
- **Origem** (pedido do Gabriel): todo lead tem uma, e ela aparece no card e é o filtro principal do quadro. É o batch de onde ele saiu (`leads.batch_id`, o primeiro batch; o nome via `batchName`) ou **Manual** (lead sem batch, cadastrado em Novo lead). Um lead achado de novo por outro batch mantém a origem; os outros batches continuam em `batch_leads`. Trocar o batch na ficha troca a origem.
- Filtros (com `Select`, `autoSubmit`): origem, responsável.
- Card: nome, origem, responsável (`ResponsiblePicker`), dias na etapa, próximo retorno (`next_action_at`) e, em Material enviado, as marcas **Página aberta** / **Vídeo aberto** (com data) ou "Não abriu". O clique abre a conversa (um contato) ou a lista de conversas (vários ou nenhum), como o card de Pronto para abordar faz hoje. Em Novo lead, o card também abre a ficha para decidir (abordar ou descartar).
- Em Qualificado, o card mostra o que falta do material (página, vídeo) e aceita colar os links (`LinkModal`), sem mudar de etapa.

## Material enviado e rastreio

- Botão **Enviar material** no CRM (painel da conversa) e na ficha, ativo quando o lead tem página ou vídeo. Monta a mensagem de material com links rastreados, que o Gabriel edita antes de enviar; enviada, move para Material enviado.
- Links rastreados: tabela `material_links` (lead, tipo página/vídeo, url de destino, mensagem ou email em que saiu, primeiro clique, contagem) e rota pública `/api/m/<id>`, no molde de `/api/e/<id>` (mesma regra `countsAsClick`: clique de robô ou no primeiro minuto não conta).
- O clique vira evento no histórico do lead e aparece em Atividades.
- Por email, o mesmo botão no compositor usa os mesmos links.

## Mensagens

- As primeiras mensagens de `packages/config/src/messages.ts` (`sem_site`, `fora_do_ar`, `melhorar_site`) e o `follow_up` passam a **oferecer** o material, sem link: pedem para falar com o responsável/marketing e perguntam se podem enviar. Entra uma mensagem nova, `material`, com `[link página]` e `[link vídeo]`. **O texto final é do Gabriel** (decisão comercial); o builder escreve um rascunho e marca para revisão.
- Os modelos de email (`packages/domain/src/email.ts`) seguem a mesma lógica.

## CRM

- Quando o contato tem lead, o painel da conversa mostra e muda a **etapa da Comercial** no lugar do status. O seletor e os logs (`direction = 'log'`, campo `status`) passam a falar das etapas da pipeline.
- `contacts.status` continua existindo por número, porque a política de alcance (`outreachKind`, `sendBlockReason`, `follow_ups_without_reply`) depende dele. Ele segue sendo atualizado como hoje, mas não aparece mais como funil para contato com lead. Contato sem lead (WhatsApp direto, manual) segue com o status de hoje.
- "Fechar negócio" concluído move a entrada para Ganho.
- **Sincronia (decisão do builder, revisável):** a entrada manda. Ganho grava `fechado` nos contatos ativos do lead; Perdido grava `perdido` (e pedido para parar continua `nao_contatar`). Mensagem recebida de um contato `perdido` volta o contato para `em_conversa` (como hoje) e a entrada Perdido para Em conversa. Assim `outreachKind` nunca contradiz o card.
- **Vários contatos (decisão do builder):** a automação olha qualquer contato do lead (o primeiro envio de qualquer um move para Tentando contato; a primeira resposta de qualquer um, para Em conversa). Um contato perdido ou bloqueado não move a entrada enquanto outro segue ativo, como a regra de hoje.
- **Quando nasce a conversa (decisão do builder):** como todo lead entra sozinho, a conversa não é criada na entrada (lotaria o CRM). Ela nasce quando alguém abre a conversa pelo card ou pela ficha (`createContactFromLead`, se o lead tem celular). Só com email: a primeira mensagem por email faz a automação. Sem celular e sem email: fica em Novo lead até um número ser adicionado.
- **Lead fora da pipeline que conversa (decisão do builder):** mensagem recebida de um contato cujo lead não tem entrada cria a entrada em Em conversa; envio de primeira mensagem cria em Tentando contato. Lead descartado ou bloqueado não entra sozinho.

## Dados

- `pipeline_entries`: `id`, `workspace_id`, `pipeline text` (por enquanto só `'comercial'`, com `check`), `lead_id`, `stage text` (check com as etapas da Comercial), `stage_changed_at`, `responsible_id`, `lost_reason`, `created_at`, `updated_at`. `unique (pipeline, lead_id)`. RLS por membro do workspace, como as outras tabelas. A definição das etapas, transições e automações fica em `packages/domain/src/pipelines.ts`.
- Responsável (decisão do builder): a entrada nasce com o responsável do lead (`leads.responsible_id`), ou sem responsável até alguém abrir a conversa (aí fica quem abriu). Depois disso o responsável comercial é o da entrada (trocas em `responsible_events`); `leads.responsible_id` fica como responsável da triagem. O atendimento (contato) segue com o dele, como hoje.
- Histórico: cada troca de etapa grava em `events` do lead (`type = 'pipeline_etapa'`, `data = { pipeline, from, to, by, automatico }`), e aparece na timeline da ficha.
- Imagens do Instagram: o job `instagram_media` passa a ser enfileirado quando a entrada chega em Qualificado (hoje é ao virar `completar`). O botão "Analisar Instagram" da ficha continua.

## Migração dos leads de hoje

Em duas migrações, para valer a regra "acrescentar antes de usar, remover depois":

1. Cria `pipeline_entries` e `material_links` e preenche a Comercial a partir do estado atual, sem mexer em `leads.stage`:
   - `revisar`, `completar`, `pagina`, `video`, `crm` → **Novo lead** (decisão do Gabriel: os de hoje recomeçam do início). Links de página/vídeo e conversas ficam como estão.
   - `vendido` e `crm` com contato `fechado` → Ganho; `sem_interesse` → Perdido (decisão do builder: quem já fechou ou já se perdeu não volta para o começo).
   - `descartado` e `nao_contatar` → sem entrada (decisão do builder: os descartados pelos critérios do batch são muitos e lotariam Perdido; eles seguem visíveis na tabela de Leads como Descartado). Daqui para a frente, o descartado automático pelos critérios também não ganha entrada; só o descarte feito na pipeline vai para Perdido.
   - `analisando` → sem entrada (entra quando a análise terminar).
2. Depois que o código novo estiver publicado: `leads.stage` dos valores antigos (`completar`…`sem_interesse`) vira `revisar`, e o check da coluna passa a aceitar só `analisando`, `revisar`, `descartado`, `nao_contatar`.

## O que muda em volta

Tudo que lê `leads.stage` precisa olhar a entrada da Comercial quando a pergunta é comercial: Overview e métricas (`packages/db/src/overview.ts`, `packages/domain/src/metrics.ts`, `batch-summary.ts`), retenção (`packages/domain/src/retention.ts`: lead com entrada a partir de Em conversa não expira), MCP (`mcp-read.ts`: `listar_leads`/`ver_lead` devolvem a etapa da Comercial; `publicar_pagina` só grava o link, sem mover), duplicados (`duplicates.ts`, ao juntar dois leads as entradas viram uma, fica a mais avançada), edição do lead (`lead-edit.ts`), ingestão do WhatsApp e do email (automações acima), `restoreLead` (restaurar descartado volta para `revisar`).

## Deixado para o builder

- Layout exato da tabela do batch e da coluna Comercial; quais colunas da tabela Leads aparecem no batch.
- Como a Overview mostra o funil da Comercial (contagem por etapa, conversão).
- Detalhes do arrastar (quais colunas aceitam soltar, confirmação ao ir para Perdido com motivo).
- Atualização em tempo real do quadro (Realtime, como o CRM, ou `AutoRefresh`).
- Atualizar `CLAUDE.md` e `docs/operacao.md` com o processo novo.
