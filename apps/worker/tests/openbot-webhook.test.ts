import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db, Job } from '@lps/db';

const plan = vi.fn();
vi.mock('@lps/db', () => ({ planAgentWebhook: (...args: unknown[]) => plan(...args) }));

import { openBotWebhookJob } from '../src/jobs/openbot-webhook';
import { JobFailure, Reschedule } from '../src/jobs/types';

const SECRET = 'segredo-de-teste';
const event = { type: 'mensagem_recebida', occurredAt: '2026-12-18T14:03:22.000Z', data: { contact_id: 'c1' } };
const send = { action: 'enviar', deliveryId: 'msg_m1', messageId: 'm1', messageAt: event.occurredAt, event };

/** Banco falso: guarda o payload que o job grava. */
function fakeDb() {
  const saved: Record<string, string>[] = [];
  const db = { from: () => ({ update: (row: { payload: Record<string, string> }) => ({ eq: async () => (saved.push(row.payload), { error: null }) }) }) };
  return { db: db as unknown as Db, saved };
}
const job = (payload: Record<string, string>) => ({ id: 'j1', type: 'openbot_webhook', workspace_id: 'ws', attempts: 1, dedupe_key: 'k', payload }) as Job;

let requests: { headers: Record<string, string>; body: string }[];
function respond(...statuses: number[]) {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string>; body: string }) => {
    requests.push({ headers: init.headers, body: init.body });
    return new Response(null, { status: statuses.shift() ?? 202 });
  }));
}

beforeEach(() => {
  requests = [];
  plan.mockReset();
  vi.stubEnv('OPENBOT_WEBHOOK_URL', 'https://signal.test/v1/webhooks/x');
  vi.stubEnv('OPENBOT_WEBHOOK_SECRET', SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('openBotWebhookJob', () => {
  it('rajada ainda chegando: reagenda pela espera que falta', async () => {
    plan.mockResolvedValueOnce({ action: 'esperar', waitMs: 12_000 });
    respond();
    const err = await openBotWebhookJob(fakeDb().db, job({ contact_id: 'c1' })).catch((e) => e);
    expect(err).toBeInstanceOf(Reschedule);
    expect((err as Reschedule).delayMinutes).toBeCloseTo(0.2);
    expect(requests).toHaveLength(0);
  });

  it('POST assinado (HMAC de timestamp.delivery-id.corpo) e 202 encerra', async () => {
    plan.mockResolvedValueOnce(send).mockResolvedValueOnce({ action: 'pular', reason: 'já avisado' });
    respond(202);
    await openBotWebhookJob(fakeDb().db, job({ contact_id: 'c1' }));
    const [{ headers, body }] = requests as [{ headers: Record<string, string>; body: string }];
    expect(JSON.parse(body)).toEqual(event);
    expect(headers['x-openbot-delivery-id']).toBe('msg_m1');
    const ts = headers['x-openbot-timestamp']!;
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(5);
    const expected = createHmac('sha256', SECRET).update(`${ts}.msg_m1.${body}`).digest('hex');
    expect(headers['x-openbot-signature']).toBe(`sha256=${expected}`);
    expect(JSON.stringify(headers)).not.toContain(SECRET);
  });

  it('503: reenvia com o mesmo delivery-id e corpo, backoff 30 s → 2 min, assinatura nova', async () => {
    plan.mockResolvedValueOnce(send).mockResolvedValue({ action: 'pular', reason: 'já avisado' });
    respond(503, 503, 202);
    const { db, saved } = fakeDb();
    const first = await openBotWebhookJob(db, job({ contact_id: 'c1' })).catch((e) => e);
    expect((first as Reschedule).delayMinutes).toBe(0.5);
    expect(saved.at(-1)).toMatchObject({ delivery_id: 'msg_m1', message_id: 'm1', tries: '1' });
    const second = await openBotWebhookJob(db, job(saved.at(-1)!)).catch((e) => e);
    expect((second as Reschedule).delayMinutes).toBe(2);
    await openBotWebhookJob(db, job(saved.at(-1)!));
    expect(requests).toHaveLength(3);
    expect(new Set(requests.map((r) => r.headers['x-openbot-delivery-id']))).toEqual(new Set(['msg_m1']));
    expect(new Set(requests.map((r) => r.body)).size).toBe(1);
    expect(plan).toHaveBeenCalledTimes(2); // o primeiro plano e a checagem depois da entrega; os reenvios usam o corpo salvo
  });

  it('desiste depois de 5 reenvios', async () => {
    respond(503);
    const err = await openBotWebhookJob(fakeDb().db, job({ contact_id: 'c1', delivery_id: 'msg_m1', message_id: 'm1', body: '{}', tries: '5' })).catch((e) => e);
    expect(err).toBeInstanceOf(JobFailure);
  });

  it('400, 401 e 413 não reenviam; 404 para e alerta', async () => {
    for (const status of [400, 401, 413, 404]) {
      plan.mockResolvedValueOnce(send);
      respond(status);
      const err = await openBotWebhookJob(fakeDb().db, job({ contact_id: 'c1' })).catch((e) => e);
      expect(err).toBeInstanceOf(JobFailure);
    }
  });

  it('chegou mensagem nova durante a entrega: o mesmo job avisa de novo depois da espera', async () => {
    plan.mockResolvedValueOnce(send).mockResolvedValueOnce({ action: 'esperar', waitMs: 20_000 });
    respond(202);
    const { db, saved } = fakeDb();
    const err = await openBotWebhookJob(db, job({ contact_id: 'c1' })).catch((e) => e);
    expect(err).toBeInstanceOf(Reschedule);
    expect(saved.at(-1)).toEqual({ contact_id: 'c1', delivered: 'm1' });
  });
});
