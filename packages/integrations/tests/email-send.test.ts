import { getEmail, scopeDb, type Db } from '@lps/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { migratedDb } from '../../db/tests/migrated-db';
import { sendLeadEmail } from '../src/zoho-mail';

let pg: Awaited<ReturnType<typeof migratedDb>>['pg'];
let admin: Db;
let db: Db;
let ws: string;
const lead = { id: '', stage: 'crm' as const };
const calls: { kind: 'send' | 'reply'; id?: string; to: string[]; subject: string; html: string }[] = [];
const mailbox = () => ({
  send: async (m: { to: string[]; subject: string; html: string }) => (calls.push({ kind: 'send', ...m }), { messageId: '900000000000000001' }),
  reply: async (id: string, m: { to: string[]; subject: string; html: string }) => (calls.push({ kind: 'reply', id, ...m }), null),
});
const deps = () => ({ admin, mailbox, appUrl: 'https://admin.test' });
const input = (extra = {}) => ({ lead, to: 'Contato@PadariaX.com.br', subject: 'Uma página', body: 'Veja: https://pages.test/abc\n\nAbraço', track: true, replyTo: null, by: null, ...extra });

beforeAll(async () => {
  ({ pg, db: admin } = await migratedDb());
  ws = ((await pg.query(`select id from workspaces where slug = 'sharken'`)).rows[0] as { id: string }).id;
  db = scopeDb(admin, ws);
  lead.id = ((await pg.query(`insert into leads (place_id, name, stage, email) values ('p1', 'Padaria X', 'crm', 'contato@padariax.com.br') returning id`)).rows[0] as { id: string }).id;
});

describe('envio de email pelo painel', () => {
  it('sem caixa conectada, não envia', async () => {
    expect(await sendLeadEmail(db, ws, input(), deps())).toEqual({ error: 'Conecte o email em Configurações › Email.' });
  });

  it('envia com o link rastreado e guarda o id do Zoho', async () => {
    await pg.query(`insert into workspace_email (workspace_id, email_address, account_id, accounts_server, mail_base, refresh_token) values ($1, 'eu@sharken.com.br', 'a', 'https://accounts.zoho.com', 'https://mail.zoho.com', 'r')`, [ws]);
    const out = await sendLeadEmail(db, ws, input(), deps());
    expect(out.error).toBeUndefined();
    const { rows: links } = await pg.query<{ id: string; url: string }>(`select id, url from email_links`);
    expect(links.map((l) => l.url)).toEqual(['https://pages.test/abc']);
    expect(calls[0]).toMatchObject({ kind: 'send', to: ['contato@padariax.com.br'], subject: 'Uma página' });
    expect(calls[0]!.html).toContain(`href="https://admin.test/api/e/${links[0]!.id}"`);
    const row = await getEmail(db, out.id!);
    expect(row).toMatchObject({ status: 'enviado', sent_from: 'painel', tracked: true, external_id: '900000000000000001', to_addresses: ['contato@padariax.com.br'] });
  });

  it('sem rastrear, o link vai direto', async () => {
    await sendLeadEmail(db, ws, input({ track: false }), deps());
    expect(calls.at(-1)!.html).toContain('href="https://pages.test/abc"');
  });

  it('link do material (/api/m/) não passa de novo pelo rastreio do email', async () => {
    const material = 'https://admin.test/api/m/11111111-1111-4111-8111-111111111111';
    const out = await sendLeadEmail(db, ws, input({ body: `Página: ${material}` }), deps());
    const { rows } = await pg.query(`select 1 from email_links where email_id = $1`, [out.id]);
    expect(rows).toHaveLength(0);
    expect(calls.at(-1)!.html).toContain(`href="${material}"`);
  });

  it('responde pelo email recebido', async () => {
    const { rows } = await pg.query<{ id: string }>(
      `insert into emails (workspace_id, lead_id, direction, status, from_address, subject, external_id, thread_id) values ($1, $2, 'entrada', 'recebido', 'contato@padariax.com.br', 'Re: Uma página', 'in-1', 'th-9') returning id`, [ws, lead.id]);
    const replyTo = await getEmail(db, rows[0]!.id);
    const out = await sendLeadEmail(db, ws, input({ replyTo, subject: 'Re: Uma página' }), deps());
    expect(calls.at(-1)).toMatchObject({ kind: 'reply', id: 'in-1' });
    expect(await getEmail(db, out.id!)).toMatchObject({ reply_to_id: rows[0]!.id, thread_id: 'th-9' });
  });

  it('não envia para quem pediu para parar nem para lead em não contatar', async () => {
    await pg.query(`insert into do_not_contact (email, reason) values ('parou@x.com', 'pediu para não receber mensagens')`);
    expect((await sendLeadEmail(db, ws, input({ to: 'Parou@X.com' }), deps())).error).toMatch(/pediu para não receber/);
    expect((await sendLeadEmail(db, ws, input({ lead: { id: lead.id, stage: 'nao_contatar' } }), deps())).error).toMatch(/não contatar/);
  });

  it('email enviado leva a entrada do lead para Tentando contato; com erro, não', async () => {
    const entryOf = async (id: string) => (await pg.query<{ stage: string }>(`select stage from pipeline_entries where lead_id = $1`, [id])).rows[0]?.stage ?? null;
    const mkLead = async (place: string) => ((await pg.query(`insert into leads (place_id, name, stage) values ($1, 'Pet', 'crm') returning id`, [place])).rows[0] as { id: string }).id;
    const sent = await mkLead('p-env-1');
    await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) values ($1, $2, 'novo_lead')`, [ws, sent]);
    const fresh = () => ({ send: async () => ({ messageId: '900000000000000077' }), reply: async () => null });
    expect((await sendLeadEmail(db, ws, input({ lead: { id: sent, stage: 'crm' } }), { ...deps(), mailbox: fresh })).error).toBeUndefined();
    expect(await entryOf(sent)).toBe('tentando_contato');

    const failed = await mkLead('p-env-2');
    await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) values ($1, $2, 'novo_lead')`, [ws, failed]);
    const broken = () => ({ send: async () => { throw new Error('fora'); }, reply: async () => null });
    await sendLeadEmail(db, ws, input({ lead: { id: failed, stage: 'crm' } }), { ...deps(), mailbox: broken });
    expect(await entryOf(failed)).toBe('novo_lead');
  });

  it('falha do Zoho fica no email', async () => {
    const broken = () => ({ send: async () => { throw new Error('Zoho Mail: limite de envio atingido'); }, reply: async () => null });
    const out = await sendLeadEmail(db, ws, input(), { ...deps(), mailbox: broken });
    expect(out.error).toBe('Zoho Mail: limite de envio atingido');
    expect(await getEmail(db, out.id!)).toMatchObject({ status: 'erro', error: 'Zoho Mail: limite de envio atingido' });
  });
});
