'use client';

import {
  cadenceDay, groupByPhase, nextStep, REPLY_CHANNELS, stepDueAt, stepLabel, STRATEGY_CHANNELS,
  type Strategy, type StrategyMark, type StrategyRun, type StrategyStep,
} from '@lps/domain';
import { Check, ChevronDown, CircleDot, Loader2, Mail, Mic, Phone, Route, Undo2, X } from 'lucide-react';
import { WhatsAppIcon } from '@/components/ui/whatsapp-icon';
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

const CHANNEL_ICON = { whatsapp: WhatsAppIcon, email: Mail, ligacao: Phone, audio: Mic, outro: CircleDot } as const;

/** Ícone do canal do step, com o nome no tooltip. */
function ChannelIcon({ channel }: { channel: StrategyStep['channel'] }) {
  const Icon = CHANNEL_ICON[channel] ?? CircleDot;
  return <span data-tip={STRATEGY_CHANNELS[channel]} className="grid size-4 shrink-0 place-items-center text-muted-foreground"><Icon className="size-3.5" /></span>;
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
  const [open, setOpen] = useState<string | null>('auto');
  const [openPhases, setOpenPhases] = useState<Set<string>>(new Set());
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
  const replyStep = steps.find((s) => s.id === run.reply_step_id);
  const day = cadenceDay(run.started_at, now);
  // `auto`: o próximo step fica aberto (e passa para o seguinte quando é marcado). Clicar escolhe outro ou fecha.
  const openId = open === 'auto' ? next?.id ?? null : open;
  const phases = groupByPhase(steps);
  const toggle = (s: StrategyStep) => go(async () => {
    const r = await markStepAction(leadId, s.id, !markOf.has(s.id));
    if (r.ok) setOpen('auto');
    return r;
  });

  return (
    <Card className="overflow-hidden">
      <div className="flex items-start justify-between gap-2 px-4 pt-4">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-medium">{strategy.name}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            D{day} · desde {formatDate(run.started_at)} · {marks.length} de {steps.length} feitos
          </p>
        </div>
        <span className="flex shrink-0 gap-0.5">
          <Button variant="ghost" className="h-7 px-2 text-xs" disabled={pending} onClick={() => setSwitching((v) => !v)}>Trocar</Button>
          <Button variant="ghost" className="h-7 px-2 text-xs" disabled={pending} onClick={() => go(() => endStrategyAction(leadId))} data-tip="Tira o lead da estratégia; o que foi marcado fica nas métricas">Tirar</Button>
        </span>
      </div>
      {switching && <div className="px-4 pt-3">{picker('Trocar')}</div>}

      <div className="grid grid-cols-2 gap-2 px-4 pt-3">
        <Select
          aria-label="Respondeu por"
          size="sm"
          value={run.reply_channel ?? ''}
          disabled={pending}
          onValueChange={(v) => go(() => setReplyAction(leadId, v || null))}
          options={[{ value: '', label: 'Não respondeu' }, ...Object.entries(REPLY_CHANNELS).map(([value, label]) => ({ value, label: `Respondeu por ${label}` }))]}
        />
        <Select
          aria-label="Objeção principal"
          size="sm"
          value={run.objection ?? ''}
          disabled={pending}
          onValueChange={(v) => go(() => setObjectionAction(leadId, v || null))}
          options={[{ value: '', label: 'Sem objeção' }, ...[...new Set([...strategy.objections, ...(run.objection ? [run.objection] : [])])].map((o) => ({ value: o, label: `Objeção: ${o}` }))]}
        />
      </div>
      {run.replied_at && <p className="px-4 pt-1.5 text-xs text-muted-foreground">Respondeu em {formatDateTime(run.replied_at)}{replyStep ? `, depois de ${stepLabel(replyStep)}` : ''}</p>}

      <div className="mt-3 border-t border-border">
        {phases.map((p) => {
          const done = p.steps.filter((s) => markOf.has(s.id)).length;
          const complete = done === p.steps.length;
          // Fase concluída fica recolhida, a não ser que seja aberta.
          const collapsed = complete && !openPhases.has(p.phase);
          return (
            <section key={p.phase || '—'} className="border-b border-border last:border-b-0">
              <button
                type="button"
                onClick={() => setOpenPhases((prev) => { const n = new Set(prev); if (n.has(p.phase)) n.delete(p.phase); else n.add(p.phase); return n; })}
                disabled={!complete}
                className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-xs font-medium text-muted-foreground enabled:cursor-pointer enabled:hover:text-foreground"
              >
                <span className="truncate">{p.phase || 'Steps'}</span>
                <span className="flex shrink-0 items-center gap-1 tabular-nums">
                  {complete && <Check className="size-3 text-success" />}{done}/{p.steps.length}
                  {complete && <ChevronDown className={`size-3.5 transition-transform ${collapsed ? '' : 'rotate-180'}`} />}
                </span>
              </button>
              {!collapsed && (
                <ul className="pb-1.5">
                  {p.steps.map((s) => {
                    const mark = markOf.get(s.id);
                    const isOpen = openId === s.id;
                    const isNext = next?.id === s.id;
                    const due = !mark ? dueText(stepDueAt(run.started_at, s), now) : null;
                    const body = fill(s.body, leadName);
                    return (
                      <li key={s.id} className={`mx-2 rounded-md ${isOpen ? 'bg-white/[0.04] ring-1 ring-border' : ''}`}>
                        <div className="flex items-center gap-2 px-2 py-1.5">
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => toggle(s)}
                            aria-label={mark ? `Desmarcar ${s.title}` : `Marcar ${s.title} como feito`}
                            data-tip={mark ? 'Desmarcar' : 'Marcar como feito'}
                            className={`grid size-5 shrink-0 cursor-pointer place-items-center rounded-full border transition-colors ${mark ? 'border-success bg-success/20 text-success' : isNext ? 'border-brand-bright text-transparent hover:text-brand-soft' : 'border-border text-transparent hover:border-neutral-400 hover:text-muted-foreground'}`}
                          >
                            <Check className="size-3" />
                          </button>
                          <button type="button" onClick={() => setOpen(isOpen ? null : s.id)} aria-expanded={isOpen} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left">
                            <ChannelIcon channel={s.channel} />
                            <span className={`min-w-0 flex-1 truncate text-sm ${mark ? 'text-muted-foreground line-through decoration-white/20' : ''}`}>{s.title}</span>
                            <span className={`shrink-0 text-xs ${due?.late && isNext ? 'text-warning' : 'text-muted-foreground'}`}>
                              {mark
                                ? `${formatDate(mark.created_at)}${mark.by_id && members[mark.by_id] ? ` · ${members[mark.by_id]}` : ''}`
                                : [s.when_label, isNext ? due?.text : null].filter(Boolean).join(' · ')}
                            </span>
                          </button>
                        </div>
                        {isOpen && (
                          <div className="space-y-2.5 px-2 pb-2.5 pl-9">
                            <p className="text-xs text-muted-foreground">{[STRATEGY_CHANNELS[s.channel], s.when_label, due?.text].filter(Boolean).join(' · ')}</p>
                            {body && <p className="whitespace-pre-wrap rounded-md bg-black/25 p-2.5 text-sm leading-relaxed">{body}</p>}
                            {s.tip && <p className="text-xs leading-relaxed text-muted-foreground">{s.tip}</p>}
                            <div className="flex flex-wrap gap-2">
                              {mark
                                ? <Button variant="outline" className="h-8" disabled={pending} onClick={() => toggle(s)}><Undo2 />Desmarcar</Button>
                                : <Button className="h-8" disabled={pending} onClick={() => toggle(s)}>{pending ? <Loader2 className="animate-spin" /> : <Check />}Marcar como feito</Button>}
                              {body && <CopyButton text={body} label="Copiar texto" />}
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
        {!next && <p className="px-4 py-3 text-sm text-success">Cadência concluída.</p>}
      </div>

      {(strategy.description || error) && (
        <div className="space-y-2 border-t border-border px-4 py-3">
          {strategy.description && (
            <details className="text-sm">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Sobre a estratégia</summary>
              <p className="mt-2 whitespace-pre-wrap leading-relaxed text-muted-foreground">{strategy.description}</p>
            </details>
          )}
          {error && <p role="status" className="flex items-center gap-1.5 text-xs text-warning"><X className="size-3.5" />{error}</p>}
        </div>
      )}
    </Card>
  );
}
