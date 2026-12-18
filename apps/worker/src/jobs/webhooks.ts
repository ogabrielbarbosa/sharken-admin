import { activeWebhooks, getWebhook, planAgentWebhook, queueWebhookDeliveries, recordWebhookDelivery, requireWorkspace, type Db, type Job } from '@lps/db';
import { postWebhook, WEBHOOK_RETRY_MINUTES, webhookOutcome } from '@lps/integrations';
import { JobFailure, Reschedule, type Handler } from './types';

/**
 * Webhooks de saída (Configurações › Webhooks).
 *
 * `webhook_mensagem` (um por conversa): espera 20 s sem mensagem nova e cria uma entrega por webhook ativo com a
 * última recebida. Se chegou mais mensagem enquanto isso, o mesmo job avisa de novo depois de outros 20 s.
 * payload: contact_id; delivered (última mensagem já avisada).
 *
 * `webhook_entrega` (uma por webhook e mensagem): o POST assinado. Destino fora (5xx/429/rede): reenvia o mesmo corpo
 * e delivery-id em 30 s, 2 min, 10 min, 30 min e 2 h. 404: desliga o webhook. Outros 4xx: desiste dessa entrega.
 * payload: webhook_id, delivery_id, body, tries.
 */
async function savePayload(db: Db, job: Job, payload: Record<string, string>) {
  const { error } = await db.from('jobs').update({ payload }).eq('id', job.id);
  if (error) throw new Error(error.message);
}

const minutes = (ms: number) => Math.max(ms, 1000) / 60_000;

export const webhookMessageJob: Handler = async (db, job) => {
  const p = job.payload;
  const plan = await planAgentWebhook(db, p.contact_id!, new Date(), p.delivered);
  if (plan.action === 'esperar') throw new Reschedule(minutes(plan.waitMs));
  if (plan.action === 'pular') return;

  const hooks = await activeWebhooks(db, requireWorkspace(db), 'mensagem_recebida');
  await queueWebhookDeliveries(db, hooks, plan.deliveryId, JSON.stringify(plan.event));

  const next = await planAgentWebhook(db, p.contact_id!, new Date(), plan.messageId);
  if (next.action === 'pular') return;
  await savePayload(db, job, { contact_id: p.contact_id!, delivered: plan.messageId });
  throw new Reschedule(minutes(next.action === 'esperar' ? next.waitMs : 1000));
};

export const webhookDeliveryJob: Handler = async (db, job) => {
  const p = job.payload;
  const ws = requireWorkspace(db);
  const hook = await getWebhook(db, ws, p.webhook_id!);
  if (!hook || !hook.active) return; // apagado ou desligado depois que a entrega entrou na fila
  const tries = Number(p.tries ?? '0');

  const res = await postWebhook({ url: hook.url, secret: hook.secret }, p.delivery_id!, p.body!);
  const outcome = webhookOutcome(res.status);
  const where = `${hook.name}: ${p.delivery_id} (HTTP ${res.status || 'sem resposta'}${res.error ? `: ${res.error}` : ''})`;

  if (outcome === 'ok') {
    await recordWebhookDelivery(db, ws, hook.id, { status: res.status, error: null });
    return;
  }
  if (outcome === 'reenviar') {
    const wait = WEBHOOK_RETRY_MINUTES[tries];
    await recordWebhookDelivery(db, ws, hook.id, { status: res.status, error: res.error ?? `HTTP ${res.status}` });
    if (wait === undefined) throw new JobFailure(`Destino fora do ar: desisti depois de ${tries} reenvios. ${where}`);
    console.warn(`[webhook] ${where}; reenvio ${tries + 1} em ${wait} min`);
    await savePayload(db, job, { ...p, tries: String(tries + 1) } as Record<string, string>);
    throw new Reschedule(wait);
  }
  if (outcome === 'parar') {
    await recordWebhookDelivery(db, ws, hook.id, { status: res.status, error: 'O destino respondeu 404 (não existe mais). Webhook desligado.', disable: true });
    console.error(`[webhook] ALERTA: destino respondeu 404, webhook desligado. ${where}`);
    throw new JobFailure(`Destino respondeu 404: webhook desligado. ${where}`);
  }
  const hint = res.status === 401 ? 'Recusado (401): confira o segredo.' : `Recusado (HTTP ${res.status}).`;
  await recordWebhookDelivery(db, ws, hook.id, { status: res.status, error: hint });
  throw new JobFailure(`${hint} ${where}`);
};
