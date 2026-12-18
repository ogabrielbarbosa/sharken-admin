import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AgentChatError, sendAgentMessage, updateAgentChat } from '../src/agent-chat';
import { AGENT_WEBHOOK_JOB, planAgentWebhook, queueAgentWebhook } from '../src/agent-webhook';
import { getContact } from '../src/contacts';
import { listMessages } from '../src/messages';
import { getEntry } from '../src/pipeline-entries';
import { scopeDb } from '../src/scope';
import { migratedDb } from './migrated-db';

type Pg = Awaited<ReturnType<typeof migratedDb>>['pg'];
let pg: Pg;
let db: ReturnType<typeof scopeDb>;
let ws: string;
let n = 0;
const now = new Date('2026-12-18T14:00:00Z');
const sender = { id: '00000000-0000-4000-8000-000000000001', email: 'dono@exemplo.com' };

const provider = () => {
  const calls: { typingMs?: number; quoted?: unknown }[] = [];
  return { calls, sendText: async (i: { typingMs?: number; quoted?: unknown }) => (calls.push(i), { externalId: `ext-${++n}` }) };
};

const id = async (sql: string, params: unknown[] = []) => ((await pg.query(sql, params)).rows[0] as { id: string }).id;

/** Conversa já em andamento (o lead respondeu), para o limite de follow-up não atrapalhar. */
async function chat(opts: { lead?: boolean; batch?: boolean; status?: string } = {}) {
  const leadId = opts.lead === false ? null : await id(`insert into leads (workspace_id, place_id, name, stage) values ($1, $2, 'Clínica', 'crm') returning id`, [ws, `p-ia-${++n}`]);
  const batchId = opts.batch ? await id(`insert into batches (workspace_id, location, location_key, business_type, quantity, criteria) values ($1, 'Rio', 'rio', 'dentista', 10, '{}') returning id`, [ws]) : null;
  return id(
    `insert into contacts (workspace_id, name, phone_e164, origin, status, lead_id, batch_id, responded_at, first_contact_at)
     values ($1, 'Ana', $2, 'manual', $3, $4, $5, now(), now()) returning id`,
    [ws, `+55219${String(80000000 + ++n)}`, opts.status ?? 'em_conversa', leadId, batchId],
  );
}

const send = (contactId: string, p = provider(), key = `k-${++n}`, at = now) =>
  sendAgentMessage(db, p, { contactId, text: 'Oi, tudo bem?', idempotencyKey: key, sender, typingMs: 3000 }, at);

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return null;
  } catch (e) {
    return e instanceof AgentChatError ? { code: e.code, retry: e.retryAfterS, message: e.message } : { code: 'outro', message: (e as Error).message };
  }
};

beforeAll(async () => {
  ({ pg } = await migratedDb());
  ws = await id(`select id from workspaces where slug = 'sharken'`);
  db = scopeDb((await import('./fake-db')).fakeDb(pg), ws);
});

afterEach(() => vi.unstubAllEnvs());

describe('enviar_mensagem (sendAgentMessage)', () => {
  it('envia numa conversa com lead, marcada como IA, com "digitando..."', async () => {
    const c = await chat();
    const p = provider();
    const { message, repeated } = await send(c, p);
    expect(repeated).toBe(false);
    expect(message).toMatchObject({ status: 'enviada', direction: 'saida', sent_from: 'painel', sent_by_agent: true, sent_by: sender.id });
    expect(p.calls[0]!.typingMs).toBe(3000);
  });

  it('conversa só com batch também vale', async () => {
    const c = await chat({ lead: false, batch: true });
    expect((await send(c)).message.sent_by_agent).toBe(true);
  });

  it('recusa conversa sem lead e sem batch, sem enviar', async () => {
    const c = await chat({ lead: false });
    const p = provider();
    expect(await code(send(c, p))).toMatchObject({ code: 'sem_lead' });
    expect(p.calls).toHaveLength(0);
    expect(await listMessages(db, c)).toHaveLength(0);
  });

  it('recusa Não contatar e Perdido', async () => {
    expect(await code(send(await chat({ status: 'nao_contatar' })))).toMatchObject({ code: 'bloqueado' });
    expect(await code(send(await chat({ status: 'perdido' })))).toMatchObject({ code: 'bloqueado' });
  });

  it('mesma idempotency_key não envia de novo e devolve o primeiro envio', async () => {
    const c = await chat();
    const p = provider();
    const first = await send(c, p, 'chave-1');
    const again = await send(c, p, 'chave-1', new Date(now.getTime() + 60_000));
    expect(again).toMatchObject({ repeated: true, message: { id: first.message.id } });
    expect(p.calls).toHaveLength(1);
    expect(await listMessages(db, c)).toHaveLength(1);
    expect(await code(send(await chat(), p, 'chave-1'))).toMatchObject({ code: 'chave_repetida' });
  });

  it('1 mensagem a cada 20 s por conversa', async () => {
    const c = await chat();
    await send(c, provider(), undefined, now);
    expect(await code(send(c, provider(), undefined, new Date(now.getTime() + 5_000)))).toMatchObject({ code: 'rate_limited', retry: 15 });
    expect((await send(c, provider(), undefined, new Date(now.getTime() + 21_000))).message.status).toBe('enviada');
  });

  it('30 por hora no workspace', async () => {
    const later = new Date(now.getTime() + 5 * 3_600_000);
    const filler = await chat();
    for (let i = 0; i < 30; i++) {
      await pg.query(
        `insert into messages (workspace_id, contact_id, direction, sent_from, kind, body, status, sent_by_agent, at) values ($1, $2, 'saida', 'painel', 'texto', 'x', 'enviada', true, $3)`,
        [ws, filler, new Date(later.getTime() - 3_000_000 + i * 1000).toISOString()],
      );
    }
    const err = await code(send(await chat(), provider(), undefined, later));
    expect(err).toMatchObject({ code: 'rate_limited' });
    expect(err!.retry).toBe(600);
  });

  it('cita a mensagem do lead pelo id do Sharken', async () => {
    const c = await chat();
    const quoted = await id(
      `insert into messages (workspace_id, contact_id, direction, kind, body, status, external_id, at) values ($1, $2, 'entrada', 'texto', 'quanto custa?', 'recebida', $3, now()) returning id`,
      [ws, c, `in-${++n}`],
    );
    const p = provider();
    await sendAgentMessage(db, p, { contactId: c, text: 'Já te passo', idempotencyKey: `q-${++n}`, replyToId: quoted, sender }, new Date(now.getTime() + 10 * 3_600_000));
    expect(p.calls[0]!.quoted).toMatchObject({ fromMe: false, text: 'quanto custa?' });
  });
});

describe('atualizar_atendimento (updateAgentChat)', () => {
  it('muda status, etapa da Comercial, follow-up e grava nota da IA', async () => {
    const c = await chat();
    const contact = (await getContact(db, c))!;
    const after = await updateAgentChat(db, c, { status: 'follow_up', etapa: 'qualificado', followUpAt: '2026-12-20T12:00:00Z', nota: 'Quer orçamento' }, sender);
    expect(after.status).toBe('follow_up');
    expect(new Date(after.follow_up_at!).toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect((await getEntry(db, contact.lead_id!))!.stage).toBe('qualificado');
    const notes = (await listMessages(db, c)).filter((m) => m.direction === 'nota');
    expect(notes).toMatchObject([{ body: 'Quer orçamento', sent_by_agent: true, sent_by: sender.id }]);
    const cleared = await updateAgentChat(db, c, { followUpAt: null }, sender);
    expect(cleared.follow_up_at).toBeNull();
  });

  it('muda o estado do atendimento', async () => {
    const c = await chat();
    expect((await updateAgentChat(db, c, { estado: 'fechado' }, sender)).chat_state).toBe('fechado');
    expect((await updateAgentChat(db, c, { estado: 'pendente' }, sender)).chat_state).toBe('pendente');
  });

  it('recusa conversa sem lead/batch, "fechado" no status e etapa sem lead', async () => {
    expect(await code(updateAgentChat(db, await chat({ lead: false }), { nota: 'x' }, sender))).toMatchObject({ code: 'sem_lead' });
    expect(await code(updateAgentChat(db, await chat(), { status: 'fechado' }, sender))).toMatchObject({ code: 'invalido' });
    expect(await code(updateAgentChat(db, await chat({ lead: false, batch: true }), { etapa: 'qualificado' }, sender))).toMatchObject({ code: 'invalido' });
  });
});

describe('webhook de mensagem recebida', () => {
  const inbound = async (contactId: string, createdAt: Date, kind = 'texto', body: string | null = 'oi') => id(
    `insert into messages (workspace_id, contact_id, direction, kind, body, status, external_id, at, created_at) values ($1, $2, 'entrada', $3, $4, 'recebida', $5, $6, $6) returning id`,
    [ws, contactId, kind, body, `w-${++n}`, createdAt.toISOString()],
  );
  const env = { OPENBOT_WEBHOOK_URL: 'https://exemplo.test/hook', OPENBOT_WEBHOOK_WORKSPACES: 'sharken' };

  it('espera 20 s sem mensagem nova e manda a última', async () => {
    const c = await chat();
    const t0 = new Date('2026-12-19T10:00:00Z');
    await inbound(c, t0);
    const last = await inbound(c, new Date(t0.getTime() + 5_000), 'audio', null);
    expect(await planAgentWebhook(db, c, new Date(t0.getTime() + 15_000), null, env)).toEqual({ action: 'esperar', waitMs: 10_000 });
    const plan = await planAgentWebhook(db, c, new Date(t0.getTime() + 26_000), null, env);
    expect(plan).toMatchObject({ action: 'enviar', deliveryId: `msg_${last}`, messageId: last });
    if (plan.action !== 'enviar') return;
    expect(plan.event).toMatchObject({
      type: 'mensagem_recebida',
      data: { workspace: 'sharken', contact_id: c, status: 'em_conversa', mensagem: { id: last, tipo: 'audio', texto: null } },
    });
    expect(plan.event.data.telefone).toMatch(/^\d+$/);
    expect(await planAgentWebhook(db, c, new Date(t0.getTime() + 26_000), last, env)).toMatchObject({ action: 'pular', reason: 'já avisado' });
  });

  it('não avisa conversa pessoal, Não contatar nem workspace fora da lista', async () => {
    const at = new Date('2026-12-19T11:00:00Z');
    const later = new Date(at.getTime() + 60_000);
    const personal = await chat({ lead: false });
    await inbound(personal, at);
    expect(await planAgentWebhook(db, personal, later, null, env)).toMatchObject({ action: 'pular' });
    const blocked = await chat({ status: 'nao_contatar' });
    await inbound(blocked, at);
    expect(await planAgentWebhook(db, blocked, later, null, env)).toMatchObject({ action: 'pular' });
    const c = await chat();
    await inbound(c, at);
    expect(await planAgentWebhook(db, c, later, null, { ...env, OPENBOT_WEBHOOK_WORKSPACES: 'primo' })).toMatchObject({ action: 'pular' });
  });

  it('a rajada cai num job só; sem configuração não enfileira', async () => {
    const c = (await getContact(db, await chat()))!;
    await queueAgentWebhook(db, c, now);
    const count = async () => Number((await pg.query<{ n: string }>(`select count(*) n from jobs where type = $1 and payload->>'contact_id' = $2`, [AGENT_WEBHOOK_JOB, c.id])).rows[0]!.n);
    expect(await count()).toBe(0);
    vi.stubEnv('OPENBOT_WEBHOOK_URL', env.OPENBOT_WEBHOOK_URL);
    vi.stubEnv('OPENBOT_WEBHOOK_WORKSPACES', 'sharken');
    await queueAgentWebhook(db, c, now);
    expect(await count()).toBe(0); // sem o segredo, nada
    vi.stubEnv('OPENBOT_WEBHOOK_SECRET', 'x');
    await queueAgentWebhook(db, c, now);
    await queueAgentWebhook(db, c, now);
    expect(await count()).toBe(1);
    const personal = (await getContact(db, await chat({ lead: false })))!;
    await queueAgentWebhook(db, personal, now);
    expect(Number((await pg.query<{ n: string }>(`select count(*) n from jobs where payload->>'contact_id' = $1`, [personal.id])).rows[0]!.n)).toBe(0);
  });
});
