import {
  stepLabel, type CommercialStage, type ReplyChannel, type RunFacts, type StepFields, type Strategy, type StrategyFields, type StrategyMark, type StrategyRun, type StrategyStep,
} from '@lps/domain';
import type { Db } from './client';
import { fetchAll } from './fetch-all';

// Estratégias de prospecção. Estratégia e steps: o servidor grava com service_role (só o dono edita).
// Runs e marcações: qualquer membro, pelo cliente da sessão.

type DbError = { message: string } | null;
const check = (error: DbError) => {
  if (error) throw new Error(error.message);
};
const CHUNK = 150;
const now = () => new Date().toISOString();

async function logStrategyEvent(db: Db, leadId: string, type: string, data: Record<string, unknown>) {
  check((await db.from('events').insert({ lead_id: leadId, type, data })).error);
}

// ── Estratégias e steps ──────────────────────────────────────────────────

export async function listStrategies(db: Db, opts: { onlyActive?: boolean } = {}): Promise<Strategy[]> {
  let q = db.from('strategies').select().order('active', { ascending: false }).order('position').order('created_at');
  if (opts.onlyActive) q = q.eq('active', true);
  const { data, error } = await q;
  check(error);
  return (data ?? []) as Strategy[];
}

export async function getStrategy(db: Db, id: string): Promise<Strategy | null> {
  const { data, error } = await db.from('strategies').select().eq('id', id).maybeSingle();
  check(error);
  return (data as Strategy | null) ?? null;
}

export async function listSteps(db: Db, strategyIds: string[]): Promise<StrategyStep[]> {
  if (!strategyIds.length) return [];
  const { data, error } = await db.from('strategy_steps').select().in('strategy_id', strategyIds).order('position').order('created_at');
  check(error);
  return (data ?? []) as StrategyStep[];
}

export async function createStrategy(db: Db, fields: StrategyFields): Promise<string> {
  const current = await listStrategies(db);
  const position = current.reduce((max, s) => Math.max(max, s.position + 1), 0);
  const { data, error } = await db.from('strategies').insert({ ...fields, position }).select('id').single();
  check(error);
  return (data as { id: string }).id;
}

export async function updateStrategy(db: Db, id: string, patch: Partial<StrategyFields & { active: boolean }>) {
  const { data, error } = await db.from('strategies').update({ ...patch, updated_at: now() }).eq('id', id).select('id');
  check(error);
  if (!(data as unknown[] | null)?.length) throw new Error('Essa estratégia não existe mais. Atualize a página.');
}

/** Só apaga estratégia que nenhum lead seguiu; as outras se arquivam (para não perder as métricas). */
export async function deleteStrategy(db: Db, id: string) {
  const { count, error } = await db.from('strategy_runs').select('id', { count: 'exact', head: true }).eq('strategy_id', id);
  check(error);
  if (count) throw new Error('Já tem lead nessa estratégia: arquive em vez de excluir, para não perder as métricas.');
  check((await db.from('strategies').delete().eq('id', id)).error);
}

export async function createStep(db: Db, strategyId: string, fields: StepFields) {
  const steps = await listSteps(db, [strategyId]);
  const position = steps.reduce((max, s) => Math.max(max, s.position + 1), 0);
  check((await db.from('strategy_steps').insert({ ...fields, strategy_id: strategyId, position })).error);
}

export async function updateStep(db: Db, id: string, fields: StepFields) {
  const { data, error } = await db.from('strategy_steps').update(fields).eq('id', id).select('id');
  check(error);
  if (!(data as unknown[] | null)?.length) throw new Error('Esse step não existe mais. Atualize a página.');
}

/** Apagar um step apaga as marcações dele (as métricas desse step somem). */
export async function deleteStep(db: Db, id: string) {
  check((await db.from('strategy_steps').delete().eq('id', id)).error);
}

/** Sobe ou desce um step na ordem (troca de lugar com o vizinho). */
export async function moveStep(db: Db, id: string, dir: 'up' | 'down') {
  const { data, error } = await db.from('strategy_steps').select('strategy_id').eq('id', id).maybeSingle();
  check(error);
  if (!data) return;
  const steps = await listSteps(db, [(data as { strategy_id: string }).strategy_id]);
  const i = steps.findIndex((s) => s.id === id);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= steps.length) return;
  [steps[i], steps[j]] = [steps[j]!, steps[i]!];
  const results = await Promise.all(steps.map((s, position) => db.from('strategy_steps').update({ position }).eq('id', s.id)));
  results.forEach((r) => check(r.error));
}

// ── Lead na estratégia ───────────────────────────────────────────────────

export type ActiveRun = { run: StrategyRun; strategy: Strategy; steps: StrategyStep[]; marks: StrategyMark[] };

export async function getActiveRun(db: Db, leadId: string): Promise<ActiveRun | null> {
  const { data, error } = await db.from('strategy_runs').select().eq('lead_id', leadId).is('ended_at', null).maybeSingle();
  check(error);
  const run = data as StrategyRun | null;
  if (!run) return null;
  const [strategy, steps, marks] = await Promise.all([
    getStrategy(db, run.strategy_id),
    listSteps(db, [run.strategy_id]),
    db.from('strategy_marks').select().eq('run_id', run.id).order('created_at'),
  ]);
  check(marks.error);
  if (!strategy) return null;
  return { run, strategy, steps, marks: (marks.data ?? []) as StrategyMark[] };
}

/** Estratégias que o lead já seguiu e encerrou (as mais recentes primeiro). */
export async function pastRuns(db: Db, leadId: string): Promise<(StrategyRun & { strategy_name: string })[]> {
  const { data, error } = await db.from('strategy_runs').select().eq('lead_id', leadId).not('ended_at', 'is', null).order('started_at', { ascending: false });
  check(error);
  const runs = (data ?? []) as StrategyRun[];
  if (!runs.length) return [];
  const { data: s, error: e2 } = await db.from('strategies').select('id, name').in('id', [...new Set(runs.map((r) => r.strategy_id))]);
  check(e2);
  const names = new Map(((s ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  return runs.map((r) => ({ ...r, strategy_name: names.get(r.strategy_id) ?? 'Estratégia apagada' }));
}

async function endActive(db: Db, leadId: string, by: string | null): Promise<void> {
  const active = await getActiveRun(db, leadId);
  if (!active) return;
  check((await db.from('strategy_runs').update({ ended_at: now() }).eq('id', active.run.id).is('ended_at', null)).error);
  await logStrategyEvent(db, leadId, 'estrategia_saiu', { estrategia: active.strategy.name, por: by });
}

/** Coloca o lead na estratégia (D0 hoje). Se já seguia outra, ela é encerrada antes. */
export async function startRun(db: Db, leadId: string, strategyId: string, by: string | null): Promise<void> {
  const strategy = await getStrategy(db, strategyId);
  if (!strategy || !strategy.active) throw new Error('Essa estratégia não existe mais ou foi arquivada.');
  const current = await getActiveRun(db, leadId);
  if (current?.run.strategy_id === strategyId) return;
  await endActive(db, leadId, by);
  const { error } = await db.from('strategy_runs').insert({ lead_id: leadId, strategy_id: strategyId, started_by: by });
  if (error?.message.includes('strategy_runs_active_key')) throw new Error('Esse lead acabou de entrar em outra estratégia. Atualize a página.');
  check(error);
  await logStrategyEvent(db, leadId, 'estrategia_entrou', { estrategia: strategy.name, por: by });
}

export async function endRun(db: Db, leadId: string, by: string | null): Promise<void> {
  await endActive(db, leadId, by);
}

/** Coloca vários leads na mesma estratégia; quem já está nela fica como está. Devolve quantos entraram. */
export async function startRuns(db: Db, leadIds: string[], strategyId: string, by: string | null): Promise<number> {
  let done = 0;
  for (const id of leadIds) {
    const current = await getActiveRun(db, id);
    if (current?.run.strategy_id === strategyId) continue;
    await startRun(db, id, strategyId, by);
    done += 1;
  }
  return done;
}

async function requireActive(db: Db, leadId: string): Promise<ActiveRun> {
  const active = await getActiveRun(db, leadId);
  if (!active) throw new Error('Esse lead não está mais numa estratégia. Atualize a página.');
  return active;
}

/** Marca o step como feito: vira o step atual e entra no histórico. */
export async function markStep(db: Db, leadId: string, stepId: string, by: string | null, note?: string | null): Promise<void> {
  const { run, strategy, steps, marks } = await requireActive(db, leadId);
  const step = steps.find((s) => s.id === stepId);
  if (!step) throw new Error('Esse step não é da estratégia do lead.');
  if (marks.some((m) => m.step_id === stepId)) return;
  check((await db.from('strategy_marks').insert({ run_id: run.id, step_id: stepId, lead_id: leadId, by_id: by, note: note?.trim() || null })).error);
  check((await db.from('strategy_runs').update({ current_step_id: stepId }).eq('id', run.id)).error);
  await logStrategyEvent(db, leadId, 'estrategia_step', { estrategia: strategy.name, step: stepLabel(step), canal: step.channel, por: by });
}

/** Desfaz a marcação; o step atual volta a ser o último marcado. */
export async function unmarkStep(db: Db, leadId: string, stepId: string, by: string | null): Promise<void> {
  const { run, strategy, steps, marks } = await requireActive(db, leadId);
  const step = steps.find((s) => s.id === stepId);
  if (!step || !marks.some((m) => m.step_id === stepId)) return;
  check((await db.from('strategy_marks').delete().eq('run_id', run.id).eq('step_id', stepId)).error);
  const last = marks.filter((m) => m.step_id !== stepId).at(-1);
  check((await db.from('strategy_runs').update({ current_step_id: last?.step_id ?? null }).eq('id', run.id)).error);
  await logStrategyEvent(db, leadId, 'estrategia_step_desfeito', { estrategia: strategy.name, step: stepLabel(step), por: by });
}

/** Respondeu (à mão): canal e o step em que estava. `null` desfaz. */
export async function setRunReply(db: Db, leadId: string, channel: ReplyChannel | null, by: string | null): Promise<void> {
  const { run, strategy } = await requireActive(db, leadId);
  const patch = channel
    ? { reply_channel: channel, replied_at: run.replied_at ?? now(), reply_step_id: run.replied_at ? run.reply_step_id : run.current_step_id }
    : { reply_channel: null, replied_at: null, reply_step_id: null };
  check((await db.from('strategy_runs').update(patch).eq('id', run.id)).error);
  await logStrategyEvent(db, leadId, 'estrategia_resposta', { estrategia: strategy.name, canal: channel, por: by });
}

/**
 * Resposta que chegou sozinha (WhatsApp, email, ligação atendida): grava a primeira, com o canal e o step em que
 * o lead estava. Não faz nada sem estratégia ativa, se já tinha resposta ou se a mensagem é de antes de entrar.
 */
export async function recordStrategyReply(db: Db, leadId: string, channel: ReplyChannel, at: Date = new Date()): Promise<void> {
  const { data, error } = await db.from('strategy_runs').select('id, started_at, current_step_id, replied_at').eq('lead_id', leadId).is('ended_at', null).maybeSingle();
  check(error);
  const run = data as Pick<StrategyRun, 'id' | 'started_at' | 'current_step_id' | 'replied_at'> | null;
  if (!run || run.replied_at || at.getTime() < new Date(run.started_at).getTime()) return;
  check((await db.from('strategy_runs').update({ replied_at: at.toISOString(), reply_channel: channel, reply_step_id: run.current_step_id }).eq('id', run.id).is('replied_at', null)).error);
}

export async function setRunObjection(db: Db, leadId: string, objection: string | null, by: string | null): Promise<void> {
  const { run, strategy } = await requireActive(db, leadId);
  const value = objection?.trim() || null;
  if (value === run.objection) return;
  check((await db.from('strategy_runs').update({ objection: value }).eq('id', run.id)).error);
  await logStrategyEvent(db, leadId, 'estrategia_objecao', { estrategia: strategy.name, objecao: value, por: by });
}

/** Para o card da Pipeline: estratégia, steps e marcações de cada lead com estratégia ativa. */
export async function activeRunsOfLeads(db: Db, leadIds: string[]): Promise<Map<string, { run: StrategyRun; markedStepIds: string[] }>> {
  const out = new Map<string, { run: StrategyRun; markedStepIds: string[] }>();
  for (let i = 0; i < leadIds.length; i += CHUNK) {
    const part = leadIds.slice(i, i + CHUNK);
    const { data, error } = await db.from('strategy_runs').select().in('lead_id', part).is('ended_at', null);
    check(error);
    const runs = (data ?? []) as StrategyRun[];
    if (!runs.length) continue;
    const { data: m, error: e2 } = await db.from('strategy_marks').select('run_id, step_id').in('run_id', runs.map((r) => r.id));
    check(e2);
    const marks = (m ?? []) as Pick<StrategyMark, 'run_id' | 'step_id'>[];
    for (const r of runs) out.set(r.lead_id, { run: r, markedStepIds: marks.filter((x) => x.run_id === r.id).map((x) => x.step_id) });
  }
  return out;
}

// ── Métricas ─────────────────────────────────────────────────────────────

async function inChunks<T>(ids: string[], fn: (part: string[]) => PromiseLike<{ data: unknown; error: DbError }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await fn(ids.slice(i, i + CHUNK));
    check(error);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/** Os fatos de cada lead que entrou na estratégia (cada entrada conta, mesmo encerrada). */
export async function strategyFacts(db: Db, strategyId: string): Promise<RunFacts[]> {
  const runs = await fetchAll<StrategyRun>((from, to) => db.from('strategy_runs').select().eq('strategy_id', strategyId).order('started_at').order('id').range(from, to));
  if (!runs.length) return [];
  const leadIds = [...new Set(runs.map((r) => r.lead_id))];
  const [marks, entries, events, links] = await Promise.all([
    inChunks<Pick<StrategyMark, 'run_id' | 'step_id'>>(runs.map((r) => r.id), (part) => db.from('strategy_marks').select('run_id, step_id').in('run_id', part)),
    inChunks<{ lead_id: string; stage: CommercialStage }>(leadIds, (part) => db.from('pipeline_entries').select('lead_id, stage').eq('pipeline', 'comercial').in('lead_id', part)),
    inChunks<{ lead_id: string; created_at: string; data: { to?: CommercialStage } }>(leadIds, (part) => db.from('events').select('lead_id, created_at, data').eq('type', 'pipeline_etapa').in('lead_id', part).order('created_at')),
    inChunks<{ lead_id: string; kind: 'pagina' | 'video'; sent_at: string | null; first_clicked_at: string | null }>(leadIds, (part) => db.from('material_links').select('lead_id, kind, sent_at, first_clicked_at').in('lead_id', part).not('sent_at', 'is', null)),
  ]);
  const stageOf = new Map(entries.map((e) => [e.lead_id, e.stage]));
  return runs.map((run): RunFacts => {
    const from = run.started_at;
    const until = run.ended_at ?? '9999';
    const inside = (at: string | null | undefined): at is string => !!at && at >= from && at <= until;
    const reachedAt: RunFacts['reachedAt'] = {};
    for (const e of events) {
      if (e.lead_id !== run.lead_id || !e.data?.to || !inside(e.created_at)) continue;
      reachedAt[e.data.to] ??= e.created_at;
    }
    const sent = links.filter((l) => l.lead_id === run.lead_id && inside(l.sent_at));
    const first = (list: string[]) => [...list].sort()[0] ?? null;
    const videos = sent.filter((l) => l.kind === 'video');
    const watched = first((videos.length ? videos : sent).map((l) => l.first_clicked_at).filter((v): v is string => !!v));
    return {
      run,
      stage: stageOf.get(run.lead_id) ?? null,
      reachedAt,
      markedStepIds: marks.filter((m) => m.run_id === run.id).map((m) => m.step_id),
      materialSentAt: first(sent.map((l) => l.sent_at!)),
      watchedAt: watched,
    };
  });
}

/** Quantos leads entraram em cada estratégia (para a lista). */
export async function runCounts(db: Db): Promise<Map<string, { total: number; active: number }>> {
  const rows = await fetchAll<{ strategy_id: string; ended_at: string | null }>((from, to) => db.from('strategy_runs').select('strategy_id, ended_at').order('id').range(from, to));
  const out = new Map<string, { total: number; active: number }>();
  for (const r of rows) {
    const c = out.get(r.strategy_id) ?? { total: 0, active: 0 };
    c.total += 1;
    if (!r.ended_at) c.active += 1;
    out.set(r.strategy_id, c);
  }
  return out;
}
