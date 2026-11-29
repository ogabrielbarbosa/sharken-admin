import { countBoxes, listBatches, listCharges, listDueActions, listEventsSince, listOverviewLeads, listRecentReplies, rowsFromEvents } from '@lps/db';
import { batchName, buildPendencies, commercialFunnel, formatBRL, pendencyHref, summarizeCharges, summarizeResults, type Summary } from '@lps/domain';
import { AlarmClock, AlertTriangle, ArrowRight, BadgeDollarSign, Eye, Hourglass, Mail, MessageSquareReply, Send, Trophy, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { Topbar } from '@/components/layout/topbar';
import { DailyBars, Donut, Funnel } from '@/components/overview/charts';
import { Card, EmptyState, Table, Select } from '@/components/ui';
import { authedDb } from '@/lib/auth';
import { startOfTodayBrazil } from '@/lib/dates';

const DAY = 86_400_000;
const PERIODS = [7, 30, 90];
const pct = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);
const FLOW_NAMES: Record<string, string> = { sem_site: 'Sem site', melhorar_site: 'Melhorar site' };

function Kpi({ label, value, note, icon: Icon, up }: { label: string; value: string | number; note: string; icon: LucideIcon; up?: boolean }) {
  return (
    <Card interactive className="overflow-hidden p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{label}</p>
        <span className="grid size-7 place-items-center rounded-md border border-brand-border bg-brand-muted text-brand-soft"><Icon className="size-3.5" /></span>
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className={`mt-1 text-xs ${up === undefined ? 'text-muted-foreground' : up ? 'text-success-foreground' : 'text-muted-foreground'}`}>{note}</p>
    </Card>
  );
}

const delta = (now: number, before: number, unit = '') => `${now - before >= 0 ? '+' : ''}${now - before}${unit} vs período anterior`;
const Rate = ({ part, total }: { part: number; total: number }) => <>{part} <span className="text-xs text-muted-foreground">{pct(part, total)}%</span></>;

function ResultsTable({ rows, first, names }: { rows: Summary[]; first: string; names?: Record<string, string> }) {
  return (
    <Table head={[first, 'Contatos', 'Aberturas', 'Respostas', 'Vendas']}>
      {rows.map((r) => (
        <tr key={r.key}>
          <td className="px-4 py-2.5">{names?.[r.key] ?? r.key}</td>
          <td className="px-4 py-2.5">{r.contacts}</td>
          <td className="px-4 py-2.5"><Rate part={r.opens} total={r.contacts} /></td>
          <td className="px-4 py-2.5"><Rate part={r.replies} total={r.contacts} /></td>
          <td className="px-4 py-2.5"><Rate part={r.sales} total={r.contacts} /></td>
        </tr>
      ))}
    </Table>
  );
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ batch?: string; dias?: string }> }) {
  const { batch, dias } = await searchParams;
  const period = PERIODS.includes(Number(dias)) ? Number(dias) : 30;
  const db = await authedDb();
  const now = new Date();
  const since = new Date(startOfTodayBrazil(now).getTime() - (period - 1) * DAY);
  const previousSince = new Date(since.getTime() - period * DAY);

  const endOfToday = new Date(startOfTodayBrazil(now).getTime() + DAY);
  const [batches, allLeads, allEvents, charges, boxes, due, replies] = await Promise.all([
    listBatches(db), listOverviewLeads(db), listEventsSince(db, previousSince), listCharges(db), countBoxes(db),
    listDueActions(db, endOfToday), listRecentReplies(db, new Date(now.getTime() - 7 * DAY)),
  ]);
  const leads = batch ? allLeads.filter((l) => l.batch_id === batch) : allLeads;
  const leadIds = new Set(leads.map((l) => l.id));
  const events = allEvents.filter((e) => leadIds.has(e.lead_id));
  const current = events.filter((e) => new Date(e.created_at) >= since);
  const previous = events.filter((e) => new Date(e.created_at) < since);
  const results = summarizeResults(rowsFromEvents(leads, current));
  const before = summarizeResults(rowsFromEvents(leads, previous)).totals;
  const t = results.totals;
  const finance = summarizeCharges(charges);
  const monthlyInvoiced = summarizeCharges(charges.filter((c) => new Date(c.created_at) >= since)).invoiced;
  const pendencies = buildPendencies({ leads: leads.map((l) => ({ batch_id: l.batch_id, commercial: l.commercial })), crm: boxes, overdueCharges: charges.filter((c) => c.status === 'vencido').length });

  const dayKey = (d: Date) => new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
  const days = Array.from({ length: period }, (_, i) => new Date(since.getTime() + i * DAY));
  const daily = days.map((d) => {
    const key = dayKey(d);
    const count = (kind: string) => current.filter((e) => e.type === 'mensagem_enviada' && e.data?.kind === kind && dayKey(new Date(e.created_at)) === key).length;
    return { label: `${key.slice(8)}/${key.slice(5, 7)}`, values: [count('primeiro'), count('follow_up')] };
  });
  const flows = ['sem_site', 'melhorar_site'].map((f) => ({ label: FLOW_NAMES[f], value: results.byFlow.find((s) => s.key === f)?.contacts ?? 0 }));

  return (
    <>
      <Topbar
        crumbs={[{ label: 'Overview' }]}
        actions={
          <form className="flex gap-2">
            <Select autoSubmit name="batch" defaultValue={batch ?? ''} aria-label="Batch" className="w-32 sm:w-48" options={[{ value: '', label: 'Todos os batches' }, ...batches.map((b) => ({ value: b.id, label: batchName(b) }))]} />
            <Select autoSubmit name="dias" defaultValue={String(period)} aria-label="Período" className="w-32 sm:w-44" options={PERIODS.map((p) => ({ value: String(p), label: `Últimos ${p} dias` }))} />
          </form>
        }
      />
      <main className="space-y-4 p-4 lg:p-6">
        <div className="stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          <Kpi icon={Send} label="Contatos" value={t.contacts} note={delta(t.contacts, before.contacts)} up={t.contacts > before.contacts} />
          <Kpi icon={Eye} label="Taxa de abertura" value={`${pct(t.opens, t.contacts)}%`} note={delta(pct(t.opens, t.contacts), pct(before.opens, before.contacts), ' pp')} up={pct(t.opens, t.contacts) > pct(before.opens, before.contacts)} />
          <Kpi icon={MessageSquareReply} label="Taxa de resposta" value={`${pct(t.replies, t.contacts)}%`} note={delta(pct(t.replies, t.contacts), pct(before.replies, before.contacts), ' pp')} up={pct(t.replies, t.contacts) > pct(before.replies, before.contacts)} />
          <Kpi icon={Trophy} label="Vendas" value={t.sales} note={delta(t.sales, before.sales)} up={t.sales > before.sales} />
          <Kpi icon={BadgeDollarSign} label="Faturado" value={formatBRL(monthlyInvoiced)} note={`Emitido nos últimos ${period} dias`} />
          <Kpi icon={Hourglass} label="Em aberto" value={formatBRL(finance.open)} note={`${formatBRL(finance.overdue)} em atraso`} />
        </div>

        <Card className="p-5">
          <h2 className="font-medium">Pendências</h2>
          {pendencies.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nada pendente.</p> : (
            <ul className="stagger mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
              {pendencies.map((p) => (
                <li key={p.kind}>
                  <Link href={pendencyHref(p)} className="group/p glow-card press block rounded-lg border border-border bg-white/[0.02] p-3">
                    <span className="text-sm">{p.label}</span>
                    <span className="mt-1 block text-2xl font-semibold text-foreground tabular-nums">{p.count}</span>
                    <span className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      {p.kind === 'cobranca' ? 'em Clientes' : !p.step ? 'no CRM' : !p.batchIds.length ? 'sem batch' : p.batchIds.length === 1 ? 'em 1 batch' : `em ${p.batchIds.length} batches`}<ArrowRight className="size-3.5 transition-[translate,color] duration-200 group-hover/p:translate-x-0.5 group-hover/p:text-brand-soft" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="grid gap-4 xl:grid-cols-2">
          <Card className="p-5">
            <h2 className="flex items-center gap-2 font-medium"><AlarmClock className="size-4 text-muted-foreground" />Retornos de hoje</h2>
            <p className="mb-3 text-sm text-muted-foreground">Leads com retorno marcado para hoje ou atrasado, de ligações, emails ou da ficha.</p>
            {due.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum retorno para hoje.</p> : (
              <ul className="divide-y divide-border">
                {due.map((l) => {
                  const late = new Date(l.next_action_at!).getTime() < now.getTime();
                  return (
                    <li key={l.id}>
                      <Link href={`/painel/leads/${l.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-brand-soft">
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{l.name}</span>
                          {l.next_action_note && <span className="block truncate text-xs text-muted-foreground">{l.next_action_note}</span>}
                        </span>
                        <span className={`shrink-0 text-xs tabular-nums ${late ? 'text-warning' : 'text-muted-foreground'}`}>{new Date(l.next_action_at!).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card className="p-5">
            <h2 className="flex items-center gap-2 font-medium"><Mail className="size-4 text-muted-foreground" />Respostas por email</h2>
            <p className="mb-3 text-sm text-muted-foreground">Emails recebidos de leads nos últimos 7 dias.</p>
            {replies.length === 0 ? <p className="text-sm text-muted-foreground">Nenhuma resposta por email.</p> : (
              <ul className="divide-y divide-border">
                {replies.map((r) => (
                  <li key={r.id}>
                    <Link href={`/painel/leads/${r.lead_id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-brand-soft">
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 truncate font-medium">{r.stop_hint && <AlertTriangle className="size-3.5 shrink-0 text-warning" />}{r.leads?.name ?? 'Lead'}</span>
                        <span className="block truncate text-xs text-muted-foreground">{r.subject || r.summary}</span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{new Date(r.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
          <Card className="p-5">
            <h2 className="font-medium">Envios por dia</h2>
            <p className="mb-4 text-sm text-muted-foreground">Primeiros contatos e follow-ups enviados por você no WhatsApp.</p>
            <DailyBars days={daily} series={['Primeiro contato', 'Follow-up']} />
          </Card>
          <Card className="p-5">
            <h2 className="mb-4 font-medium">Contatos por fluxo</h2>
            <Donut parts={flows} total={flows.reduce((a, b) => a + b.value, 0)} unit="contatos" />
          </Card>
        </div>

        <Card className="p-5">
          <h2 className="font-medium">Pipeline Comercial</h2>
          <p className="mb-4 text-sm text-muted-foreground">Leads em cada etapa da Pipeline Comercial agora. A porcentagem é a parte do total que está na pipeline.</p>
          <Funnel steps={commercialFunnel(leads.map((l) => l.commercial))} />
        </Card>

        {t.contacts === 0 ? (
          <EmptyState title="Sem contatos no período" description="Os resultados por fluxo e por tipo de negócio aparecem depois dos primeiros envios." />
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            <Card><h2 className="px-4 py-3 font-medium">Por tipo de negócio</h2><ResultsTable rows={results.byBusinessType} first="Tipo de negócio" /></Card>
            <Card><h2 className="px-4 py-3 font-medium">Por fluxo</h2><ResultsTable rows={results.byFlow} first="Fluxo" names={FLOW_NAMES} /></Card>
          </div>
        )}
      </main>
    </>
  );
}
