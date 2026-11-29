import type { Db } from './client';

export type Job = {
  id: string;
  type: string;
  payload: Record<string, string>;
  attempts: number;
  dedupe_key: string | null;
  workspace_id: string | null;
};

/** Imagens do Instagram no R2 (posto na fila quando a entrada chega em Qualificado). */
export const INSTAGRAM_MEDIA_JOB = 'instagram_media';

export async function enqueueJob(db: Db, job: { type: string; payload: object; dedupeKey?: string; runAfter?: Date }) {
  const row = {
    type: job.type,
    payload: job.payload,
    dedupe_key: job.dedupeKey ?? null,
    run_after: (job.runAfter ?? new Date()).toISOString(),
  };
  const { error } = job.dedupeKey
    ? await db.from('jobs').upsert(row, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    : await db.from('jobs').insert(row);
  if (error) throw new Error(`Falha ao criar tarefa: ${error.message}`);
}

export async function claimNextJob(db: Db): Promise<Job | null> {
  const { data, error } = await db.rpc('claim_next_job');
  if (error) throw new Error(`Falha ao buscar tarefa: ${error.message}`);
  return (data as Job[])[0] ?? null;
}

export async function completeJob(db: Db, id: string) {
  await db.from('jobs').update({ status: 'concluido', dedupe_key: null, locked_at: null }).eq('id', id);
}

export async function failJob(db: Db, id: string, message: string) {
  await db.from('jobs').update({ status: 'erro', error: message, dedupe_key: null, locked_at: null }).eq('id', id);
}

/** Devolve a tarefa à fila, para uma nova tentativa depois do intervalo. */
export async function retryJob(db: Db, id: string, delayMinutes: number, message?: string) {
  const runAfter = new Date(Date.now() + delayMinutes * 60_000).toISOString();
  await db.from('jobs').update({ status: 'pendente', run_after: runAfter, error: message ?? null, locked_at: null }).eq('id', id);
}

export async function countOpenJobs(db: Db, type: string, batchId: string): Promise<number> {
  const { count } = await db
    .from('jobs')
    .select('id', { count: 'exact', head: true })
    .eq('type', type)
    .eq('payload->>batch_id', batchId)
    .in('status', ['pendente', 'executando']);
  return count ?? 0;
}

/** Conta tarefas de um batch em qualquer status. */
export async function countJobs(db: Db, type: string, batchId: string): Promise<number> {
  const { count } = await db.from('jobs').select('id', { count: 'exact', head: true }).eq('type', type).eq('payload->>batch_id', batchId);
  return count ?? 0;
}

/** Última tarefa de um tipo para um lead (para mostrar na ficha se está rodando ou falhou). */
export async function lastLeadJob(db: Db, type: string, leadId: string): Promise<{ status: 'pendente' | 'executando' | 'concluido' | 'erro'; error: string | null } | null> {
  const { data, error } = await db.from('jobs').select('status, error').eq('type', type).eq('payload->>lead_id', leadId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Awaited<ReturnType<typeof lastLeadJob>>;
}
