# Operação

## Pipeline Comercial

Spec: `docs/superpowers/specs/2026-11-29-pipeline-comercial-design.md`. Primeiro aborda, depois faz o material.

1. **Novo lead.** Todo lead analisado (de um batch ou cadastrado em Leads › Novo lead) entra sozinho. Faça a triagem no batch ou em Leads (tabela, com os filtros de triagem) ou na ficha: quem não serve, selecione e Descartar (vai para Perdido com motivo "Descartado").
2. **Tentando contato.** Abra a conversa pelo card da Pipeline ou pela ficha e envie a primeira mensagem (ela oferece o material, sem link). O card vai sozinho. No máximo um follow-up para quem não respondeu.
3. **Em conversa.** Vai sozinho quando a pessoa responde (WhatsApp ou email).
4. **Qualificado.** Quando a pessoa aceita receber o material e passa o contato certo, mova o card (arrastar, a etapa no CRM, ou Avançar no drawer que abre ao clicar no card). Para puxar as imagens do Instagram, clique em Analisar Instagram na ficha (em qualquer etapa; nada lê o Instagram sozinho). Monte a página e grave o vídeo (Loom) fora do sistema e cole os links no card ou na ficha.
5. **Material enviado.** Clique em "Enviar material" no CRM ou na ficha (WhatsApp ou email): a mensagem leva links rastreados e você revisa antes de enviar. O card vai sozinho e mostra se a página e o vídeo foram abertos; use isso no follow-up de fechamento.
6. **Negociação.** Mova à mão quando estiver conversando sobre fechar.
7. **Ganho.** "Fechar negócio" no CRM leva o card sozinho (e segue para contrato e cobrança). **Perdido:** à mão, com motivo; sozinho quando a pessoa pede para parar. Perdido que volta a falar volta para Em conversa, menos quem pediu para parar.

As automações só movem o card; nenhuma mensagem sai sem o seu clique.

## Página e vídeo

O sistema não gera página nem vídeo. Você monta a página de exemplo e grava o vídeo (por exemplo, no Loom) fora do sistema e cola os dois links no lead em Qualificado (card da Pipeline ou ficha). A página também pode ser publicada pelo MCP (`publicar_pagina`), que já grava o link.

## WhatsApp

- Configuração e webhook: `docs/ambientes.md`, seção "WhatsApp (Evolution API)". Rode `pnpm whatsapp:webhook` depois de configurar as variáveis e sempre que a URL do app mudar.
- Cada mensagem sai de um clique seu, um contato por vez. `DAILY_FIRST_CONTACT_LIMIT` só avisa quando o dia passa do limite de primeiros contatos.
- A conexão não é oficial e o número pode ser banido (risco aceito em 2026-11-11). Use um número dedicado, separado do pessoal.

## Mensagens e prompts

- Mensagens de WhatsApp: `packages/config/src/messages.ts`
- Prompts da IA (análise e sugestão de resposta): `packages/config/src/prompts.ts`

## Contrato no ZapSign

Crie um modelo DOCX no ZapSign com os campos `{{NOME}}`, `{{DOCUMENTO}}`, `{{SERVICO}}`, `{{VALOR}}` e `{{DATA_INICIO}}`, e coloque o token dele em `ZAPSIGN_TEMPLATE_ID`.

## Antes do primeiro contato

- Número de WhatsApp dedicado, separado do pessoal, conectado na Evolution.
- Análise de legítimo interesse (LGPD) registrada.
- Um lead fictício de cada fluxo, com o seu próprio telefone, passando por todas as etapas da Comercial (Novo lead até Ganho, com Enviar material e a abertura dos links), Fechar negócio, Contrato e Pagamento (sandbox).

## Pendências da Pipeline Comercial

Ordem de publicação: `pnpm db:migrate` (0038), `git push` na `main` e, junto com a Vercel, o worker (`sharken-worker` no Coolify). Confira no Coolify que o build do worker terminou; se o webhook não disparou, faça o redeploy à mão logo depois do push. Enquanto o worker antigo roda, o lead que ele leva de análise a revisar fica sem entrada na Comercial: a tela Pipeline cria a que faltar ao abrir (`ensureMissingEntries`), o Descartar também, e a 0039 preenche o resto antes de reescrever as etapas.

Depois de publicar o código e conferir a Pipeline em produção, aplique a 0039 (`docs/ambientes.md`, "Migração pendente"). Depois dela:

- Estreitar o tipo `LeadStage` (`packages/domain/src/stages.ts`) para `analisando`, `revisar`, `descartado`, `nao_contatar`, e tirar as etapas antigas de `canTransition`, `legacyStage` (`pipelines.ts`), `BOARD` (`pipeline-entries.ts`), `AFTER_QUALIFIED` (`apps/worker/src/instagram-from-site.ts`) e `STAGES_WITH_REASON` (ficha).
- Apagar `PIPELINE_COLUMNS`, `columnOf`, `dropMove` e os testes deles. Ainda leem `PIPELINE_COLUMNS`/`columnOf`: o rótulo da etapa antiga na ficha (lead sem entrada) e em Batches › Possíveis duplicados, e as colunas antigas do MCP (`mcp-read.ts`: `MCP_COLUMNS`, contagens de `listar_batches`/`ver_batch`). `dropMove` já não tem uso fora dos testes.
- Os rótulos de `etapa_vendido` (`describeEvent`, `apps/web/src/lib/crm.ts`) ficam para o histórico antigo; `leads.sold_at` deixa de ser gravado.
- Os itens do lead (`lead_assets`) já não têm tela para adicionar; o MCP ainda lê os antigos e o job `extract_asset` continua no worker. Decidir se a tabela e o job saem.
