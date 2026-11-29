# Pipeline Comercial Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trocar o quadro do batch por uma Pipeline Comercial única (Novo lead → … → Ganho/Perdido), em que o material é feito só depois que o lead aceita, com rastreio de abertura do material e batches mostrando os leads em tabela.

**Architecture:** Nova tabela `pipeline_entries` (lead × pipeline × etapa), com a Comercial definida no código (`packages/domain/src/pipelines.ts`). `leads.stage` fica só com o ciclo do lead (`analisando`, `revisar`, `descartado`, `nao_contatar`). As automações (envio, resposta, fechamento, bloqueio) avançam a entrada; o painel mostra a tela `/painel/pipeline`, e o batch vira uma tabela.

**Tech Stack:** TypeScript, Next.js (App Router, server actions), Supabase/Postgres, PGlite + vitest nos testes, pnpm/turbo.

**Spec:** `docs/superpowers/specs/2026-11-29-pipeline-comercial-design.md`

## Global Constraints

- Trabalhar só na worktree `.claude/worktrees/pipeline-comercial`. **Não rodar `pnpm db:migrate`, `pnpm env:sync`, nem `git push`**: o banco é a produção. Migrações só como arquivo, testadas no PGlite (`packages/db/tests/migrated-db.ts`).
- Migrações compatíveis com o código publicado: `0038` só acrescenta (tabelas novas + preenchimento, sem mexer em `leads.stage`); `0039` (limpeza de `leads.stage`) fica em `supabase/pending/` e só é aplicada depois do código novo publicado.
- Nenhum envio automático ou em massa. Automação só move card; mensagem sai de um clique.
- Política de alcance inalterada: `outreachKind`/`sendBlockReason` em `packages/domain/src/contacts.ts`.
- Textos de interface em português, no estilo do projeto. Dropdown com `Select` de `components/ui`; tooltip com `data-tip`; subpáginas com `SubPageHeader`.
- Toda consulta do servidor/worker passa por `scopeDb`; tabela nova entra em `WORKSPACE_TABLES` (`packages/db/src/scope.ts`) e ganha RLS por membro + bloqueio de escrita OAuth (molde do fim de `0037_email_ligacoes.sql`).
- Chaves das etapas da Comercial (exatas): `novo_lead`, `tentando_contato`, `em_conversa`, `qualificado`, `material_enviado`, `negociacao`, `ganho`, `perdido`. Rótulos: Novo lead, Tentando contato, Em conversa, Qualificado, Material enviado, Negociação, Ganho, Perdido.
- Motivo do descarte feito na pipeline: `'Descartado'`.
- Textos novos de mensagem são rascunho: marcar com comentário `// RASCUNHO: texto final é do Gabriel`.

## Review Focus

- Lead com dois números: um `perdido`, o outro responde → entrada vai para Em conversa (Task 4).
- Quem pediu para parar (`nao_contatar`) e escreve de novo → entrada continua Perdido (Task 4).
- Resposta de um lead em Material enviado/Negociação não volta o card para Em conversa (as automações só avançam) (Task 1 e 4).
- Clique no link do material pela pré-visualização do WhatsApp ou no primeiro minuto não conta como aberto (`countsAsClick`) (Task 5).
- Juntar dois leads duplicados que têm entradas → fica uma, a mais avançada (Task 10).

---

### Task 1: Domínio da Pipeline Comercial

**Files:**
- Create: `packages/domain/src/pipelines.ts`
- Modify: `packages/domain/src/index.ts` (exportar)
- Test: `packages/domain/tests/pipelines.test.ts`

**Interfaces:**
- Produces:
  - `type PipelineKey = 'comercial'`
  - `type CommercialStage = 'novo_lead' | 'tentando_contato' | 'em_conversa' | 'qualificado' | 'material_enviado' | 'negociacao' | 'ganho' | 'perdido'`
  - `const COMMERCIAL_STAGES: { key: CommercialStage; label: string }[]` (na ordem acima)
  - `type PipelineEntry = { id: string; workspace_id: string; pipeline: PipelineKey; lead_id: string; stage: CommercialStage; stage_changed_at: string; responsible_id: string | null; lost_reason: string | null; created_at: string; updated_at: string }`
  - `type AutoTrigger = 'primeiro_envio' | 'resposta' | 'material_enviado' | 'fechou' | 'parou'`
  - `stageAfter(current: CommercialStage, trigger: AutoTrigger): CommercialStage | null` — nova etapa, ou `null` se não muda
  - `canMoveManually(from: CommercialStage, to: CommercialStage): boolean` — qualquer etapa diferente
  - `DISCARD_REASON = 'Descartado'`
  - `legacyStage(leadStage: LeadStage, contactStatuses: ContactStatus[]): CommercialStage | null` — mesma regra da migração (para o teste da migração conferir)

- [ ] **Step 1: Write the failing test** `pipelines.test.ts`:

```ts
it('primeiro envio só avança de novo_lead', () => {
  expect(stageAfter('novo_lead', 'primeiro_envio')).toBe('tentando_contato');
  expect(stageAfter('em_conversa', 'primeiro_envio')).toBeNull();
});
it('resposta leva novo_lead, tentando_contato e perdido para em_conversa, e não volta etapas à frente', () => {
  expect(stageAfter('novo_lead', 'resposta')).toBe('em_conversa');
  expect(stageAfter('tentando_contato', 'resposta')).toBe('em_conversa');
  expect(stageAfter('perdido', 'resposta')).toBe('em_conversa');
  for (const s of ['em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho'] as const) expect(stageAfter(s, 'resposta')).toBeNull();
});
it('material enviado avança de qualquer etapa antes dele, menos ganho/perdido', () => {
  expect(stageAfter('em_conversa', 'material_enviado')).toBe('material_enviado');
  expect(stageAfter('qualificado', 'material_enviado')).toBe('material_enviado');
  expect(stageAfter('negociacao', 'material_enviado')).toBeNull();
  expect(stageAfter('ganho', 'material_enviado')).toBeNull();
});
it('fechou vai para ganho de qualquer etapa; parou vai para perdido de qualquer etapa menos ganho', () => {
  expect(stageAfter('negociacao', 'fechou')).toBe('ganho');
  expect(stageAfter('ganho', 'fechou')).toBeNull();
  expect(stageAfter('em_conversa', 'parou')).toBe('perdido');
  expect(stageAfter('ganho', 'parou')).toBeNull();
});
it('legacyStage segue a tabela da spec', () => {
  expect(legacyStage('revisar', [])).toBe('novo_lead');
  expect(legacyStage('pagina', [])).toBe('novo_lead');
  expect(legacyStage('crm', ['em_conversa'])).toBe('novo_lead');
  expect(legacyStage('crm', ['perdido', 'fechado'])).toBe('ganho');
  expect(legacyStage('vendido', [])).toBe('ganho');
  expect(legacyStage('sem_interesse', [])).toBe('perdido');
  expect(legacyStage('descartado', [])).toBeNull();
  expect(legacyStage('nao_contatar', [])).toBeNull();
  expect(legacyStage('analisando', [])).toBeNull();
});
```

- [ ] **Step 2: Run** `pnpm --filter @lps/domain test pipelines` — Expected: FAIL (módulo não existe).
- [ ] **Step 3: Implement** `packages/domain/src/pipelines.ts` com as interfaces acima e exportar em `index.ts`. `parou` de `perdido` devolve `null`.
- [ ] **Step 4: Run** `pnpm --filter @lps/domain test pipelines` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(domain): etapas e automações da Pipeline Comercial"`

---

### Task 2: Migração 0038 (tabelas e preenchimento)

**Files:**
- Create: `supabase/migrations/0038_pipeline_comercial.sql`
- Modify: `packages/db/src/scope.ts` (`'pipeline_entries', 'material_links'` em `WORKSPACE_TABLES`)
- Test: `packages/db/tests/migrations.test.ts`

**Interfaces:**
- Produces (SQL):
  - `pipeline_entries (id uuid pk, created_at, updated_at, workspace_id uuid not null → workspaces on delete cascade, pipeline text not null default 'comercial' check (pipeline in ('comercial')), lead_id uuid not null → leads on delete cascade, stage text not null check (stage in (<8 chaves>)), stage_changed_at timestamptz not null default now(), responsible_id uuid, lost_reason text, unique (pipeline, lead_id))`; índice `(workspace_id, pipeline, stage)`; gatilho que atualiza `stage_changed_at` quando `stage` muda e `updated_at` sempre.
  - `material_links (id uuid pk, created_at, workspace_id, lead_id → leads cascade, kind text check (kind in ('pagina','video')), url text not null, message_id uuid → messages on delete set null, email_id uuid → emails on delete set null, sent_at timestamptz, clicks int default 0, first_clicked_at, last_clicked_at)`; índice `(lead_id)`.
  - `material_link_click(p_link uuid, p_count boolean) returns text` security definer, no molde de `email_link_click` (0037): devolve a url; com `p_count`, soma clique, grava `first/last_clicked_at` e insere `events (workspace_id, lead_id, type 'material_aberto', data {kind, link_id})` só no primeiro clique.
  - RLS e grants pelo bloco `do $$ … foreach t in array array['pipeline_entries','material_links'] …` copiado de 0037.
  - Preenchimento: uma entrada `comercial` por lead, pela regra de `legacyStage` (Task 1), com `responsible_id = leads.responsible_id`, `lost_reason` nulo, `stage_changed_at = now()`. Em SQL: `crm` com algum contato `fechado` → `ganho`; demais `revisar/completar/pagina/video/crm` → `novo_lead`; `vendido` → `ganho`; `sem_interesse` → `perdido`; resto sem entrada.

- [ ] **Step 1: Write the failing test** em `migrations.test.ts` (usar `migratedDb()` só até a 0037 para semear e depois aplicar a 0038, como os testes de migração existentes fazem; se o arquivo só aplica tudo, semear por SQL antes de rodar o trecho de preenchimento isolado). Casos: lead `pagina` → entrada `novo_lead`; lead `crm` com contatos `perdido` e `fechado` → `ganho`; `vendido` → `ganho`; `sem_interesse` → `perdido`; `descartado` → nenhuma; segundo `insert` de entrada `comercial` para o mesmo lead → erro de unique; `material_link_click(id, true)` duas vezes → `clicks = 2` e um único evento `material_aberto`.
- [ ] **Step 2: Run** `pnpm --filter @lps/db test migrations` — Expected: FAIL.
- [ ] **Step 3: Implement** o arquivo SQL e a mudança em `scope.ts`.
- [ ] **Step 4: Run** `pnpm --filter @lps/db test` — Expected: PASS (todos).
- [ ] **Step 5: Commit** `git commit -m "feat(db): pipeline_entries e material_links (0038)"`

---

### Task 3: Camada de dados das entradas

**Files:**
- Create: `packages/db/src/pipeline-entries.ts`
- Modify: `packages/db/src/index.ts`, `packages/db/src/leads.ts` (`moveLead`)
- Test: `packages/db/tests/pipeline-entries.test.ts`

**Interfaces:**
- Consumes: Task 1 (`stageAfter`, `CommercialStage`, `PipelineEntry`, `DISCARD_REASON`), Task 2 (tabelas).
- Produces:
  - `getEntry(db: Db, leadId: string, pipeline?: PipelineKey): Promise<PipelineEntry | null>`
  - `ensureEntry(db: Db, lead: Pick<Lead,'id'|'responsible_id'>, opts?: { by?: string | null }): Promise<PipelineEntry>` — cria em `novo_lead` se não existe (upsert ignorando duplicado), loga `events.type = 'pipeline_etapa'` `{ pipeline:'comercial', from:null, to:'novo_lead', by, automatico:true }`
  - `moveEntry(db: Db, leadId: string, to: CommercialStage, opts: { by: string | null; automatico: boolean; lostReason?: string | null }): Promise<PipelineEntry>` — grava, loga `pipeline_etapa` `{ from, to, by, automatico }`; ao chegar em `qualificado` enfileira `instagram_media` (mesmo `enqueueJob`/dedupeKey de `moveLead` hoje); em `ganho` grava `status='fechado'` e em `perdido` `status='perdido'` nos contatos do lead que não estão em `nao_contatar`/`fechado`(para perdido)/`perdido`; sai de `perdido` limpa `lost_reason`.
  - `advanceEntry(db: Db, leadId: string, trigger: AutoTrigger, by?: string | null): Promise<PipelineEntry | null>` — cria a entrada se faltar (só quando `leads.stage` é `revisar`), aplica `stageAfter`, chama `moveEntry` com `automatico: true`; `null` se não mudou.
  - `setEntryResponsible(db: Db, leadId: string, userId: string | null, by: string): Promise<void>` — grava e insere em `responsible_events` no formato que `setLeadResponsibleAction` usa hoje.
  - `listEntries(db: Db, f: { origin?: string /* batch id | 'manual' */; responsible?: string }): Promise<(PipelineEntry & { lead: Lead })[]>` — via `fetchAll`; `origin='manual'` = `leads.batch_id is null`.
  - `discardFromPipeline(db: Db, leadId: string, by: string): Promise<void>` — `moveEntry(...'perdido', { lostReason: DISCARD_REASON })` e `moveLead(lead,'descartado')`.
- `moveLead` (em `leads.ts`): quando `to === 'revisar'`, chama `ensureEntry`; se a entrada existe e está `perdido` com `lost_reason = DISCARD_REASON` (restaurar), move para `novo_lead`. Remove o enfileiramento de `instagram_media` em `to === 'completar'` (passa para `moveEntry`).

- [ ] **Step 1: Write the failing tests** (`pipeline-entries.test.ts`, com `migratedDb()`): `ensureEntry` duas vezes → uma linha; `moveEntry` para `qualificado` → job `instagram_media` na fila; `moveEntry` para `ganho` → contatos `em_conversa` viram `fechado`, `nao_contatar` fica; `moveEntry` para `perdido` → contatos viram `perdido`; `advanceEntry(..., 'resposta')` em `material_enviado` → `null` e etapa inalterada; `advanceEntry(..., 'primeiro_envio')` em lead `revisar` sem entrada → cria e fica `tentando_contato`; `moveLead(lead,'revisar')` cria entrada `novo_lead`; `discardFromPipeline` → entrada `perdido` com motivo `Descartado` e `leads.stage='descartado'`; restaurar (`moveLead` de `descartado` para `revisar`) → entrada de volta a `novo_lead`; `listEntries({ origin: 'manual' })` só traz lead sem batch; evento `pipeline_etapa` gravado em cada mudança.
- [ ] **Step 2: Run** `pnpm --filter @lps/db test pipeline-entries` — Expected: FAIL.
- [ ] **Step 3: Implement** as funções acima.
- [ ] **Step 4: Run** `pnpm --filter @lps/db test` — Expected: PASS. Se testes antigos de `pipeline.test.ts` esperam o job em `completar`, ajustar para o novo lugar.
- [ ] **Step 5: Commit** `git commit -m "feat(db): entradas da pipeline, avanço automático e descarte"`

---

### Task 4: Automações nos envios, respostas, fechamento e bloqueio

**Files:**
- Modify: `packages/db/src/send-message.ts` (`applySendEffects`), `packages/db/src/whatsapp-ingest.ts` (`applyInboundStatus`), `packages/db/src/contacts.ts` (`setContactStatus`), `packages/db/src/clients.ts` (`closeDeal`), `packages/integrations/src/zoho-mail.ts` (`sendLeadEmail`, `storeMessage`), `apps/worker/src/jobs/analyze-lead.ts` (nada a mudar se `moveLead('revisar')` já cria a entrada; conferir)
- Test: `packages/db/tests/send-message.test.ts`, `whatsapp-ingest.test.ts`, `close-deal.test.ts`, `packages/integrations/tests/email-send.test.ts`, `email-sync.test.ts`

**Interfaces:**
- Consumes: `advanceEntry`, `moveEntry` (Task 3).
- Regras (todas dentro de `try/catch` com `console.error`, como os efeitos de envio hoje: falha aqui nunca vira erro para quem clicou):
  - `applySendEffects`: `kind === 'primeiro'` e contato com lead → `advanceEntry(lead,'primeiro_envio', by)`.
  - `applyInboundStatus`: contato com lead e contato não `nao_contatar` → `advanceEntry(lead,'resposta')`. Remove o `moveLead(... 'crm')` de `sem_interesse`.
  - `setContactStatus`: `to === 'nao_contatar'` → `advanceEntry(lead,'parou', by)`; `to === 'perdido'` sem outro contato ativo (`hasOtherActiveContact`) → `moveEntry(lead,'perdido',{automatico:true, by})`. Remove a troca de `leads.stage` para `sem_interesse` (mantém a de `nao_contatar`).
  - `closeDeal`: após o rpc, se o contato tem lead → `advanceEntry(lead,'fechou', by)`.
  - Email: `sendLeadEmail` enviado com sucesso → `advanceEntry(lead,'primeiro_envio')`; `storeMessage` com `direction === 'entrada'` → `advanceEntry(lead,'resposta')`; `stop_hint` não move (só avisa, como hoje).

- [ ] **Step 1: Write the failing tests**: primeira mensagem WhatsApp → `tentando_contato`; resposta → `em_conversa`; resposta com entrada em `material_enviado` → continua; lead com contatos A (`perdido`) e B; B responde → `em_conversa`; contato `nao_contatar` que escreve → entrada segue `perdido`; `close_deal` → `ganho`; email enviado → `tentando_contato`; email recebido de lead → `em_conversa`.
- [ ] **Step 2: Run** `pnpm --filter @lps/db test && pnpm --filter @lps/integrations test` — Expected: FAIL nos novos.
- [ ] **Step 3: Implement** as regras acima.
- [ ] **Step 4: Run** os mesmos comandos — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat: envio, resposta, fechamento e bloqueio movem a Pipeline Comercial"`

---

### Task 5: Material rastreado e mensagens novas

**Files:**
- Create: `packages/db/src/material.ts`, `apps/web/src/app/api/m/[id]/route.ts`
- Modify: `packages/config/src/messages.ts`, `packages/domain/src/contacts.ts` (`firstContactText`, `followUpText`), `packages/domain/src/messages.ts` (se `selectFirstMessage` exige `[link]`), `packages/domain/src/email.ts` (modelos), `packages/db/src/pipeline.ts`
- Test: `packages/db/tests/material.test.ts`, `packages/domain/tests/messages.test.ts`, `packages/config` (teste existente), `apps/web` teste da rota no molde do teste de `/api/e` se existir

**Interfaces:**
- Produces:
  - `MESSAGES.sem_site | fora_do_ar | melhorar_site | follow_up` sem `[link]`: identificam quem fala, pedem para falar com o responsável/marketing, oferecem o modelo de página e o vídeo e perguntam se podem enviar; mantêm "Se preferir não receber mais mensagens, é só avisar." `MESSAGES.material` novo com `[link página]` e `[link vídeo]`. Todos com `// RASCUNHO: texto final é do Gabriel`.
  - `firstContactText(lead: Lead, signer: string): string` e `followUpText(signer: string): string` (sem link). Atualizar chamadas (`grep -rn "firstContactText\|followUpText" apps packages`).
  - `prepareMaterial(db: Db, leadId: string, baseUrl: string): Promise<{ text: string; linkIds: string[] } | { error: string }>` — erro `'Cole o link da página ou do vídeo antes de enviar o material.'` se o lead não tem `page_url` nem `loom_url`; cria uma `material_links` por link existente e monta `MESSAGES.material` com `${baseUrl}/api/m/<id>`; sem um dos links, remove a linha dele do texto.
  - `markMaterialSent(db: Db, leadId: string, linkIds: string[], ref: { messageId?: string; emailId?: string }, by: string | null): Promise<void>` — grava `message_id`/`email_id`/`sent_at` e chama `advanceEntry(lead,'material_enviado', by)`.
  - Rota `GET /api/m/[id]`: igual a `/api/e/[id]`, lendo `material_links` (`sent_at` como envio para `countsAsClick`; sem `sent_at` não conta) e chamando `material_link_click`.
  - `pipeline.ts`: substituir `qualifyLeads`, `completeInfo`, `savePageUrl`, `saveLoomUrl`, `stepBack` por `saveMaterialUrl(db: Db, leadId: string, kind: 'pagina' | 'video', raw: string): Promise<PipelineResult>` (valida com `parsePageUrl`/`parseLoomUrl`, mensagens `INVALID_LINK`/`NOT_LOOM`, grava em qualquer etapa, sem mover). Manter `restoreLead` (agora volta para `revisar`), `STALE`, `BLOCKED_LEAD`, `OPTED_OUT_LEAD`. Remover os testes dos que saíram.
  - `openLeadConversation(db: Db, leadId: string, actor: string): Promise<{ contactId: string } | { error: string }>` em `pipeline.ts` — `createContactFromLead` se o lead tem celular e nenhum contato; senão devolve o contato existente; sem celular → erro `'Este lead não tem celular. Adicione um número.'`.

- [ ] **Step 1: Write the failing tests**: `prepareMaterial` sem links → erro; com os dois → 2 linhas e o texto contém `/api/m/` duas vezes; só página → 1 linha e nenhum `[link vídeo]` no texto; `markMaterialSent` → entrada `material_enviado`; `saveMaterialUrl` com link do YouTube para vídeo → `NOT_LOOM`; `openLeadConversation` cria um contato só em duas chamadas; mensagens de primeiro contato não contêm `[link]`.
- [ ] **Step 2: Run** `pnpm test` — Expected: FAIL nos novos.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: PASS (o typecheck pode falhar no `apps/web` por chamadas a funções removidas; essas telas são refeitas nas Tasks 6–8; se for o caso, deixar os imports quebrados para essas tasks e registrar no commit).
- [ ] **Step 5: Commit** `git commit -m "feat: material com links rastreados e mensagens que oferecem o material"`

---

### Task 6: Tela Pipeline

**Files:**
- Create: `apps/web/src/app/painel/pipeline/page.tsx`, `apps/web/src/app/painel/pipeline/actions.ts`, `apps/web/src/components/pipeline/commercial-board.tsx`, `apps/web/src/components/pipeline/lost-dialog.tsx`
- Modify: `apps/web/src/components/pipeline/lead-card.tsx`, `column.tsx`, `lead-chats-modal.tsx`, `link-modal.tsx`, `apps/web/src/components/layout/sidebar.tsx`
- Delete: `apps/web/src/components/pipeline/board.tsx`, `complete-modal.tsx` (depois de mover `useStageAction`/`Notice`/`withNotice` para `commercial-board.tsx`)
- Test: `apps/web` (vitest) para a função pura de agrupamento/arrasto, se criada

**Interfaces:**
- Consumes: `listEntries`, `moveEntry`, `discardFromPipeline`, `setEntryResponsible`, `saveMaterialUrl`, `openLeadConversation`, `listContactsOfLeads`.
- Produces (server actions em `pipeline/actions.ts`, todas com `getSession` + `scopeDb` como as de `batches/[id]/actions.ts`, devolvendo `PipelineResult`):
  - `moveEntryAction(leadId: string, to: CommercialStage, lostReason?: string)`
  - `discardAction(leadIds: string[])`
  - `setEntryResponsibleAction(leadId: string, userId: string | null)`
  - `saveMaterialUrlAction(leadId: string, kind: 'pagina' | 'video', url: string)`
  - `openConversationAction(leadId: string): Promise<{ ok: true; href: string } | { ok: false; error: string }>` (href da conversa via `crmHref`)
- Página: `/painel/pipeline?origem=<batchId|manual>&responsavel=<userId>&lead=<id>`; `Topbar` com título "Pipeline" e os dois `Select autoSubmit` (Origem: "Todas as origens", "Manual", batches por `batchLabel`; Responsável: membros). Colunas = `COMMERCIAL_STAGES`; Perdido recolhido como Descartados hoje. Ordem nas colunas: Novo lead por pontuação, demais por `stage_changed_at` (mais antigo primeiro).
- Card: nome, origem (`batchLabel` ou "Manual"), `ResponsiblePicker` (da entrada), dias na etapa, `next_action_at` se houver; em Qualificado, o que falta (página/vídeo) e botão que abre `LinkModal` para colar; em Material enviado, "Página aberta · <data>" / "Vídeo aberto · <data>" ou "Não abriu" (de `material_links`). Clique: um contato → conversa; vários/nenhum → `LeadChatsModal` (com botão "Abrir conversa" que chama `openConversationAction`).
- Arrastar: qualquer coluna para qualquer outra; soltar em Perdido abre `LostDialog` (motivo opcional, `Descartar` como atalho quando vem de Novo lead → `discardAction`). Sem `window.confirm`/`prompt` novos.
- Menu lateral: item "Pipeline" (`/painel/pipeline`, ícone `KanbanSquare` do lucide) logo depois de Leads.

- [ ] **Step 1:** Implementar actions, página, quadro e card.
- [ ] **Step 2: Run** `pnpm typecheck && pnpm --filter @lps/web test` — Expected: PASS.
- [ ] **Step 3: Verify** com a skill `run` (`pnpm dev`, login, abrir `/painel/pipeline`): colunas aparecem, filtro de origem filtra, arrastar Em conversa → Qualificado muda a etapa (o banco é a produção: testar com um lead de exemplo do Gabriel ou só leitura; **não** arrastar leads reais sem combinar com ele).
- [ ] **Step 4: Commit** `git commit -m "feat(web): tela Pipeline com a Pipeline Comercial"`

---

### Task 7: Batch e Leads em tabela

**Files:**
- Create: `apps/web/src/components/leads/leads-table.tsx`
- Modify: `apps/web/src/app/painel/leads/page.tsx`, `apps/web/src/app/painel/batches/[id]/page.tsx`, `apps/web/src/app/painel/batches/[id]/actions.ts`, `packages/db/src/lead-list.ts`
- Delete: `apps/web/src/app/painel/batches/[id]/{abordar,aguardar,completar,conversa,material,revisar,vendido}/`
- Test: `packages/db/tests` para `listAllLeads` com `batchIds` + etapa da Comercial

**Interfaces:**
- `listAllLeads` ganha `commercial?: CommercialStage[]` no filtro e devolve `entry: { stage: CommercialStage } | null` por linha (embed `pipeline_entries(stage)` filtrado por `pipeline = 'comercial'`).
- `LeadsTable({ leads, batchesById, selectable })`: a tabela que hoje está em `leads/page.tsx`, com a coluna "Etapa" trocada por "Comercial" (rótulo de `COMMERCIAL_STAGES`, ou "Analisando"/"Descartado" conforme `leads.stage`), e caixas de seleção com a ação "Descartar" (chama `discardAction` da Task 6) quando `selectable`.
- Filtro "Etapa" da tela Leads passa a listar `COMMERCIAL_STAGES` (+ "Analisando", "Descartado").
- `/painel/batches/[id]`: `Topbar` e `BatchMenu` como hoje, o bloco `Arriving`, `ReviewFilters`/`ActiveFilters` aplicados aos leads `revisar`, e `LeadsTable` com os leads do batch (`listAllLeads({ batchIds: [id] })`, ou `noBatch` para `sem`), paginada. `?lead=<id>` antigo redireciona para `/painel/leads/<id>`.
- `batches/[id]/actions.ts`: remover `qualifyAction`, `completeInfoAction`, `savePageUrlAction`, `saveLoomUrlAction`, `stepBackAction`; manter as de assets/batch/lead manual.

- [ ] **Step 1: Write the failing test** de `listAllLeads({ commercial: ['em_conversa'] })` trazendo só quem está nessa etapa.
- [ ] **Step 2: Run** `pnpm --filter @lps/db test lead-list` — Expected: FAIL. **Step 3:** implementar. **Step 4:** `pnpm test && pnpm typecheck` — PASS.
- [ ] **Step 5: Verify** com `run`: `/painel/batches/<id>` mostra a tabela; `/painel/leads` mostra a coluna Comercial.
- [ ] **Step 6: Commit** `git commit -m "feat(web): batch e Leads em tabela com a etapa da Comercial"`

---

### Task 8: CRM e ficha do lead

**Files:**
- Modify: `apps/web/src/components/crm/contact-panel.tsx`, `apps/web/src/app/painel/crm/actions.ts`, `apps/web/src/components/crm/composer.tsx` (receber texto e `linkIds` do material), `apps/web/src/components/crm/links-block.tsx`, `apps/web/src/components/crm/follow-up-block.tsx`, `apps/web/src/app/painel/leads/[id]/page.tsx`, `apps/web/src/app/painel/leads/[id]/actions.ts`, `apps/web/src/components/leads/email-composer.tsx`, `apps/web/src/lib/crm.ts`
- Test: testes de `apps/web` que cobrem o painel/actions, se houver

**Interfaces:**
- Consumes: `prepareMaterial`, `markMaterialSent`, `moveEntryAction` (Task 6), `getEntry`.
- `contact-panel.tsx`: com `contact.lead_id`, o `InlineSelect` "Status comercial" mostra `COMMERCIAL_STAGES` e chama `moveEntryAction`; o botão "Perdido" chama `moveEntryAction(lead,'perdido')`. Sem lead, segue como hoje (`setStatusAction`).
- Botão "Enviar material" (painel da conversa e ficha): `prepareMaterialAction(leadId)` preenche o composer; `sendMessageAction` ganha parâmetro opcional `materialLinkIds?: string[]` e, com ele, chama `markMaterialSent` depois do envio. No email, `sendEmailAction` ganha o mesmo parâmetro e grava `email_id`.
- Ficha: o badge de etapa usa a entrada (`COMMERCIAL_STAGES`); `Select` para mover (`moveEntryAction`); bloco "Material" com os links de página/vídeo (editáveis via `saveMaterialUrlAction`) e as aberturas de `material_links`.
- `links-block`/`follow-up-block`: o primeiro contato e o follow-up usam `firstContactText(lead, signer)`/`followUpText(signer)` sem link.

- [ ] **Step 1:** Implementar. **Step 2: Run** `pnpm typecheck && pnpm test` — PASS.
- [ ] **Step 3: Verify** com `run`: numa conversa de exemplo (`pnpm crm:demo` cria números DDD 00 que não enviam), o seletor mostra as etapas e "Enviar material" preenche o texto com `/api/m/`.
- [ ] **Step 4: Commit** `git commit -m "feat(web): etapa da Comercial no CRM e na ficha, e envio do material"`

---

### Task 9: Overview, métricas, retenção e lista de batches

**Files:**
- Modify: `packages/db/src/overview.ts`, `packages/domain/src/metrics.ts`, `packages/domain/src/batch-summary.ts`, `packages/domain/src/retention.ts`, `apps/web/src/app/api/cron/retention/route.ts`, `apps/web/src/app/painel/page.tsx`, `apps/web/src/app/painel/batches/page.tsx`, `packages/db/src/leads.ts` (`listBatchStages`, `listNoBatchStages`)
- Test: `packages/domain/tests/metrics.test.ts`, `batch-summary.test.ts`, `retention` (criar se não existir)

**Interfaces:**
- `summarizeBatch(leads: { stage: LeadStage; commercial: CommercialStage | null }[])`: contagem por etapa da Comercial; texto de pendência "N para avaliar" (`novo_lead`), "N em conversa", "N com material enviado".
- Overview: o funil antigo (por `PIPELINE_COLUMNS`) vira contagem por `COMMERCIAL_STAGES`; filtro por batch continua (origem).
- Retenção: lead com entrada em `em_conversa` ou depois (exceto `perdido`) não expira; substitui `stage === 'crm' || 'vendido'`.

- [ ] **Step 1: Write the failing tests** com os casos acima. **Step 2** FAIL. **Step 3** implementar. **Step 4** `pnpm test && pnpm typecheck` PASS. **Step 5: Commit** `git commit -m "feat: Overview, métricas e retenção pela Pipeline Comercial"`

---

### Task 10: MCP, duplicados, edição, eventos

**Files:**
- Modify: `packages/db/src/mcp-read.ts`, `packages/db/src/duplicates.ts`, `packages/db/src/lead-edit.ts`, `packages/domain/src/lead-actions.ts`, `packages/db/src/pages.ts`, `packages/db/src/contacts.ts` (`searchLeads`)
- Test: `packages/db/tests/mcp-read.test.ts`, `packages/db/tests/cross-import.test.ts` ou o teste de duplicados existente, `packages/domain/tests/lead-actions.test.ts`

**Interfaces:**
- MCP: `listar_leads`/`ver_lead`/`ver_batch` devolvem `comercial: CommercialStage | null` e o filtro `column` passa a aceitar as chaves da Comercial; manter `stage` no retorno. `publicar_pagina` (`pages.ts`) só grava `page_url`, sem `moveLead`.
- Duplicados (juntar): se os dois leads têm entrada, fica a de etapa mais avançada pela ordem de `COMMERCIAL_STAGES` (`perdido` conta como a menos avançada), e a outra é apagada.
- `describeEvent`: `pipeline_etapa` → `"Pipeline: <rótulo from> → <rótulo to>"` (e "(automático)" quando `automatico`); `material_aberto` → `"Abriu a página"`/`"Abriu o vídeo"`.
- `availableActions`: inalterada (descartar/não contatar do lead).

- [ ] **Step 1: Write the failing tests**: juntar `A(em_conversa)` + `B(qualificado)` → uma entrada `qualificado`; `describeEvent({type:'pipeline_etapa', data:{from:'novo_lead',to:'tentando_contato',automatico:true}})` → `'Pipeline: Novo lead → Tentando contato (automático)'`; `publicar_pagina` não muda `leads.stage`. **Step 2** FAIL. **Step 3** implementar. **Step 4** `pnpm test && pnpm typecheck` PASS. **Step 5: Commit** `git commit -m "feat: MCP, duplicados e histórico com a Pipeline Comercial"`

---

### Task 11: Limpeza de `leads.stage` (0039, pendente) e documentação

**Files:**
- Create: `supabase/pending/0039_leads_stage_cleanup.sql` (fora de `supabase/migrations/`, para o `pnpm db:migrate` não aplicar junto com a 0038)
- Modify: `CLAUDE.md`, `docs/operacao.md`, `docs/ambientes.md` (seção de migrações: como promover um arquivo de `supabase/pending/`)
- Test: `packages/db/tests/migrations.test.ts` (aplica o arquivo pendente depois de `migratedDb()`)

**Interfaces:**
- 0039: `update leads set stage = 'revisar' where stage in ('completar','pagina','video','crm','vendido','sem_interesse')`; troca `leads_stage_check` para `('analisando','revisar','descartado','nao_contatar')`; recria `close_deal` sem o `update leads set stage = 'vendido'` (o `advanceEntry('fechou')` da Task 4 cuida da etapa). Comentário no topo: "Aplicar só depois que o código da Pipeline Comercial estiver publicado; depois mover para supabase/migrations/."
- O tipo `LeadStage` continua com os valores antigos até a 0039 estar aplicada (o código novo não grava mais esses valores, só tolera ler). Estreitar o tipo e apagar `PIPELINE_COLUMNS`/`columnOf`/`dropMove` fica para depois da 0039 (anotar em `docs/operacao.md`). Nenhuma tela nova pode depender de `PIPELINE_COLUMNS`.
- `CLAUDE.md`: atualizar "Status", "Processo", "Contatos do lead" (card de Pronto para abordar → card da Pipeline), "Ficha do lead" e "Imagens do Instagram" (dispara em Qualificado da Comercial), apontando para a spec nova; `docs/operacao.md`: passo a passo do fluxo novo.

- [ ] **Step 1: Write the failing test**: depois de aplicar `supabase/pending/0039…`, inserir lead com `stage='pagina'` falha e `close_deal` não altera `leads.stage`. **Step 2** FAIL. **Step 3** implementar. **Step 4** `pnpm test && pnpm typecheck && pnpm build` PASS. **Step 5: Commit** `git commit -m "chore: migração pendente de limpeza das etapas antigas e documentação"`

---

## Ordem de publicação (para o Gabriel, não executar)

1. `pnpm db:migrate` (aplica a 0038; a 0039 está em `supabase/pending/`).
2. `git push` na `main` e, junto, o worker: a Vercel publica o web e o Coolify reconstrói o `sharken-worker` (conferir que o build terminou; se o webhook não disparou, redeploy à mão). Web e worker precisam ir juntos: o worker antigo leva leads a revisar sem criar a entrada (a Pipeline e o Descartar criam a que faltar, e a 0039 preenche o resto).
3. Conferir a Pipeline em produção; então mover `supabase/pending/0039_leads_stage_cleanup.sql` para `supabase/migrations/` e rodar `pnpm db:migrate`.
