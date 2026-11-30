'use client';

import {
  cadenceDay, groupByPhase, nextStep, REPLY_CHANNELS, stepDueAt, stepLabel, STRATEGY_CHANNELS,
  type Strategy, type StrategyMark, type StrategyRun, type StrategyStep,
} from '@lps/domain';
import { Check, ChevronDown, Circle, Loader2, Route, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  endStrategyAction, markStepAction, setObjectionAction, setReplyAction, startStrategyAction, type StrategyResult,
} from '@/app/painel/leads/[id]/strategy-actions';
import { Button, Card, ErrorNote, Select } from '@/components/ui';
import { CopyButton } from '@/components/ui/copy-button';
import { formatDate, formatDateTime } from '@/lib/lead-labels';

export type StrategyPanelProps = {
  leadId: string;
  leadName: string;
  strategies: Pick<Strategy, 'id' | 'name'>[];
  active: { run: StrategyRun; strategy: Strategy; steps: StrategyStep[]; marks: StrategyMark[] } | null;
  past: { id: string; strategy_name: string; started_at: string; ended_at: string | null }[];
  /** Nome de cada membro (autor das marcações). */
  members: Record<string, string>;
};

const DAY = 86_400_000;

/** "[Clínica]" vira o nome do lead no texto do step. */
const fill = (text: string, leadName: string) => text.replace(/\[(cl[ií]nica|empresa|neg[oó]cio)\]/gi, leadName);

function dueText(due: Date | null, now: Date): { text: string; late: boolean } | null {
  if (!due) return null;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((due.getTime() - today.getTime()) / DAY);
  if (diff === 0) return { text: 'hoje', late: false };
  if (diff > 0) return { text: diff === 1 ? 'amanhã' : `em ${diff} dias`, late: false };
  return { text: `atrasado ${-diff} ${diff === -1 ? 'dia' : 'dias'}`, late: true };
}

function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const go = (fn: () => Promise<StrategyResult>) => start(async () => {
    const r = await fn();
    setError(r.ok ? null : r.error);
    router.refresh();
  });
  return { pending, error, go };
}

/** Ficha do lead: a estratégia que ele segue, o próximo step (com o texto para copiar) e os steps marcados. */
export function StrategyPanel({ leadId, leadName, strategies, active, past, members }: StrategyPanelProps) {
  const { pending, error, go } = useAction();
  const [choice, setChoice] = useState(strategies[0]?.id ?? '');
  const [switching, setSwitching] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const now = new Date();

  const picker = (label: string) => (
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="Estratégia" size="sm" className="min-w-0 flex-1" value={choice} onValueChange={setChoice} options={strategies.map((s) => ({ value: s.id, label: s.name }))} disabled={pending || !strategies.length} />
      <Button className="h-8" disabled={pending || !choice} onClick={() => go(async () => { const r = await startStrategyAction(leadId, choice); if (r.ok) setSwitching(false); return r; })}>
        {pending ? <Loader2 className="animate-spin" /> : <Route />}{label}
      </Button>
    </div>
  );

  if (!active) {
    return (
      <Card className="space-y-3 p-5">
        <h2 className="flex items-center gap-2 font-medium"><Route className="size-4 text-muted-foreground" />Estratégia</h2>
        {strategies.length ? (
          <>
            <p className="text-sm text-muted-foreground">Escolha a cadência que este lead vai seguir. Hoje vira o D0.</p>
            {picker('Começar')}
          </>
        ) : <p className="text-sm text-muted-foreground">Nenhuma estratégia cadastrada. Crie em Configurações › Estratégias.</p>}
        {past.length > 0 && <p className="text-xs text-muted-foreground">Já seguiu: {past.map((p) => `${p.strategy_name} (${formatDate(p.started_at)})`).join(', ')}</p>}
        {error && <ErrorNote>{error}</ErrorNote>}
      </Card>
    );
  }

  const { run, strategy, steps, marks } = active;
  const markOf = new Map(marks.map((m) => [m.step_id, m]));
  const next = nextStep(steps, marks.map((m) => m.step_id), run.current_step_id);
  const current = steps.find((s) => s.id === run.current_step_id);
  const replyStep = steps.find((s) => s.id === run.reply_step_id);
  const day = cadenceDay(run.started_at, now);
  const nextDue = next ? dueText(stepDueAt(run.started_at, next), now) : null;
  const toggle = (s: StrategyStep) => go(() => markStepAction(leadId, s.id, !markOf.has(s.id)));

  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-medium"><Route className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{strategy.name}</span></h2>
          <p className="mt-0.5 text-xs text-muted-foreground">D{day} · entrou em {formatDate(run.started_at)}{current ? ` · último: ${stepLabel(current)}` : ''}</p>
        </div>
        <span className="flex shrink-0 gap-1">
          <Button variant="ghost" className="h-7 px-2 text-xs" disabled={pending} onClick={() => setSwitching((v) => !v)}>Trocar</Button>
          <Button variant="ghost" className="h-7 px-2 text-xs" disabled={pending} onClick={() => go(() => endStrategyAction(leadId))} data-tip="Tira o lead da estratégia; o que foi marcado fica nas métricas">Tirar</Button>
        </span>
      </div>
      {switching && picker('Trocar')}

      {next ? (
        <div className="space-y-2 rounded-lg border border-brand-bright/40 bg-brand-muted/30 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Próximo{next.phase ? ` · ${next.phase}` : ''}</p>
              <p className="text-sm font-medium">{stepLabel(next)} <span className="font-normal text-muted-foreground">· {STRATEGY_CHANNELS[next.channel]}</span></p>
              {nextDue && <p className={`text-xs ${nextDue.late ? 'text-warning' : 'text-muted-foreground'}`}>{nextDue.text}</p>}
            </div>
            <Button className="h-8 shrink-0" disabled={pending} onClick={() => toggle(next)}>{pending ? <Loader2 className="animate-spin" /> : <Check />}Feito</Button>
          </div>
          {next.body && <p className="whitespace-pre-wrap rounded-md bg-black/20 p-2.5 text-sm leading-relaxed">{fill(next.body, leadName)}</p>}
          {next.tip && <p className="text-xs text-muted-foreground">{next.tip}</p>}
          {next.body && <CopyButton text={fill(next.body, leadName)} label="Copiar texto" />}
        </div>
      ) : <p className="rounded-md bg-success/10 px-3 py-2 text-sm text-success">Todos os steps foram feitos.</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Respondeu</p>
          <Select
            aria-label="Respondeu por"
            size="sm"
            value={run.reply_channel ?? ''}
            disabled={pending}
            onValueChange={(v) => go(() => setReplyAction(leadId, v || null))}
            options={[{ value: '', label: 'Ainda não' }, ...Object.entries(REPLY_CHANNELS).map(([value, label]) => ({ value, label: `Por ${label}` }))]}
          />
          {run.replied_at && <p className="text-xs text-muted-foreground">{formatDateTime(run.replied_at)}{replyStep ? ` · depois de ${stepLabel(replyStep)}` : ''}</p>}
        </div>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Objeção principal</p>
          <Select
            aria-label="Objeção principal"
            size="sm"
            value={run.objection ?? ''}
            disabled={pending}
            onValueChange={(v) => go(() => setObjectionAction(leadId, v || null))}
            options={[{ value: '', label: 'Nenhuma' }, ...[...new Set([...strategy.objections, ...(run.objection ? [run.objection] : [])])].map((o) => ({ value: o, label: o }))]}
          />
        </div>
      </div>

      <div className="space-y-3">
        {groupByPhase(steps).map((p) => (
          <div key={p.phase || '—'}>
            {p.phase && <p className="mb-1 text-xs font-medium text-muted-foreground">{p.phase}</p>}
            <ul className="divide-y divide-border rounded-md border border-border">
              {p.steps.map((s) => {
                const mark = markOf.get(s.id);
                const isOpen = open === s.id;
                const due = !mark ? dueText(stepDueAt(run.started_at, s), now) : null;
                return (
                  <li key={s.id} className={s.id === next?.id ? 'bg-white/[0.03]' : ''}>
                    <div className="flex items-center gap-2 px-2 py-1.5">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => toggle(s)}
                        aria-label={mark ? `Desmarcar ${s.title}` : `Marcar ${s.title}`}
                        data-tip={mark ? 'Desmarcar' : 'Marcar como feito'}
                        className={`grid size-6 shrink-0 cursor-pointer place-items-center rounded-full border ${mark ? 'border-success bg-success/20 text-success' : 'border-border text-transparent hover:border-neutral-400 hover:text-muted-foreground'}`}
                      >
                        {mark ? <Check className="size-3.5" /> : <Circle className="size-2" />}
                      </button>
                      <button type="button" onClick={() => setOpen(isOpen ? null : s.id)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left">
                        <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">{s.when_label || '—'}</span>
                        <span className={`min-w-0 flex-1 truncate text-sm ${mark ? 'text-muted-foreground' : ''}`}>{s.title}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {mark ? `${formatDate(mark.created_at)}${mark.by_id && members[mark.by_id] ? ` · ${members[mark.by_id]}` : ''}` : <span className={due?.late ? 'text-warning' : ''}>{STRATEGY_CHANNELS[s.channel]}</span>}
                        </span>
                        <ChevronDown className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </div>
                    {isOpen && (
                      <div className="space-y-2 px-3 pb-3 pl-10">
                        {s.body ? <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{fill(s.body, leadName)}</p> : <p className="text-xs text-muted-foreground">Sem texto.</p>}
                        {s.tip && <p className="text-xs text-muted-foreground">Dica: {s.tip}</p>}
                        {s.body && <CopyButton text={fill(s.body, leadName)} label="Copiar texto" />}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {strategy.description && (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Sobre a estratégia</summary>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed text-muted-foreground">{strategy.description}</p>
        </details>
      )}
      {error && <p role="status" className="flex items-center gap-1.5 text-xs text-warning"><X className="size-3.5" />{error}</p>}
    </Card>
  );
}
