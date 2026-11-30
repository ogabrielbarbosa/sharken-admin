import type { CommercialStage } from './pipelines';

/**
 * Estratégias de prospecção: uma cadência (fases e steps) que cada lead pode seguir. Os steps são marcados à mão;
 * as métricas juntam isso com a Comercial e os links de material.
 */

export const STRATEGY_CHANNELS = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  ligacao: 'Ligação',
  audio: 'Áudio no WhatsApp',
  outro: 'Outro',
} as const;
export type StrategyChannel = keyof typeof STRATEGY_CHANNELS;
export const isStrategyChannel = (v: string): v is StrategyChannel => v in STRATEGY_CHANNELS;

/** Por onde a pessoa respondeu. */
export const REPLY_CHANNELS = { whatsapp: 'WhatsApp', email: 'Email', ligacao: 'Ligação', outro: 'Outro' } as const;
export type ReplyChannel = keyof typeof REPLY_CHANNELS;
export const isReplyChannel = (v: string): v is ReplyChannel => v in REPLY_CHANNELS;

/** As etapas do funil da estratégia, na ordem. A meta de cada uma é sobre a anterior. */
export const FUNNEL = [
  { key: 'entrou', label: 'Entraram', of: null },
  { key: 'respondeu', label: 'Responderam', of: 'dos que entraram' },
  { key: 'pode_mandar', label: 'Disseram "pode mandar"', of: 'das respostas' },
  { key: 'assistiu', label: 'Assistiram (abriram o vídeo)', of: 'dos "pode mandar"' },
  { key: 'call', label: 'Toparam call ou conversa', of: 'dos que assistiram' },
  { key: 'fechou', label: 'Fecharam', of: 'dos que toparam' },
] as const;
export type FunnelKey = (typeof FUNNEL)[number]['key'];
export type TargetKey = Exclude<FunnelKey, 'entrou'>;
export const TARGET_KEYS = FUNNEL.filter((f) => f.key !== 'entrou').map((f) => f.key) as TargetKey[];
export type StrategyTargets = Partial<Record<TargetKey, number>>;

export type Strategy = {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  batch_size: number;
  targets: StrategyTargets;
  objections: string[];
  deal_value_cents: number | null;
  position: number;
  active: boolean;
  created_at: string;
  updated_at: string;
};

export type StrategyStep = {
  id: string;
  strategy_id: string;
  phase: string;
  when_label: string;
  day_offset: number | null;
  channel: StrategyChannel;
  title: string;
  body: string;
  tip: string;
  position: number;
};

export type StrategyRun = {
  id: string;
  workspace_id: string;
  lead_id: string;
  strategy_id: string;
  started_at: string;
  started_by: string | null;
  ended_at: string | null;
  current_step_id: string | null;
  replied_at: string | null;
  reply_channel: ReplyChannel | null;
  reply_step_id: string | null;
  objection: string | null;
};

export type StrategyMark = { id: string; run_id: string; step_id: string; lead_id: string; created_at: string; by_id: string | null; note: string | null };

export type StrategyFields = Pick<Strategy, 'name' | 'description' | 'batch_size' | 'targets' | 'objections' | 'deal_value_cents'>;
export type StepFields = Pick<StrategyStep, 'phase' | 'when_label' | 'day_offset' | 'channel' | 'title' | 'body' | 'tip'>;

/** "D0 · WhatsApp · Msg 1 (permissão)". */
export function stepLabel(step: Pick<StrategyStep, 'when_label' | 'title'>): string {
  return [step.when_label, step.title].filter((s) => s.trim()).join(' · ');
}

/** Fases na ordem em que aparecem nos steps, com os steps de cada uma. */
export function groupByPhase<T extends Pick<StrategyStep, 'phase' | 'position'>>(steps: T[]): { phase: string; steps: T[] }[] {
  const out: { phase: string; steps: T[] }[] = [];
  for (const s of [...steps].sort((a, b) => a.position - b.position)) {
    const last = out[out.length - 1];
    if (last && last.phase === s.phase) last.steps.push(s);
    else out.push({ phase: s.phase, steps: [s] });
  }
  return out;
}

/**
 * Próximo step: o primeiro ainda não marcado depois do último marcado (pela ordem); se todos depois dele já foram,
 * o primeiro não marcado da lista. `null` quando todos foram marcados.
 */
export function nextStep<T extends Pick<StrategyStep, 'id' | 'position'>>(steps: T[], markedIds: string[], currentId: string | null): T | null {
  const sorted = [...steps].sort((a, b) => a.position - b.position);
  const done = new Set(markedIds);
  const current = sorted.find((s) => s.id === currentId);
  const after = current ? sorted.find((s) => s.position > current.position && !done.has(s.id)) : null;
  return after ?? sorted.find((s) => !done.has(s.id)) ?? null;
}

const DAY = 86_400_000;

/** Quando o step vence: o início na estratégia mais `day_offset` dias. `null` para step sem dia. */
export function stepDueAt(startedAt: string, step: Pick<StrategyStep, 'day_offset'>): Date | null {
  if (step.day_offset == null) return null;
  const start = new Date(startedAt);
  start.setHours(0, 0, 0, 0);
  return new Date(start.getTime() + step.day_offset * DAY);
}

/** Dia da cadência hoje (D0 no dia em que entrou). */
export function cadenceDay(startedAt: string, now: Date = new Date()): number {
  const start = new Date(startedAt);
  start.setHours(0, 0, 0, 0);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((today.getTime() - start.getTime()) / DAY));
}

/** Uma objeção por linha, sem vazias nem repetidas. */
export function parseObjections(raw: string): string[] {
  const seen = new Set<string>();
  return raw.split('\n').map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
}

export function parseTargets(get: (key: TargetKey) => string): StrategyTargets {
  const out: StrategyTargets = {};
  for (const k of TARGET_KEYS) {
    const n = Number(get(k).replace(',', '.').replace('%', '').trim());
    if (get(k).trim() && Number.isFinite(n) && n >= 0 && n <= 100) out[k] = n;
  }
  return out;
}

// ── Métricas ──────────────────────────────────────────────────────────────

const RESPONDED: CommercialStage[] = ['em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho'];
const PERMISSION: CommercialStage[] = ['qualificado', 'material_enviado', 'negociacao', 'ganho'];
const CALL: CommercialStage[] = ['negociacao', 'ganho'];

/** Tudo o que se sabe de um lead na estratégia, já filtrado a partir do início dela. */
export type RunFacts = {
  run: StrategyRun;
  /** Etapa atual na Comercial. */
  stage: CommercialStage | null;
  /** Primeira vez que chegou em cada etapa depois de entrar na estratégia. */
  reachedAt: Partial<Record<CommercialStage, string>>;
  markedStepIds: string[];
  /** Primeiro envio de material (página ou vídeo) depois de entrar. */
  materialSentAt: string | null;
  /** Primeira abertura do vídeo (ou da página, quando não houve vídeo). */
  watchedAt: string | null;
};

const firstOf = (reached: RunFacts['reachedAt'], stages: CommercialStage[]): string | null =>
  stages.map((s) => reached[s]).filter((v): v is string => !!v).sort()[0] ?? null;

export function repliedAt(f: RunFacts): string | null {
  return [f.run.replied_at, firstOf(f.reachedAt, RESPONDED)].filter((v): v is string => !!v).sort()[0] ?? null;
}
export const saidYesAt = (f: RunFacts) => firstOf(f.reachedAt, PERMISSION);
export const callAt = (f: RunFacts) => firstOf(f.reachedAt, CALL);
export const wonAt = (f: RunFacts) => f.reachedAt.ganho ?? null;

export function funnelFlags(f: RunFacts): Record<FunnelKey, boolean> {
  return {
    entrou: true,
    respondeu: !!repliedAt(f),
    pode_mandar: !!saidYesAt(f),
    assistiu: !!f.watchedAt,
    call: !!callAt(f),
    fechou: !!wonAt(f),
  };
}

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const hoursBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 3_600_000;

export type FunnelRow = { key: FunnelKey; label: string; of: string | null; count: number; rate: number | null; target: number | null; expected: number | null };

export type StrategyMetrics = {
  total: number;
  active: number;
  batchSize: number;
  funnel: FunnelRow[];
  replyChannels: { key: string; label: string; count: number }[];
  replySteps: { label: string; count: number }[];
  medianDaysToReply: number | null;
  /** Do "pode mandar" ao envio do material. */
  medianHoursToSend: number | null;
  sentWithin2h: { count: number; of: number };
  objections: { label: string; count: number }[];
  steps: { id: string; label: string; phase: string; channel: StrategyChannel; done: number }[];
  won: number;
  lost: number;
  revenueCents: number | null;
};

/** Métricas de uma estratégia a partir dos leads que entraram nela. */
export function strategyMetrics(strategy: Pick<Strategy, 'batch_size' | 'targets' | 'deal_value_cents'>, steps: StrategyStep[], facts: RunFacts[]): StrategyMetrics {
  const flags = facts.map(funnelFlags);
  const counts = Object.fromEntries(FUNNEL.map((f) => [f.key, flags.filter((x) => x[f.key]).length])) as Record<FunnelKey, number>;
  const funnel: FunnelRow[] = FUNNEL.map((f, i) => {
    const prev = i ? counts[FUNNEL[i - 1]!.key] : null;
    const target = f.key === 'entrou' ? null : (strategy.targets[f.key as TargetKey] ?? null);
    // Quantos se esperaria num lote, seguindo as metas desde o começo.
    let expected: number | null = strategy.batch_size;
    for (const g of FUNNEL.slice(1, i + 1)) {
      const t = strategy.targets[g.key as TargetKey];
      expected = expected != null && t != null ? (expected * t) / 100 : null;
    }
    return { key: f.key, label: f.label, of: f.of, count: counts[f.key], rate: prev ? (counts[f.key] / prev) * 100 : null, target, expected };
  });

  const stepById = new Map(steps.map((s) => [s.id, s]));
  const tally = (labels: string[]) => {
    const m = new Map<string, number>();
    for (const l of labels) m.set(l, (m.get(l) ?? 0) + 1);
    return [...m.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  };

  const replied = facts.filter((f) => repliedAt(f));
  const channelCounts = new Map<string, number>();
  for (const f of replied) {
    const key = f.run.reply_channel ?? 'nao_informado';
    channelCounts.set(key, (channelCounts.get(key) ?? 0) + 1);
  }
  const replyChannels = [...channelCounts.entries()]
    .map(([key, count]) => ({ key, label: key === 'nao_informado' ? 'Não informado' : REPLY_CHANNELS[key as ReplyChannel] ?? key, count }))
    .sort((a, b) => b.count - a.count);
  const replySteps = tally(replied.map((f) => {
    const s = f.run.reply_step_id ? stepById.get(f.run.reply_step_id) : null;
    return s ? stepLabel(s) : 'Antes do primeiro step marcado';
  }));

  const toSend = facts.flatMap((f) => {
    const yes = saidYesAt(f);
    return yes && f.materialSentAt && f.materialSentAt >= yes ? [hoursBetween(yes, f.materialSentAt)] : [];
  });

  const markCounts = new Map<string, number>();
  for (const f of facts) for (const id of f.markedStepIds) markCounts.set(id, (markCounts.get(id) ?? 0) + 1);
  const won = counts.fechou;

  return {
    total: facts.length,
    active: facts.filter((f) => !f.run.ended_at && f.stage !== 'ganho' && f.stage !== 'perdido').length,
    batchSize: strategy.batch_size,
    funnel,
    replyChannels,
    replySteps,
    medianDaysToReply: median(replied.map((f) => hoursBetween(f.run.started_at, repliedAt(f)!) / 24)),
    medianHoursToSend: median(toSend),
    sentWithin2h: { count: toSend.filter((h) => h <= 2).length, of: toSend.length },
    objections: tally(facts.map((f) => f.run.objection).filter((o): o is string => !!o)),
    steps: [...steps].sort((a, b) => a.position - b.position).map((s) => ({ id: s.id, label: stepLabel(s), phase: s.phase, channel: s.channel, done: markCounts.get(s.id) ?? 0 })),
    won,
    lost: facts.filter((f) => f.stage === 'perdido').length,
    revenueCents: strategy.deal_value_cents != null ? won * strategy.deal_value_cents : null,
  };
}
