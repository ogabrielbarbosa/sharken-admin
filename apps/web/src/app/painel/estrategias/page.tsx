import { listSteps, listStrategies, strategyFacts, type Db } from '@lps/db';
import {
  commercialStageLabel, formatBRL, funnelFlags, nextStep, repliedAt, stepDueAt, stepLabel, strategyMetrics, REPLY_CHANNELS, STRATEGY_CHANNELS,
  type RunFacts, type Strategy, type StrategyMetrics, type StrategyStep,
} from '@lps/domain';
import { Clock, MessageSquareReply, Route, Send, Settings, Trophy, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Topbar } from '@/components/layout/topbar';
import { Badge, Card, EmptyState, LinkButton, Select, Table } from '@/components/ui';
import { authedDb } from '@/lib/auth';
import { formatDate } from '@/lib/lead-labels';

const fmtPct = (v: number | null) => (v == null ? '—' : `${Math.round(v)}%`);
const fmtNum = (v: number | null, unit: string) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${unit}`);
const DAY = 86_400_000;

function Kpi({ label, value, note, icon: Icon }: { label: string; value: ReactNode; note?: string; icon: LucideIcon }) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{label}</p>
        <span className="grid size-7 place-items-center rounded-md border border-brand-border bg-brand-muted text-brand-soft"><Icon className="size-3.5" /></span>
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </Card>
  );
}

/** Lista com barra proporcional (canal, step, objeção). */
function Bars({ title, rows, empty }: { title: string; rows: { label: string; count: number }[]; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  const total = rows.reduce((n, r) => n + r.count, 0);
  return (
    <Card className="p-5">
      <h2 className="mb-3 text-sm font-medium">{title}</h2>
      {rows.length ? (
        <ul className="space-y-2.5">
          {rows.map((r) => (
            <li key={r.label} className="text-sm">
              <div className="mb-1 flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">{r.label}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{r.count} <span className="text-xs">· {Math.round((r.count / total) * 100)}%</span></span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/5"><div className="h-full rounded-full bg-brand-bright" style={{ width: `${(r.count / max) * 100}%` }} /></div>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">{empty}</p>}
    </Card>
  );
}

function FunnelTable({ m }: { m: StrategyMetrics }) {
  return (
    <Table head={['Etapa', 'Leads', 'Taxa real', 'Meta', `Esperado em ${m.batchSize}`]}>
      {m.funnel.map((f) => {
        const below = f.rate != null && f.target != null && f.rate < f.target;
        return (
          <tr key={f.key}>
            <td className="px-4 py-2.5">{f.label}{f.of && <span className="block text-xs text-muted-foreground">{f.of}</span>}</td>
            <td className="px-4 py-2.5 tabular-nums">{f.count}</td>
            <td className={`px-4 py-2.5 tabular-nums ${f.rate == null ? '' : below ? 'text-warning' : 'text-success-foreground'}`}>{f.key === 'entrou' ? '—' : fmtPct(f.rate)}</td>
            <td className="px-4 py-2.5 tabular-nums text-muted-foreground">{f.target != null ? `${f.target}%` : '—'}</td>
            <td className="px-4 py-2.5 tabular-nums text-muted-foreground">{f.expected != null ? f.expected.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : '—'}</td>
          </tr>
        );
      })}
    </Table>
  );
}

async function leadNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db.from('leads').select('id, name').in('id', ids.slice(i, i + 150));
    if (error) throw new Error(error.message);
    for (const l of (data ?? []) as { id: string; name: string }[]) out.set(l.id, l.name);
  }
  return out;
}

/** Leads em andamento, com o próximo step e o prazo (atrasados primeiro). */
function ActiveLeads({ facts, steps, names }: { facts: RunFacts[]; steps: StrategyStep[]; names: Map<string, string> }) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const rows = facts
    .filter((f) => !f.run.ended_at && f.stage !== 'ganho' && f.stage !== 'perdido')
    .map((f) => {
      const next = nextStep(steps, f.markedStepIds, f.run.current_step_id);
      const due = next ? stepDueAt(f.run.started_at, next) : null;
      return { f, next, due, diff: due ? Math.round((due.getTime() - today.getTime()) / DAY) : null };
    })
    .sort((a, b) => (a.diff ?? 9999) - (b.diff ?? 9999));
  if (!rows.length) return <p className="p-5 text-sm text-muted-foreground">Nenhum lead em andamento.</p>;
  return (
    <Table head={['Lead', 'Etapa', 'Próximo step', 'Quando', 'Respondeu']}>
      {rows.map(({ f, next, diff }) => (
        <tr key={f.run.id}>
          <td className="px-4 py-2.5"><Link href={`/painel/pipeline?lead=${f.run.lead_id}`} className="hover:underline">{names.get(f.run.lead_id) ?? 'Lead'}</Link></td>
          <td className="px-4 py-2.5 text-muted-foreground">{commercialStageLabel(f.stage)}</td>
          <td className="px-4 py-2.5">{next ? stepLabel(next) : <span className="text-success">Concluída</span>}</td>
          <td className={`px-4 py-2.5 ${diff != null && diff < 0 ? 'text-warning' : 'text-muted-foreground'}`}>{diff == null ? '—' : diff === 0 ? 'Hoje' : diff > 0 ? `Em ${diff}d` : `Atrasado ${-diff}d`}</td>
          <td className="px-4 py-2.5 text-muted-foreground">{repliedAt(f) ? (f.run.reply_channel ? REPLY_CHANNELS[f.run.reply_channel] : 'Sim') : '—'}</td>
        </tr>
      ))}
    </Table>
  );
}

/** Estratégias: o funil de cada uma contra as metas, e o que ajuda a decidir o que manter na cadência. */
export default async function EstrategiasPage({ searchParams }: { searchParams: Promise<{ estrategia?: string }> }) {
  const query = await searchParams;
  const db = await authedDb();
  const strategies = await listStrategies(db);
  if (!strategies.length) {
    return (
      <>
        <Topbar crumbs={[{ label: 'Estratégias' }]} />
        <main className="p-4 lg:p-6">
          <EmptyState icon={<Route />} title="Nenhuma estratégia ainda" description="Crie a cadência com as fases e os steps em Configurações › Estratégias. Depois, coloque os leads nela pela ficha." actions={<LinkButton href="/painel/configuracoes?aba=estrategias">Criar estratégia</LinkButton>} />
        </main>
      </>
    );
  }
  const allSteps = await listSteps(db, strategies.map((s) => s.id));
  const all = await Promise.all(strategies.map(async (s) => {
    const facts = await strategyFacts(db, s.id);
    const steps = allSteps.filter((x) => x.strategy_id === s.id);
    return { strategy: s, steps, facts, metrics: strategyMetrics(s, steps, facts) };
  }));
  const selected = all.find((a) => a.strategy.id === query.estrategia) ?? all.find((a) => a.strategy.active) ?? all[0]!;
  const { strategy, steps, facts, metrics: m } = selected;
  const names = await leadNames(db, [...new Set(facts.map((f) => f.run.lead_id))]);
  const progress = Math.min(100, (m.total / m.batchSize) * 100);
  const row = (k: string) => m.funnel.find((f) => f.key === k)!;

  return (
    <>
      <Topbar
        crumbs={[{ label: 'Estratégias' }]}
        actions={
          <form className="flex items-center gap-2">
            <Select autoSubmit name="estrategia" aria-label="Estratégia" defaultValue={strategy.id} className="w-48 sm:w-64" options={strategies.map((s: Strategy) => ({ value: s.id, label: s.active ? s.name : `${s.name} (arquivada)` }))} />
            <LinkButton href={`/painel/configuracoes?aba=estrategias&estrategia=${strategy.id}`} variant="outline" className="h-9"><Settings />Editar</LinkButton>
          </form>
        }
      />
      <main className="space-y-4 p-4 lg:p-6">
        <Card className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="text-lg font-semibold tracking-tight">{strategy.name}</h1>
            <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{m.total}</span> de {m.batchSize} leads · {m.active} em andamento</p>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/5"><div className="h-full rounded-full bg-brand-bright" style={{ width: `${progress}%` }} /></div>
          <p className="mt-2 text-xs text-muted-foreground">{m.total >= m.batchSize ? 'Lote completo: hora de avaliar e ajustar a cadência.' : `Não mexer na cadência antes de rodar ${m.batchSize} leads.`}</p>
        </Card>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label="Responderam" icon={MessageSquareReply} value={fmtPct(row('respondeu').rate)} note={`${row('respondeu').count} de ${m.total}${row('respondeu').target != null ? ` · meta ${row('respondeu').target}%` : ''}`} />
          <Kpi label="Tempo até responder" icon={Clock} value={fmtNum(m.medianDaysToReply, 'dias')} note="Mediana, desde o D0" />
          <Kpi label="Envio do material" icon={Send} value={fmtNum(m.medianHoursToSend, 'h')} note={m.sentWithin2h.of ? `${m.sentWithin2h.count} de ${m.sentWithin2h.of} em até 2h depois do "pode mandar"` : 'Mediana depois do "pode mandar"'} />
          <Kpi label="Fechados" icon={Trophy} value={m.won} note={m.revenueCents != null ? `${formatBRL(m.revenueCents)} estimados · ${m.lost} perdidos` : `${m.lost} perdidos`} />
        </div>

        <Card className="overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-medium">Funil</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Respondeu: resposta registrada ou o card chegou em Em conversa. Pode mandar: Qualificado. Assistiu: abriu o vídeo pelo link rastreado. Call: Negociação. Fechou: Ganho.</p>
          </div>
          <FunnelTable m={m} />
        </Card>

        <div className="grid gap-4 lg:grid-cols-3">
          <Bars title="Canal que gerou a resposta" rows={m.replyChannels} empty="Ninguém respondeu ainda." />
          <Bars title="Step em que respondeu" rows={m.replySteps} empty="Ninguém respondeu ainda." />
          <Bars title="Objeção principal" rows={m.objections} empty="Nenhuma objeção registrada." />
        </div>

        <Card className="overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-medium">Steps feitos</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Quantos leads tiveram cada step marcado, e quantos responderam logo depois dele.</p>
          </div>
          <Table head={['Step', 'Canal', 'Feitos', 'Responderam depois dele']}>
            {m.steps.map((s) => (
              <tr key={s.id}>
                <td className="px-4 py-2.5">{s.label}{s.phase && <span className="block text-xs text-muted-foreground">{s.phase}</span>}</td>
                <td className="px-4 py-2.5"><Badge>{STRATEGY_CHANNELS[s.channel]}</Badge></td>
                <td className="px-4 py-2.5 tabular-nums">{s.done}</td>
                <td className="px-4 py-2.5 tabular-nums">{facts.filter((f) => f.run.reply_step_id === s.id && funnelFlags(f).respondeu).length}</td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card className="overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-medium">Em andamento</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">O próximo step de cada lead, atrasados primeiro.</p>
          </div>
          <ActiveLeads facts={facts} steps={steps} names={names} />
        </Card>

        {all.length > 1 && (
          <Card className="overflow-hidden">
            <div className="border-b border-border px-5 py-4"><h2 className="font-medium">Comparar estratégias</h2></div>
            <Table head={['Estratégia', 'Leads', 'Responderam', 'Pode mandar', 'Assistiram', 'Call', 'Fecharam', 'Início']}>
              {all.map(({ strategy: s, metrics: x, facts: fx }) => (
                <tr key={s.id} className={s.id === strategy.id ? 'bg-white/[0.03]' : ''}>
                  <td className="px-4 py-2.5"><Link href={`/painel/estrategias?estrategia=${s.id}`} className="hover:underline">{s.name}</Link></td>
                  <td className="px-4 py-2.5 tabular-nums">{x.total}</td>
                  {(['respondeu', 'pode_mandar', 'assistiu', 'call', 'fechou'] as const).map((k) => {
                    const f = x.funnel.find((r) => r.key === k)!;
                    return <td key={k} className="px-4 py-2.5 tabular-nums">{f.count} <span className="text-xs text-muted-foreground">{fmtPct(f.rate)}</span></td>;
                  })}
                  <td className="px-4 py-2.5 text-muted-foreground">{fx[0] ? formatDate(fx[0].run.started_at) : '—'}</td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </main>
    </>
  );
}
