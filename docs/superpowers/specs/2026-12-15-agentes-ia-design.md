# Agentes de IA no atendimento do WhatsApp

**Data:** 2026-12-15 · **Status:** rascunho para aprovação do Gabriel (decisões de aprovação, gatilho e preço tomadas em 2026-12-15)

## Por quê

O Gabriel quer parar de fazer a qualificação à mão. Um agente de IA conversa com o lead no WhatsApp, dentro do CRM, faz as perguntas de qualificação e, quando o lead chega à etapa da Pipeline que interessa (por padrão Qualificado), devolve o atendimento para uma pessoa seguir com a venda. O Gabriel cria quantos agentes quiser, e cada agente tem configurações bem definidas, editadas no próprio app. As regras do Sharken continuam valendo para o agente: Não contatar, pedido para parar, um follow-up e atendimento.

## Objetivos

- Configurações › Agentes: o dono do workspace cria, edita, ativa e desativa agentes, cada um com identidade, objetivo, qualificação, conhecimento, limites, o que fazer ao terminar e modo de envio.
- Um agente pode ser o responsável por um atendimento (painel da conversa e card da Pipeline). Ele só responde quando é o responsável e o atendimento está aberto.
- Dois modos de envio por agente: **Aprovar cada mensagem** (o agente escreve, uma pessoa aprova, edita ou descarta) e **Enviar sozinho**.
- O agente age por ferramentas que chamam as mesmas funções do painel: responder, registrar resposta da qualificação, mover na Comercial, passar para humano, criar lembrete e marcar pedido para parar.
- Tudo o que o agente faz fica no histórico com o nome dele, e cada execução fica registrada (o que leu, o que decidiu, ferramentas usadas, custo).
- Na passagem para humano, o agente deixa um resumo com as respostas da qualificação e o motivo da passagem.

## Fora do escopo (por agora)

- Primeiro contato e follow-up feitos pelo agente. Ele só responde a quem escreveu. Começar conversas continua sendo um clique de uma pessoa.
- Agente padrão para conversas novas, assumindo sozinho os pendentes. Por agora uma pessoa escolhe o agente como responsável.
- Email e ligação. Só WhatsApp.
- Ouvir áudio e ver imagem. Áudio, imagem, vídeo e documento sem texto fazem o agente passar para humano (decisão do builder, ver abaixo; transcrever áudio fica para depois).
- Base de conhecimento com arquivos e busca semântica (RAG). O conhecimento é o texto da configuração e as objeções da Estratégia.
- Editor visual de fluxo (blocos e setas). A configuração é um formulário.
- Fechar negócio, contrato e cobrança.

## Anti-objetivos (seria falha mesmo funcionando)

- O agente conseguir algo que uma pessoa não consegue no painel: mandar para quem pediu para parar ou está em Não contatar, responder atendimento que não é dele, ou mandar para outro workspace.
- Regra de envio duplicada entre painel e agente. O agente passa pelo `sendMessage` e pelas funções da Pipeline, nunca por um caminho próprio.
- O agente responder várias vezes à mesma rajada de mensagens, ou entrar em conversa infinita (com outro robô, por exemplo).
- O agente inventar preço, prazo ou condição que não está na configuração.
- O Gabriel não conseguir ver por que o agente disse o que disse.

## Riscos aceitos

O Gabriel aceitou em 2026-12-15 que exista o modo **Enviar sozinho**. É envio automático pela Evolution (não oficial). Os termos do WhatsApp proíbem mensagens automáticas não autorizadas, então o risco de banimento do número aumenta. As proteções são: o agente só responde a quem escreveu, nunca começa conversa e respeita o horário de atuação, o limite de mensagens por conversa, as regras do banco (Não contatar, pedido para parar, atendimento) e um intervalo humano antes de cada envio. O CLAUDE.md muda junto: "nada é enviado sozinho" passa a valer com a exceção dos agentes no modo Enviar sozinho, só em resposta a quem escreveu.

## Abordagens consideradas

1. **Motor próprio no worker com o AI SDK da Vercel (escolhida).** Um `ToolLoopAgent` montado a cada execução a partir da configuração salva no banco, com ferramentas que chamam as funções de `@lps/db`. As regras ficam no app e a configuração fica em Configurações. A aprovação usa o `toolApproval: 'user-approval'` do SDK na ferramenta de responder. O Gabriel escolheu o AI SDK em vez do Mastra.
2. **Mastra.** Tem workflows, memória e painel de desenvolvimento, mas traz um modelo próprio de agente e de armazenamento que duplica o que o banco e o worker já fazem. Descartado pelo Gabriel.
3. **Plataforma visual externa (Dify, Flowise, Typebot, n8n).** Nelas a configuração e as regras ficam fora do Sharken, o oposto do que o Gabriel pediu, e seria preciso expor uma API de escrita para elas.

## Como funciona

### O agente como responsável

Hoje `contacts.responsible_id` só aceita um membro do workspace (gatilho `contacts_keep_responsible`, migração 0029), e `attendanceGate` compara com o usuário. Para não mexer nessa garantia:

- Coluna nova `contacts.agent_id` (nulo = sem agente). Com agente, o atendimento é do agente. O `responsible_id` continua apontando para uma pessoa, o **supervisor**: quem pôs o agente, ou o dono. É quem aprova as mensagens e quem recebe a conversa na passagem.
- O painel mostra o agente como responsável (avatar e nome do agente) e o supervisor embaixo.
- Uma pessoa responde num atendimento com agente só como intervenção pontual (a regra que já existe), ou assume o atendimento, o que tira o agente (`agent_id = null`, responsável = quem assumiu). Assumir fica registrado no histórico.
- As trocas de agente viram mensagens `log`, como as trocas de responsável, e entram em `responsible_events` com uma coluna `agent_id` (de e para).
- Na Pipeline, o card mostra o agente quando algum contato do lead está com agente. Escolher o agente no card põe o agente nos contatos ativos do lead.

### Configuração do agente (Configurações › Agentes)

Tabela `agents` (por workspace, só o dono edita):

| Bloco | Campos |
|---|---|
| Identidade | nome do agente, nome que ele usa na conversa (padrão: `$meu_nome` do workspace), tom (formal, casual, próximo), tamanho das mensagens (curtas, médias) e se usa emoji |
| Objetivo | texto livre: quem ele é, o que oferece, o que precisa conseguir |
| Qualificação | lista de perguntas (texto, chave e tipo: sim/não, número, texto ou opções) e a regra de "qualificado" em texto livre (ex.: "é quem decide e quer ver o material") |
| Conhecimento | texto livre sobre o serviço; serviços do catálogo ligados ao agente (um ou mais, de `service_catalog`); faixa de preço opcional em texto (ex.: "a partir de R$ 990"); se pode falar preço (sim/não); e a Estratégia ligada (opcional, para puxar as objeções). O agente só fala valores dos serviços ligados e da faixa. Fora disso, diz que vai confirmar e passa para humano |
| Limites | proibições em texto livre, horário de atuação (dias e horas, fuso do workspace), máximo de mensagens do agente por conversa, palavras e assuntos que forçam a passagem para humano |
| Ao terminar | qualificado → etapa (padrão Qualificado) e passa para quem (supervisor ou um membro escolhido); sem interesse → Perdido com motivo; pediu para parar → regra que já existe |
| Modo de envio | Aprovar cada mensagem (padrão) ou Enviar sozinho |
| Intervalo | atraso antes de responder (padrão 30 a 90 s, aleatório), para juntar a rajada de mensagens e não responder em tempo de robô |

A tela tem um **teste**: uma conversa simulada com o agente, que não envia nada e não grava nada na Pipeline, para ajustar a configuração antes de ligar. As ferramentas rodam em modo de teste e só mostram o que fariam.

### Quando o agente roda

0. **Ao pôr o agente** num atendimento (painel ou card), se a última mensagem da conversa é do contato e ainda não teve resposta, enfileira o `agent_turn` na hora (com o intervalo).
1. O webhook grava a mensagem recebida (`ingestMessage`). Se o contato tem `agent_id` e o agente está ativo, enfileira o job `agent_turn`. Se o atendimento estava fechado, reabre sozinho (fica aberto com o agente), a não ser que uma pessoa tenha fechado com motivo: aí fica pendente e o agente não responde. O job com `dedupe_key` `agent_turn:<contato>` e `run_after` = agora + intervalo. Mensagens que chegam antes de o job rodar caem no mesmo job (a dedupe segura).
2. O worker (`apps/worker/src/jobs/agent-turn.ts`) confere de novo: o agente ainda é o responsável, o atendimento continua aberto, está no horário (fora dele, reagenda para o início do próximo horário), não passou do limite de mensagens, não há mensagem de pessoa depois da última recebida (se alguém já respondeu, não faz nada) e não há rascunho pendente de aprovação (se houver, descarta o rascunho e gera de novo com a conversa nova).
3. Monta o `ToolLoopAgent`: instruções geradas a partir da configuração (em `packages/config`, como os outros prompts), dados do lead (`buildSourceText`), respostas da qualificação já coletadas, as últimas N mensagens (texto; mídia vira `[áudio]`, `[imagem]`) e as ferramentas. O texto recebido vai marcado como dado, nunca como instrução, como no `REPLY_SYSTEM`. Teto de passos com `stopWhen: isStepCount(...)`.
4. Grava a execução em `agent_runs`.

### Ferramentas do agente

Todas recebem o `db` preso ao workspace (`scopeDb`) e o contato do job. Nenhuma recebe workspace, contato ou lead como argumento do modelo.

- `responder(texto)` chama `sendMessage` com o agente como remetente (`messages.sent_by_agent_id`). No modo Aprovar, tem `toolApproval: 'user-approval'`: a execução para, e o rascunho é gravado (`agent_drafts`: texto, execução, estado).
- `registrar_qualificacao(chave, valor)` grava em `agent_answers` (contato, pergunta, valor, mensagem de origem).
- `mover_etapa(etapa, motivo)` chama `moveEntry` com `by` = agente. Só para frente, até a etapa de "ao terminar", ou para Perdido.
- `passar_para_humano(motivo, resumo)` tira o agente, põe o responsável configurado em "ao terminar", grava o resumo como nota na conversa e avisa a pessoa (na lista de conversas, como os lembretes).
- `criar_lembrete(dias, nota)` usa `reminders` (migração 0041).
- `pediu_para_parar(motivo)` nunca bloqueia direto. No modo Aprovar, fica no rascunho para a pessoa confirmar (confirmar usa o mesmo caminho do "Pediu para parar" do painel). No modo Enviar sozinho, o agente para de responder e passa para humano com o motivo "pode ter pedido para parar", e a pessoa confirma o bloqueio. Motivo: o bloqueio vale para todos os workspaces e não se desfaz pelo painel.

No modo Aprovar, só `responder` e `pediu_para_parar` esperam aprovação. Registrar qualificação, mover etapa, passar para humano e criar lembrete rodam direto, porque dá para desfazer no painel.

**Contato sem lead:** pode ter agente. As ferramentas de Pipeline (`mover_etapa` e as etapas de "ao terminar") não entram nessa conversa. A qualificação fica no contato até ele virar lead.

**Lead com vários contatos:** as respostas da qualificação são do lead (`agent_answers` por lead, com o contato de origem). Quando um contato passa para humano ou vai para Perdido, o agente sai de todos os contatos do lead.

Regras que o código garante, independentemente do modelo: no máximo uma chamada de `responder` por execução; `sendMessage` aplica Não contatar, parar e atendimento; depois de `passar_para_humano`, nada mais roda.

### Aprovação (modo Aprovar cada mensagem)

- O rascunho (texto e, se houver, o pedido para parar) aparece no composer da conversa como "Sugestão do agente", com Enviar, Editar e Descartar. A lista de conversas marca "Agente aguardando aprovação", e a Overview conta quantas há.
- Enviar e Editar retomam a execução com a resposta de aprovação do SDK. O texto editado é o que sai. Descartar encerra a execução sem enviar.
- Quem aprova é o supervisor (ou o dono). O envio sai com o agente como remetente e a aprovação fica registrada com o autor.

### Histórico e custo

- `agent_runs`: agente, contato, gatilho (mensagens), passos (ferramentas chamadas e resultados), texto gerado, tokens, custo estimado, duração e erro.
- Na conversa, as mensagens do agente aparecem com o avatar dele, e um clique abre a execução que as gerou. As ações dele (mover, passar, qualificar) viram `log` e `events` com `agent_id`.
- A ficha do lead mostra as respostas da qualificação.

### Chave e modelo

O agente usa a chave do Claude do `.env` (conta do Gabriel), como a análise de leads, e o provedor `@ai-sdk/anthropic`. O modelo é configurável no `.env` (`AGENT_MODEL`). A chave por workspace fica para depois, como a do Apify.

## Banco (migração nova)

A próxima livre depois da 0041 (a 0042 está reservada para a 0039 pendente). Só acrescenta:

- `agents` (workspace, configuração em colunas e jsonb para as listas, ativo, criado por)
- `contacts.agent_id`, `messages.sent_by_agent_id`, `responsible_events.from_agent_id/to_agent_id`
- `agent_runs`, `agent_drafts`, `agent_answers` (por lead, ou por contato quando ele não tem lead)
- `agent_services` (agente ↔ `service_catalog`), `workspaces.timezone`
- RLS por membro, como as outras tabelas do workspace; `agents` só o dono grava.

## Onde fica no código

- Domínio: `packages/domain/src/agents.ts` (tipos, validação da configuração, horário, montagem das instruções).
- Banco: `packages/db/src/agents.ts`.
- Motor: `packages/integrations/src/agent/` (`build-agent.ts`, `tools.ts`) com o AI SDK.
- Job: `apps/worker/src/jobs/agent-turn.ts`; o gatilho em `ingestMessage`.
- Tela: Configurações › Agentes; seletor de responsável no painel da conversa e no card da Pipeline; sugestão do agente no composer.

## Decisões do builder (o Gabriel pode mudar)

- Mídia sem texto (áudio, imagem) → passa para humano com o motivo "mandou áudio/imagem".
- Intervalo padrão de 30 a 90 s antes de responder.
- Limite padrão de 15 mensagens do agente por conversa; ao chegar nele, passa para humano.
- Teto de 8 passos por execução.
- Fuso do workspace: coluna nova `workspaces.timezone`, padrão `America/Sao_Paulo`, usada no horário de atuação.
- Os detalhes da tela seguem os padrões do painel (`Select`, `data-tip`, `SubPageHeader`).
