import { createAdminClient, getStrategy, listSteps, listStrategies, runCounts, scopeDb } from '@lps/db';
import { FUNNEL, groupByPhase, STRATEGY_CHANNELS, TARGET_KEYS, formatBRL, type Strategy, type StrategyStep } from '@lps/domain';
import { Archive, ArchiveRestore, ArrowDown, ArrowLeft, ArrowUp, ChartColumn, Plus, Route, Trash2 } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge, Button, Card, Field, Input, Select, Textarea } from '@/components/ui';
import {
  deleteStepAction, deleteStrategyAction, moveStepAction, saveStepAction, saveStrategyAction, toggleStrategyAction,
} from '@/app/painel/configuracoes/strategy-actions';

const HERE = '/painel/configuracoes?aba=estrategias';
const CHANNEL_OPTIONS = Object.entries(STRATEGY_CHANNELS).map(([value, label]) => ({ value, label }));

function Box({ title, description, children, footer }: { title: string; description?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-border px-5 py-4">
        <h2 className="font-medium">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="p-5">{children}</div>
      {footer && <div className="flex items-center justify-end gap-2 border-t border-border bg-white/[0.015] px-5 py-3">{footer}</div>}
    </Card>
  );
}

/** Configurações › Estratégias: a lista, ou o editor de uma (`estrategia`). */
export async function StrategiesTab({ workspaceId, canEdit, strategyId }: { workspaceId: string; canEdit: boolean; strategyId?: string }) {
  const db = scopeDb(createAdminClient(), workspaceId);
  if (strategyId) {
    const strategy = await getStrategy(db, strategyId);
    if (strategy) return <StrategyEditor strategy={strategy} steps={await listSteps(db, [strategy.id])} canEdit={canEdit} />;
  }
  const [strategies, counts] = await Promise.all([listStrategies(db), runCounts(db)]);
  const steps = await listSteps(db, strategies.map((s) => s.id));
  return (
    <>
      <Box title="Estratégias de prospecção" description="Cada estratégia é uma cadência com fases e steps (D0 WhatsApp, D2 Ligação…). Na ficha do lead você escolhe a estratégia e marca os steps feitos; as métricas ficam em Estratégias, no menu.">
        <ul className="-my-2 divide-y divide-border">
          {strategies.map((s) => {
            const c = counts.get(s.id);
            const n = steps.filter((x) => x.strategy_id === s.id).length;
            return (
              <li key={s.id} className={`flex items-center gap-3 py-2.5 ${s.active ? '' : 'opacity-60'}`}>
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-brand-muted text-brand-soft"><Route className="size-3.5" /></span>
                <Link href={`${HERE}&estrategia=${s.id}`} className="min-w-0 flex-1 hover:underline">
                  <p className="truncate text-sm font-medium">{s.name}</p>
                  <p className="text-xs text-muted-foreground">{n} {n === 1 ? 'step' : 'steps'} · {c?.total ?? 0} de {s.batch_size} leads{c?.active ? ` · ${c.active} em andamento` : ''}{s.active ? '' : ' · arquivada'}</p>
                </Link>
                <Link href={`/painel/estrategias?estrategia=${s.id}`} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ChartColumn className="size-3.5" />Métricas</Link>
                <Link href={`${HERE}&estrategia=${s.id}`} className="text-xs text-muted-foreground hover:text-foreground">{canEdit ? 'Editar' : 'Ver'}</Link>
              </li>
            );
          })}
          {!strategies.length && <li className="py-2.5 text-sm text-muted-foreground">Nenhuma estratégia ainda.</li>}
        </ul>
      </Box>
      {canEdit && (
        <form action={saveStrategyAction}>
          <Box title="Nova estratégia" description="Depois de criar, você cadastra os steps." footer={<Button type="submit"><Plus />Criar estratégia</Button>}>
            <StrategyFieldsForm />
          </Box>
        </form>
      )}
    </>
  );
}

function StrategyFieldsForm({ strategy }: { strategy?: Strategy }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Nome">
        <Input name="name" defaultValue={strategy?.name ?? ''} placeholder="Ex.: Lente dental · WhatsApp + email + ligação" required />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Tamanho do lote" hint="Não mexer antes de rodar">
          <Input name="batch_size" type="number" min={1} defaultValue={strategy?.batch_size ?? 100} />
        </Field>
        <Field label="Valor do negócio" hint="Para a receita estimada">
          <Input name="deal_value" defaultValue={strategy?.deal_value_cents != null ? formatBRL(strategy.deal_value_cents).replace(/^R\$\s?/, '') : ''} placeholder="3.500,00" />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Descrição" hint="A lógica da cadência, os objetivos de cada fase e os cuidados. Aparece na ficha do lead.">
          <Textarea name="description" rows={5} defaultValue={strategy?.description ?? ''} />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <p className="mb-1.5 text-sm font-medium">Metas (%)</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {TARGET_KEYS.map((k) => {
            const f = FUNNEL.find((x) => x.key === k)!;
            return (
              <label key={k} className="block space-y-1">
                <span className="block text-xs text-muted-foreground">{f.label} <span className="text-subtle-foreground">({f.of})</span></span>
                <Input name={`meta_${k}`} inputMode="decimal" defaultValue={strategy?.targets[k] ?? ''} placeholder="—" />
              </label>
            );
          })}
        </div>
      </div>
      <div className="sm:col-span-2">
        <Field label="Objeções" hint="Uma por linha. Na ficha, você escolhe a principal de cada lead.">
          <Textarea name="objections" rows={4} defaultValue={strategy?.objections.join('\n') ?? 'Preço\nJá tem agência\nSem tempo agora\nNão faz anúncio\nNão é quem decide\nSem interesse'} />
        </Field>
      </div>
    </div>
  );
}

function StepFieldsForm({ step, phase }: { step?: StrategyStep; phase?: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      <div className="sm:col-span-3">
        <Field label="Fase"><Input name="phase" defaultValue={step?.phase ?? phase ?? ''} placeholder='Fase A · conseguir o "pode mandar"' /></Field>
      </div>
      <div className="sm:col-span-1">
        <Field label="Dia" hint="D0 = 0"><Input name="day_offset" type="number" min={0} defaultValue={step?.day_offset ?? ''} placeholder="—" /></Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Quando" hint="Vazio usa o dia (D2)"><Input name="when_label" defaultValue={step?.when_label ?? ''} placeholder="D2, 24h, D+5…" /></Field>
      </div>
      <div className="sm:col-span-4">
        <Field label="Step"><Input name="title" defaultValue={step?.title ?? ''} placeholder="Ligação 1 (secretária)" required /></Field>
      </div>
      <div className="sm:col-span-2">
        <span className="mb-1.5 block text-sm font-medium">Canal</span>
        <Select name="channel" aria-label="Canal" defaultValue={step?.channel ?? 'whatsapp'} options={CHANNEL_OPTIONS} />
      </div>
      <div className="sm:col-span-6">
        <Field label="Texto ou roteiro" hint="Use [Clínica], [Nome]… como no seu documento. Aparece na ficha com o botão Copiar.">
          <Textarea name="body" rows={6} defaultValue={step?.body ?? ''} />
        </Field>
      </div>
      <div className="sm:col-span-6">
        <Field label="Dica" hint="Opcional: melhor horário, objetivo, o que não fazer.">
          <Textarea name="tip" rows={2} defaultValue={step?.tip ?? ''} />
        </Field>
      </div>
    </div>
  );
}

function StrategyEditor({ strategy, steps, canEdit }: { strategy: Strategy; steps: StrategyStep[]; canEdit: boolean }) {
  const phases = groupByPhase(steps);
  const lastPhase = phases.at(-1)?.phase;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={HERE} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Estratégias</Link>
        <Link href={`/painel/estrategias?estrategia=${strategy.id}`} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ChartColumn className="size-4" />Ver métricas</Link>
      </div>

      <form action={saveStrategyAction}>
        <input type="hidden" name="id" value={strategy.id} />
        <Box
          title={strategy.name}
          description={strategy.active ? undefined : 'Arquivada: não aparece para novos leads.'}
          footer={canEdit ? <Button type="submit">Salvar</Button> : <span className="text-xs text-muted-foreground">Só o dono pode alterar.</span>}
        >
          <fieldset disabled={!canEdit}><StrategyFieldsForm strategy={strategy} /></fieldset>
        </Box>
      </form>

      <Box title="Steps" description="Na ordem em que acontecem. Cada lead marca os steps feitos, e o próximo aparece no card da Pipeline.">
        {!steps.length && <p className="text-sm text-muted-foreground">Nenhum step ainda. Cadastre abaixo.</p>}
        <div className="space-y-5">
          {phases.map((p) => (
            <div key={p.phase || '—'}>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{p.phase || 'Sem fase'}</p>
              <ul className="divide-y divide-border rounded-md border border-border">
                {p.steps.map((s) => {
                  const i = steps.findIndex((x) => x.id === s.id);
                  return (
                    <li key={s.id} className="px-3 py-2">
                      <details className="group">
                        <summary className="flex cursor-pointer list-none items-center gap-3">
                          <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{s.when_label || '—'}</span>
                          <span className="min-w-0 flex-1 truncate text-sm">{s.title}</span>
                          <Badge>{STRATEGY_CHANNELS[s.channel]}</Badge>
                          {canEdit && (
                            <span className="flex items-center">
                              <form action={moveStepAction}>
                                <input type="hidden" name="id" value={s.id} /><input type="hidden" name="strategy_id" value={strategy.id} /><input type="hidden" name="dir" value="up" />
                                <button type="submit" disabled={i === 0} aria-label="Subir" data-tip="Subir" className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
                              </form>
                              <form action={moveStepAction}>
                                <input type="hidden" name="id" value={s.id} /><input type="hidden" name="strategy_id" value={strategy.id} /><input type="hidden" name="dir" value="down" />
                                <button type="submit" disabled={i === steps.length - 1} aria-label="Descer" data-tip="Descer" className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
                              </form>
                            </span>
                          )}
                          <span className="text-xs text-muted-foreground group-open:hidden">{canEdit ? 'Editar' : 'Ver'}</span>
                        </summary>
                        <div className="mt-3 space-y-3 rounded-md border border-border p-4">
                          <form action={saveStepAction} className="space-y-3">
                            <input type="hidden" name="id" value={s.id} />
                            <input type="hidden" name="strategy_id" value={strategy.id} />
                            <fieldset disabled={!canEdit}><StepFieldsForm step={s} /></fieldset>
                            {canEdit && <div className="flex justify-end"><Button type="submit">Salvar step</Button></div>}
                          </form>
                          {canEdit && (
                            <form action={deleteStepAction} className="flex justify-end border-t border-border pt-3">
                              <input type="hidden" name="id" value={s.id} />
                              <input type="hidden" name="strategy_id" value={strategy.id} />
                              <Button type="submit" variant="ghost"><Trash2 />Excluir step</Button>
                            </form>
                          )}
                        </div>
                      </details>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </Box>

      {canEdit && (
        <form action={saveStepAction}>
          <input type="hidden" name="strategy_id" value={strategy.id} />
          <Box title="Novo step" footer={<Button type="submit"><Plus />Adicionar step</Button>}>
            <StepFieldsForm phase={lastPhase} />
          </Box>
        </form>
      )}

      {canEdit && (
        <div className="flex justify-end gap-2">
          <form action={toggleStrategyAction}>
            <input type="hidden" name="id" value={strategy.id} />
            <input type="hidden" name="active" value={String(!strategy.active)} />
            <Button type="submit" variant="ghost">{strategy.active ? <><Archive />Arquivar</> : <><ArchiveRestore />Reativar</>}</Button>
          </form>
          <form action={deleteStrategyAction}>
            <input type="hidden" name="id" value={strategy.id} />
            <Button type="submit" variant="ghost"><Trash2 />Excluir</Button>
          </form>
        </div>
      )}
    </>
  );
}
