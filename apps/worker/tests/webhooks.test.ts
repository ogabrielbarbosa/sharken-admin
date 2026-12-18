import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db, Job } from '@lps/db';

const plan = vi.fn();
const hooks = vi.fn();
const queued: { ids: string[]; deliveryId: string; body: string }[] = [];
const recorded: { id: string; status: number; error: string | null; disable?: boolean }[] = [];
vi.mock('@lps/db', () => ({
  planAgentWebhook: (...args: unknown[]) => plan(...args),
  activeWebhooks: async () => hooks(),
  getWebhook: async (_db: unknown, _ws: string, id: string) => (hooks() as { id: string }[]).find((h) => h.id === id) ?? null,
  queueWebhookDeliveries: async (_db: unknown, list: { id: string }[], deliveryId: string, body: string) => void queued.push({ ids: list.map((h) => h.id), deliveryId, body }),
  recordWebhookDelivery: async (_db: unknown, _ws: string, id: string, r: { status: number; error: string | null; disable?: boolean }) => void recorded.push({ id, ...r }),
  requireWorkspace: () => 'ws',
}));

import { webhookDeliveryJob, webhookMessageJob } from '../src/jobs/webhooks';
import { JobFailure, Reschedule } from '../src/jobs/types';

const SECRET = 'segredo-de-teste-123';
const HOOK = { id: 'h1', name: 'OpenBot', url: 'https://signal.test/v1/webhooks/x', secret: SECRET, active: true };
const event = { type: 'mensagem_recebida', occurredAt: '2026-12-18T14:03:22.000Z', data: { contact_id: 'c1' } };
const send = { action: 'enviar', deliveryId: 'msg_m1', messageId: 'm1', messageAt: event.occurredAt, event };

/** Banco falso: guarda o payload que o job grava. */
function fakeDb() {
  const saved: Record<string, string>[] = [];
  const db = { from: () => ({ update: (row: { payload: Record<string, string> }) => ({ eq: async () => (saved.push(row.payload), { error: null }) }) }) };
  return { db: db as unknown as Db, saved };
}
const job = (payload: Record<string, string>) => ({ id: 'j1', type: 'x', workspace_id: 'ws', attempts: 1, dedupe_key: 'k', payload }) as Job;
const delivery = (extra: Record<string, string> = {}) => job({ webhook_id: 'h1', delivery_id: 'msg_m1', body: JSON.stringify(event), tries: '0', ...extra });

let requests: { url: string; headers: Record<string, string>; body: string }[];
function respond(...statuses: number[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
    requests.push({ url, headers: init.headers, body: init.body });
    return new Response(null, { status: statuses.shift() ?? 202 });
  }));
}

beforeEach(() => {
  requests = [];
  queued.length = 0;
  recorded.length = 0;
  plan.mockReset();
  hooks.mockReset().mockReturnValue([HOOK]);
});
afterEach(() => vi.unstubAllGlobals());

describe('webhookMessageJob', () => {
  it('rajada ainda chegando: reagenda pela espera que falta', async () => {
    plan.mockResolvedValueOnce({ action: 'esperar', waitMs: 12_000 });
    const err = await webhookMessageJob(fakeDb().db, job({ contact_id: 'c1' })).catch((e) => e);
    expect((err as Reschedule).delayMinutes).toBeCloseTo(0.2);
    expect(queued).toHaveLength(0);
  });

  it('cria uma entrega por webhook ativo com o evento da última mensagem', async () => {
    hooks.mockReturnValue([HOOK, { ...HOOK, id: 'h2' }]);
    plan.mockResolvedValueOnce(send).mockResolvedValueOnce({ action: 'pular', reason: 'já avisado' });
    await webhookMessageJob(fakeDb().db, job({ contact_id: 'c1' }));
    expect(queued).toEqual([{ ids: ['h1', 'h2'], deliveryId: 'msg_m1', body: JSON.stringify(event) }]);
  });

  it('chegou mensagem nova enquanto isso: o mesmo job avisa de novo depois da espera', async () => {
    plan.mockResolvedValueOnce(send).mockResolvedValueOnce({ action: 'esperar', waitMs: 20_000 });
    const { db, saved } = fakeDb();
    const err = await webhookMessageJob(db, job({ contact_id: 'c1' })).catch((e) => e);
    expect(err).toBeInstanceOf(Reschedule);
    expect(saved.at(-1)).toEqual({ contact_id: 'c1', delivered: 'm1' });
  });
});

describe('webhookDeliveryJob', () => {
  it('POST assinado (HMAC de timestamp.delivery-id.corpo), cabeçalhos sharken e openbot, 202 encerra', async () => {
    respond(202);
    await webhookDeliveryJob(fakeDb().db, delivery());
    const [{ url, headers, body }] = requests as [{ url: string; headers: Record<string, string>; body: string }];
    expect(url).toBe(HOOK.url);
    expect(JSON.parse(body)).toEqual(event);
    const ts = headers['x-openbot-timestamp']!;
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(5);
    const expected = `sha256=${createHmac('sha256', SECRET).update(`${ts}.msg_m1.${body}`).digest('hex')}`;
    expect(headers['x-openbot-signature']).toBe(expected);
    expect(headers['x-sharken-signature']).toBe(expected);
    expect(headers['x-openbot-delivery-id']).toBe('msg_m1');
    expect(JSON.stringify(headers)).not.toContain(SECRET);
    expect(recorded).toEqual([{ id: 'h1', status: 202, error: null }]);
  });

  it('503: reenvia com o mesmo delivery-id e corpo, backoff 30 s → 2 min', async () => {
    respond(503, 503, 202);
    const { db, saved } = fakeDb();
    expect(((await webhookDeliveryJob(db, delivery()).catch((e) => e)) as Reschedule).delayMinutes).toBe(0.5);
    expect(saved.at(-1)).toMatchObject({ delivery_id: 'msg_m1', tries: '1' });
    expect(((await webhookDeliveryJob(db, job(saved.at(-1)!)).catch((e) => e)) as Reschedule).delayMinutes).toBe(2);
    await webhookDeliveryJob(db, job(saved.at(-1)!));
    expect(new Set(requests.map((r) => r.headers['x-openbot-delivery-id']))).toEqual(new Set(['msg_m1']));
    expect(new Set(requests.map((r) => r.body)).size).toBe(1);
  });

  it('desiste depois de 5 reenvios', async () => {
    respond(503);
    expect(await webhookDeliveryJob(fakeDb().db, delivery({ tries: '5' })).catch((e) => e)).toBeInstanceOf(JobFailure);
  });

  it('400, 401 e 413 não reenviam; 404 desliga o webhook', async () => {
    for (const status of [400, 401, 413]) {
      respond(status);
      expect(await webhookDeliveryJob(fakeDb().db, delivery()).catch((e) => e)).toBeInstanceOf(JobFailure);
    }
    respond(404);
    expect(await webhookDeliveryJob(fakeDb().db, delivery()).catch((e) => e)).toBeInstanceOf(JobFailure);
    expect(recorded.at(-1)).toMatchObject({ status: 404, disable: true });
  });

  it('webhook apagado ou desligado: não envia', async () => {
    hooks.mockReturnValue([{ ...HOOK, active: false }]);
    respond(202);
    await webhookDeliveryJob(fakeDb().db, delivery());
    expect(requests).toHaveLength(0);
  });
});
