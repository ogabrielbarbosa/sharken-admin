import { planAgentWebhook, type Db, type Job } from '@lps/db';
import { OPENBOT_RETRY_MINUTES, openBotOutcome, postOpenBot } from '@lps/integrations';
import { JobFailure, Reschedule, type Handler } from './types';

/**
 * Aviso de mensagem recebida para o OpenBot (agente de IA externo). Espera 20 s sem mensagem nova e manda um
 * evento só, com a última. OpenBot fora (503): reenvia o mesmo corpo e delivery-id em 30 s, 2 min, 10 min, 30 min e 2 h.
 * Se o lead mandou mais mensagens enquanto o aviso saía, o mesmo job avisa de novo depois de outros 20 s.
 *
 * payload: contact_id; delivered (última mensagem já avisada); e, durante os reenvios, delivery_id, message_id, body, tries.
 */
async function savePayload(db: Db, job: Job, payload: Record<string, string>) {
  const { error } = await db.from('jobs').update({ payload }).eq('id', job.id);
  if (error) throw new Error(error.message);
}

const minutes = (ms: number) => Math.max(ms, 1000) / 60_000;

export const openBotWebhookJob: Handler = async (db, job) => {
  const url = process.env.OPENBOT_WEBHOOK_URL;
  const secret = process.env.OPENBOT_WEBHOOK_SECRET;
  if (!url || !secret) throw new JobFailure('Configure OPENBOT_WEBHOOK_URL e OPENBOT_WEBHOOK_SECRET.');
  const p = job.payload;

  let delivery: { deliveryId: string; messageId: string; body: string; tries: number };
  if (p.body && p.delivery_id && p.message_id) {
    delivery = { deliveryId: p.delivery_id, messageId: p.message_id, body: p.body, tries: Number(p.tries ?? '0') };
  } else {
    const plan = await planAgentWebhook(db, p.contact_id!, new Date(), p.delivered);
    if (plan.action === 'esperar') throw new Reschedule(minutes(plan.waitMs));
    if (plan.action === 'pular') return;
    delivery = { deliveryId: plan.deliveryId, messageId: plan.messageId, body: JSON.stringify(plan.event), tries: 0 };
  }

  const res = await postOpenBot({ url, secret }, delivery.deliveryId, delivery.body);
  const outcome = openBotOutcome(res.status);
  const where = `${delivery.deliveryId} (HTTP ${res.status || 'sem resposta'}${res.error ? `: ${res.error}` : ''})`;

  if (outcome === 'reenviar') {
    const wait = OPENBOT_RETRY_MINUTES[delivery.tries];
    if (wait === undefined) throw new JobFailure(`OpenBot fora do ar: desisti depois de ${delivery.tries} reenvios de ${where}`);
    console.warn(`[openbot] ${where}; reenvio ${delivery.tries + 1} em ${wait} min`);
    await savePayload(db, job, { contact_id: p.contact_id!, ...(p.delivered ? { delivered: p.delivered } : {}), delivery_id: delivery.deliveryId, message_id: delivery.messageId, body: delivery.body, tries: String(delivery.tries + 1) });
    throw new Reschedule(wait);
  }
  if (outcome === 'parar') {
    console.error(`[openbot] ALERTA: rotina apagada no OpenBot (404). Pare de enviar e confira OPENBOT_WEBHOOK_URL. ${where}`);
    throw new JobFailure(`OpenBot respondeu 404 (rotina apagada): ${where}`);
  }
  if (outcome === 'descartar') {
    const hint = res.status === 401 ? ' Confira OPENBOT_WEBHOOK_SECRET e o relógio do servidor.' : '';
    throw new JobFailure(`OpenBot recusou o aviso: ${where}.${hint}`);
  }

  // Entregue. Chegou mensagem nova enquanto isso? O mesmo job avisa de novo depois da espera.
  const next = await planAgentWebhook(db, p.contact_id!, new Date(), delivery.messageId);
  if (next.action === 'pular') return;
  await savePayload(db, job, { contact_id: p.contact_id!, delivered: delivery.messageId });
  throw new Reschedule(minutes(next.action === 'esperar' ? next.waitMs : 1000));
};
