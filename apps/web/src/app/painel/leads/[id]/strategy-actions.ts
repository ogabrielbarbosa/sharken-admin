'use server';

import { endRun, markStep, setRunObjection, setRunReply, startRun, startRuns, unmarkStep } from '@lps/db';
import { isReplyChannel } from '@lps/domain';
import { revalidatePath } from 'next/cache';
import { authedDb, getSession } from '@/lib/auth';

export type StrategyResult = { ok: true; message?: string } | { ok: false; error: string };

/** Qualquer membro do workspace mexe na estratégia do lead; o autor vai para o histórico. */
async function run(fn: (db: Awaited<ReturnType<typeof authedDb>>, by: string) => Promise<string | void>): Promise<StrategyResult> {
  const db = await authedDb();
  const { user } = await getSession();
  try {
    const message = await fn(db, user.id);
    revalidatePath('/painel', 'layout');
    return { ok: true, ...(message ? { message } : {}) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Não foi possível salvar.' };
  }
}

export async function startStrategyAction(leadId: string, strategyId: string) {
  return run((db, by) => startRun(db, leadId, strategyId, by));
}

export async function startStrategyForLeadsAction(leadIds: string[], strategyId: string) {
  return run(async (db, by) => {
    const n = await startRuns(db, leadIds, strategyId, by);
    const same = leadIds.length - n;
    return `${n} ${n === 1 ? 'lead entrou' : 'leads entraram'} na estratégia${same ? ` (${same} já estava${same === 1 ? '' : 'm'} nela)` : ''}.`;
  });
}

export async function endStrategyAction(leadId: string) {
  return run((db, by) => endRun(db, leadId, by));
}

export async function markStepAction(leadId: string, stepId: string, done: boolean) {
  return run((db, by) => (done ? markStep(db, leadId, stepId, by) : unmarkStep(db, leadId, stepId, by)));
}

export async function setReplyAction(leadId: string, channel: string | null) {
  if (channel && !isReplyChannel(channel)) return { ok: false, error: 'Canal inválido.' } as StrategyResult;
  return run((db, by) => setRunReply(db, leadId, channel && isReplyChannel(channel) ? channel : null, by));
}

export async function setObjectionAction(leadId: string, objection: string | null) {
  return run((db, by) => setRunObjection(db, leadId, objection, by));
}
