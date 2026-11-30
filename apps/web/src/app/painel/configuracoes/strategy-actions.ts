'use server';

import { createAdminClient, createStep, createStrategy, deleteStep, deleteStrategy, moveStep, scopeDb, updateStep, updateStrategy } from '@lps/db';
import { isStrategyChannel, parseBRLToCents, parseObjections, parseTargets, type StepFields, type StrategyFields } from '@lps/domain';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';

const HERE = '/painel/configuracoes';
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

const back = (msg: { erro?: string; ok?: string }, strategyId?: string): never =>
  redirect(`${HERE}?${new URLSearchParams({ aba: 'estrategias', ...(strategyId ? { estrategia: strategyId } : {}), ...(msg.erro ? { erro: msg.erro } : {}), ...(msg.ok ? { ok: msg.ok } : {}) })}`);

/** Só o dono (ou o administrador) edita; grava com service_role preso ao workspace. */
async function ownerDb(strategyId?: string) {
  const { workspace, isAdmin } = await getSession();
  if (!isAdmin && workspace.role !== 'owner') back({ erro: 'Só o dono do workspace pode alterar as estratégias.' }, strategyId);
  return scopeDb(createAdminClient(), workspace.id);
}

function strategyFields(f: FormData, strategyId?: string): StrategyFields {
  const name = text(f, 'name');
  if (!name) back({ erro: 'Dê um nome para a estratégia.' }, strategyId);
  const size = Number(text(f, 'batch_size') || '100');
  if (!Number.isInteger(size) || size < 1 || size > 100000) back({ erro: 'O tamanho do lote precisa ser um número inteiro.' }, strategyId);
  const valueRaw = text(f, 'deal_value');
  const value = valueRaw ? parseBRLToCents(valueRaw) : null;
  if (valueRaw && value === null) back({ erro: 'Valor do negócio inválido. Ex.: 3.500,00' }, strategyId);
  return {
    name,
    description: text(f, 'description') || null,
    batch_size: size,
    deal_value_cents: value,
    targets: parseTargets((k) => text(f, `meta_${k}`)),
    objections: parseObjections(String(f.get('objections') ?? '')),
  };
}

function stepFields(f: FormData, strategyId: string): StepFields {
  const channel = text(f, 'channel');
  const title = text(f, 'title');
  if (!isStrategyChannel(channel)) back({ erro: 'Escolha o canal do step.' }, strategyId);
  if (!title) back({ erro: 'Dê um nome para o step.' }, strategyId);
  const dayRaw = text(f, 'day_offset');
  const day = dayRaw ? Number(dayRaw) : null;
  if (day !== null && (!Number.isInteger(day) || day < 0 || day > 365)) back({ erro: 'O dia da cadência é um número inteiro (D0 = 0).' }, strategyId);
  return {
    phase: text(f, 'phase'),
    when_label: text(f, 'when_label') || (day !== null ? `D${day}` : ''),
    day_offset: day,
    channel: channel as StepFields['channel'],
    title,
    body: String(f.get('body') ?? '').trim(),
    tip: String(f.get('tip') ?? '').trim(),
  };
}

const refresh = () => revalidatePath('/painel', 'layout');

export async function saveStrategyAction(f: FormData) {
  const id = text(f, 'id') || undefined;
  const db = await ownerDb(id);
  const fields = strategyFields(f, id);
  let target = id;
  try {
    if (id) await updateStrategy(db, id, fields);
    else target = await createStrategy(db, fields);
  } catch (err) {
    back({ erro: (err as Error).message }, id);
  }
  refresh();
  back({ ok: id ? 'Estratégia salva.' : `${fields.name} criada. Agora cadastre os steps.` }, target);
}

export async function toggleStrategyAction(f: FormData) {
  const id = text(f, 'id');
  const db = await ownerDb(id);
  const active = text(f, 'active') === 'true';
  try {
    await updateStrategy(db, id, { active });
  } catch (err) {
    back({ erro: (err as Error).message }, id);
  }
  refresh();
  back({ ok: active ? 'Estratégia reativada.' : 'Estratégia arquivada: não aparece mais para novos leads, e as métricas continuam.' }, id);
}

export async function deleteStrategyAction(f: FormData) {
  const id = text(f, 'id');
  const db = await ownerDb(id);
  try {
    await deleteStrategy(db, id);
  } catch (err) {
    back({ erro: (err as Error).message }, id);
  }
  refresh();
  back({ ok: 'Estratégia excluída.' });
}

export async function saveStepAction(f: FormData) {
  const strategyId = text(f, 'strategy_id');
  const db = await ownerDb(strategyId);
  const fields = stepFields(f, strategyId);
  const id = text(f, 'id');
  try {
    if (id) await updateStep(db, id, fields);
    else await createStep(db, strategyId, fields);
  } catch (err) {
    back({ erro: (err as Error).message }, strategyId);
  }
  refresh();
  back({ ok: id ? 'Step salvo.' : 'Step adicionado.' }, strategyId);
}

export async function deleteStepAction(f: FormData) {
  const strategyId = text(f, 'strategy_id');
  const db = await ownerDb(strategyId);
  try {
    await deleteStep(db, text(f, 'id'));
  } catch (err) {
    back({ erro: (err as Error).message }, strategyId);
  }
  refresh();
  back({ ok: 'Step excluído.' }, strategyId);
}

export async function moveStepAction(f: FormData) {
  const strategyId = text(f, 'strategy_id');
  const db = await ownerDb(strategyId);
  await moveStep(db, text(f, 'id'), text(f, 'dir') === 'up' ? 'up' : 'down');
  refresh();
  back({}, strategyId);
}
