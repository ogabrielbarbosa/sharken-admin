import { activeRunsOfLeads, ensureMissingEntries, listBatches, listContactsOfLeads, listEntries, listSteps, listStrategies, OTHER_LEAD_CONTACT, STALE, type Db } from '@lps/db';
import { nextStep, stepDueAt, stepLabel, type Contact } from '@lps/domain';
import { Topbar } from '@/components/layout/topbar';
import { CommercialBoard } from '@/components/pipeline/commercial-board';
import { LeadChatsModal } from '@/components/pipeline/lead-chats-modal';
import { LinkModal } from '@/components/pipeline/link-modal';
import { LeadDossier } from '@/components/leads/lead-dossier';
import { Drawer, Select } from '@/components/ui';
import { authedDb, getSession } from '@/lib/auth';
import { batchLabel } from '@/lib/batch-context';
import { materialOpened, pipelineHref, type CardStrategy, type MaterialLinkRow, type PipelineFilters } from '@/lib/commercial-board';
import { listMembers } from '@/lib/members';

type Params = { origem?: string; responsavel?: string; estrategia?: string; lead?: string; material?: string; conversas?: string; acao?: string; responder?: string; aviso?: string };

/** Avisos que voltam pela URL depois que o modal fecha. Só textos conhecidos aparecem. */
const NOTICES = [OTHER_LEAD_CONTACT, STALE];
const CHUNK = 150;

/** Em blocos, para a lista de ids não estourar a URL da consulta. */
async function chunked<T>(ids: string[], fn: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await fn(ids.slice(i, i + CHUNK))));
  return out;
}

async function contactsOf(db: Db, leadIds: string[]): Promise<Record<string, Contact[]>> {
  const parts = await chunked(leadIds, async (part) => Object.entries(await listContactsOfLeads(db, part)));
  return Object.fromEntries(parts);
}

/** Links de material já enviados dos leads em Material enviado. */
async function sentLinks(db: Db, leadIds: string[]): Promise<MaterialLinkRow[]> {
  return chunked(leadIds, async (part) => {
    const { data, error } = await db.from('material_links').select('lead_id, kind, sent_at, first_clicked_at').in('lead_id', part).not('sent_at', 'is', null);
    if (error) throw new Error(error.message);
    return data as MaterialLinkRow[];
  });
}

/** Pipeline Comercial: do primeiro contato até Ganho ou Perdido, filtrada por origem e responsável. */
export default async function PipelinePage({ searchParams }: { searchParams: Promise<Params> }) {
  const query = await searchParams;
  const filters: PipelineFilters = { origem: query.origem || undefined, responsavel: query.responsavel || undefined, estrategia: query.estrategia || undefined };
  const db = await authedDb();
  const { workspace } = await getSession();
  // Quem ficou em revisar sem entrada aparece no quadro (em Novo lead); uma falha aqui não impede de abrir a tela.
  await ensureMissingEntries(db).catch((err) => console.error('ensureMissingEntries', err));
  const [allEntries, batches, members, strategyList] = await Promise.all([
    listEntries(db, { origin: filters.origem, responsible: filters.responsavel }),
    listBatches(db),
    listMembers(workspace.id),
    listStrategies(db),
  ]);
  const runs = await activeRunsOfLeads(db, allEntries.map((e) => e.lead_id));
  // Filtro por estratégia: a que o lead segue agora, ou "nenhuma".
  const entries = filters.estrategia
    ? allEntries.filter((e) => (filters.estrategia === 'nenhuma' ? !runs.has(e.lead_id) : runs.get(e.lead_id)?.run.strategy_id === filters.estrategia))
    : allEntries;
  const steps = await listSteps(db, [...new Set([...runs.values()].map((r) => r.run.strategy_id))]);
  const strategyName = new Map(strategyList.map((s) => [s.id, s.name]));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const cardStrategies: Record<string, CardStrategy> = {};
  for (const [leadId, { run, markedStepIds }] of runs) {
    const next = nextStep(steps.filter((s) => s.strategy_id === run.strategy_id), markedStepIds, run.current_step_id);
    const due = next ? stepDueAt(run.started_at, next) : null;
    const diff = due ? Math.round((due.getTime() - today.getTime()) / 86_400_000) : null;
    cardStrategies[leadId] = {
      name: strategyName.get(run.strategy_id) ?? 'Estratégia',
      next: next ? stepLabel(next) : null,
      due: diff === null ? null : diff === 0 ? 'hoje' : diff > 0 ? (diff === 1 ? 'amanhã' : `em ${diff} dias`) : `atrasado ${-diff}d`,
      late: diff !== null && diff < 0,
    };
  }

  const labels = new Map(batches.map((b) => [b.id, batchLabel(b)]));
  const origins = Object.fromEntries(entries.map((e) => [e.lead_id, (e.lead.batch_id && labels.get(e.lead.batch_id)) || 'Manual']));
  const [contacts, links] = await Promise.all([
    contactsOf(db, entries.map((e) => e.lead_id)),
    sentLinks(db, entries.filter((e) => e.stage === 'material_enviado').map((e) => e.lead_id)),
  ]);
  const cardContacts = Object.fromEntries(Object.entries(contacts).map(([id, list]) => [id, list.map((c) => ({ id: c.id, status: c.status, chat_state: c.chat_state }))]));
  const now = new Date().toISOString();

  // Lead aberto em `?lead=`: o drawer com a ficha; `&material=` abre o campo do link (Qualificado) e `&conversas=1` a lista de conversas.
  const open = query.lead ? entries.find((e) => e.lead_id === query.lead) : undefined;
  const closeHref = pipelineHref(filters);
  const kind = query.material === 'pagina' || query.material === 'video' ? query.material : null;
  let modal: React.ReactNode = null;
  if (open && kind) modal = <LinkModal key={`${open.lead_id}-${kind}`} kind={kind} lead={open.lead} closeHref={closeHref} />;
  else if (open) {
    const here = pipelineHref(filters, { lead: open.lead_id });
    const leadContacts = contacts[open.lead_id] ?? [];
    modal = query.conversas
      ? <LeadChatsModal key={open.lead_id} lead={open.lead} contacts={leadContacts} closeHref={here} now={now} openConversation />
      : (
        <Drawer key={open.lead_id} closeHref={closeHref} wide="xl">
          <LeadDossier
            id={open.lead_id}
            here={here}
            variant="drawer"
            acao={query.acao}
            responder={query.responder}
            // Um número só: o botão vai direto ao CRM. Vários (ou nenhum, para adicionar): a lista de conversas.
            conversationsHref={leadContacts.length === 1 ? undefined : pipelineHref(filters, { lead: open.lead_id, conversas: true })}
          />
        </Drawer>
      );
  }
  // Lead de um link compartilhado que não está (mais) no quadro filtrado. Os outros casos chegam por `aviso`.
  const notice = query.aviso && NOTICES.includes(query.aviso) ? query.aviso : query.lead && !open ? STALE : null;

  return (
    <>
      <Topbar
        crumbs={[{ label: 'Pipeline' }]}
        actions={
          <form className="flex items-center gap-2">
            <Select
              autoSubmit
              name="origem"
              aria-label="Origem"
              defaultValue={filters.origem ?? ''}
              className="w-36 sm:w-48"
              options={[{ value: '', label: 'Todas as origens' }, { value: 'manual', label: 'Manual' }, ...batches.map((b) => ({ value: b.id, label: batchLabel(b) }))]}
            />
            <Select
              autoSubmit
              name="responsavel"
              aria-label="Responsável"
              defaultValue={filters.responsavel ?? ''}
              className="w-36 sm:w-44"
              options={[{ value: '', label: 'Todos os responsáveis' }, ...members.map((m) => ({ value: m.id, label: m.name }))]}
            />
            <Select
              autoSubmit
              name="estrategia"
              aria-label="Estratégia"
              defaultValue={filters.estrategia ?? ''}
              className="w-36 sm:w-48"
              options={[{ value: '', label: 'Todas as estratégias' }, { value: 'nenhuma', label: 'Sem estratégia' }, ...strategyList.map((s) => ({ value: s.id, label: s.name }))]}
            />
          </form>
        }
      />
      {/* No desktop o quadro ocupa o resto da tela e cada coluna rola por dentro. */}
      <main className="p-4 md:flex md:h-[calc(100dvh-4.5rem)] md:flex-col lg:p-6">
        {notice && <p role="status" className="mb-4 rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">{notice}</p>}
        <CommercialBoard entries={entries} origins={origins} contacts={cardContacts} opened={materialOpened(links)} strategies={cardStrategies} filters={filters} openId={open?.lead_id} members={members} now={now} />
        {modal}
        <div className="h-20 md:hidden" />
      </main>
    </>
  );
}
