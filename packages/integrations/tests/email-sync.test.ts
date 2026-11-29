import { scopeDb, type Db } from '@lps/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { migratedDb } from '../../db/tests/migrated-db';
import { syncMailbox, type MailboxReader, type ZohoMessage } from '../src/zoho-mail';

let pg: Awaited<ReturnType<typeof migratedDb>>['pg'];
let admin: Db;
let db: Db;
let ws: string;
let leadId: string;

const INBOX = 'f-inbox';
const SENT = 'f-sent';
const t0 = Date.now() - 3_600_000;

function fakeMailbox(folders: Record<string, ZohoMessage[]>, contents: Record<string, string>): MailboxReader {
  return {
    address: 'eu@sharken.com.br',
    // Como o Zoho: do mais novo para o mais antigo.
    list: async (folderId, start, limit) => [...(folders[folderId] ?? [])].sort((a, b) => Number(b.receivedTime) - Number(a.receivedTime)).slice(start - 1, start - 1 + limit),
    content: async (_folder, id) => contents[id] ?? '',
  };
}

async function connection() {
  const { rows } = await pg.query(`select * from workspace_email where workspace_id = $1`, [ws]);
  return rows[0] as Parameters<typeof syncMailbox>[0];
}
async function emails() {
  const { rows } = await pg.query<{ direction: string; status: string; sent_from: string | null; subject: string; stop_hint: boolean; external_id: string | null; lead_id: string; summary: string }>(
    `select direction, status, sent_from, subject, stop_hint, external_id, lead_id, summary from emails order by at`);
  return rows;
}

beforeAll(async () => {
  ({ pg, db: admin } = await migratedDb());
  ws = ((await pg.query(`select id from workspaces where slug = 'sharken'`)).rows[0] as { id: string }).id;
  db = scopeDb(admin, ws);
  leadId = ((await pg.query(`insert into leads (place_id, name, stage, email) values ('p1', 'Padaria X', 'crm', 'Contato@PadariaX.com.br') returning id`)).rows[0] as { id: string }).id;
  await pg.query(
    `insert into workspace_email (workspace_id, email_address, account_id, accounts_server, mail_base, refresh_token, inbox_folder_id, sent_folder_id, sync_cursor)
     values ($1, 'eu@sharken.com.br', 'acc', 'https://accounts.zoho.com', 'https://mail.zoho.com', 'r', $2, $3, $4)`,
    [ws, INBOX, SENT, JSON.stringify({ [INBOX]: t0, [SENT]: t0 })],
  );
  // Enviado pelo painel há pouco, ainda sem o id do Zoho.
  await db.from('emails').insert({
    lead_id: leadId, direction: 'saida', sent_from: 'painel', status: 'enviado', from_address: 'eu@sharken.com.br', to_addresses: ['contato@padariax.com.br'],
    subject: 'Uma página para a Padaria X', at: new Date(t0 + 60_000).toISOString(),
  });
  await db.from('emails').insert({
    lead_id: leadId, direction: 'saida', sent_from: 'painel', status: 'enviado', from_address: 'eu@sharken.com.br', to_addresses: ['errado@padariax.com.br'],
    subject: 'Outro endereço', external_id: 'old-1', at: new Date(t0 + 30_000).toISOString(),
  });
});

describe('sincronização do email', () => {
  it('guarda só os emails de leads, liga o envio do painel, segue a conversa e marca devolução e pedido para parar', async () => {
    const mailbox = fakeMailbox(
      {
        [SENT]: [
          { messageId: 's1', threadId: 'th1', fromAddress: 'eu@sharken.com.br', toAddress: '&lt;contato@padariax.com.br&gt;', subject: 'Uma página para a Padaria X', receivedTime: String(t0 + 61_000) },
          { messageId: 's2', fromAddress: 'eu@sharken.com.br', toAddress: 'amigo@gmail.com', subject: 'Pessoal', receivedTime: String(t0 + 62_000) },
          { messageId: 's3', fromAddress: 'eu@sharken.com.br', toAddress: '"Padaria" <contato@padariax.com.br>', subject: 'Direto do Zoho', receivedTime: String(t0 + 63_000) },
          { messageId: 's0', fromAddress: 'eu@sharken.com.br', toAddress: 'contato@padariax.com.br', subject: 'Antigo', receivedTime: String(t0 - 1000) },
        ],
        [INBOX]: [
          { messageId: 'i1', threadId: 'th1', fromAddress: 'dono@gmail.com', subject: 'Re: Uma página para a Padaria X', receivedTime: String(t0 + 120_000) },
          { messageId: 'i2', fromAddress: 'spam@loja.com', subject: 'Promoção', receivedTime: String(t0 + 130_000) },
          { messageId: 'i3', fromAddress: 'mailer-daemon@mail.zoho.com', subject: 'Undelivered', summary: 'Delivery to errado@padariax.com.br failed', receivedTime: String(t0 + 140_000) },
          { messageId: 'i4', fromAddress: 'contato@padariax.com.br', subject: 'Re: Direto do Zoho', receivedTime: String(t0 + 150_000) },
        ],
      },
      {
        i1: '<p>Gostei, me liga amanhã.</p>',
        i4: '<p>Por favor, pode parar de mandar.</p><div>Em seg., 1 de dez., Gabriel escreveu:</div><blockquote>&gt; é só responder</blockquote>',
        s3: '<p>Segue o link</p>',
      },
    );
    await syncMailbox(await connection(), admin, mailbox);

    const rows = await emails();
    expect(rows.map((r) => [r.direction, r.status, r.sent_from, r.subject])).toEqual([
      ['saida', 'devolvido', 'painel', 'Outro endereço'],
      ['saida', 'enviado', 'painel', 'Uma página para a Padaria X'],
      ['saida', 'enviado', 'zoho', 'Direto do Zoho'],
      ['entrada', 'recebido', null, 'Re: Uma página para a Padaria X'],
      ['entrada', 'recebido', null, 'Re: Direto do Zoho'],
    ]);
    expect(rows.every((r) => r.lead_id === leadId)).toBe(true);
    expect(rows[1]!.external_id).toBe('s1');
    expect(rows[3]!.summary).toBe('Gostei, me liga amanhã.');
    expect(rows.map((r) => r.stop_hint)).toEqual([false, false, false, false, true]);

    const conn = await connection();
    expect(conn.sync_error).toBeNull();
    expect(conn.sync_cursor[INBOX]).toBe(t0 + 150_000);
    const { rows: events } = await pg.query<{ type: string }>(`select type from events where lead_id = $1`, [leadId]);
    expect(events.map((e) => e.type)).toContain('email_devolvido');

    // Outra leitura com os mesmos emails não repete nada, nem com o cursor zerado.
    await syncMailbox(await connection(), admin, mailbox);
    await pg.query(`update workspace_email set sync_cursor = $1`, [JSON.stringify({ [INBOX]: t0, [SENT]: t0 })]);
    await syncMailbox(await connection(), admin, mailbox);
    expect(await emails()).toHaveLength(5);
  });

  it('email recebido de lead leva a entrada para Em conversa; enviado pelo Zoho não mexe', async () => {
    const mkLead = async (place: string, email: string) => ((await pg.query(`insert into leads (place_id, name, stage, email) values ($1, 'Pet', 'crm', $2) returning id`, [place, email])).rows[0] as { id: string }).id;
    const replied = await mkLead('p-sync-1', 'dono@pet.com');
    const onlySent = await mkLead('p-sync-2', 'outro@pet.com');
    for (const id of [replied, onlySent]) await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) values ($1, $2, 'tentando_contato')`, [ws, id]);
    const mailbox = fakeMailbox(
      {
        [SENT]: [{ messageId: 's9', fromAddress: 'eu@sharken.com.br', toAddress: 'outro@pet.com', subject: 'Oi', receivedTime: String(t0 + 200_000) }],
        [INBOX]: [{ messageId: 'i9', fromAddress: 'dono@pet.com', subject: 'Re: Oi', receivedTime: String(t0 + 210_000) }],
      },
      { i9: '<p>Pode parar de mandar.</p>' },
    );
    await syncMailbox(await connection(), admin, mailbox);
    const entryOf = async (id: string) => (await pg.query<{ stage: string }>(`select stage from pipeline_entries where lead_id = $1`, [id])).rows[0]!.stage;
    // Pedido para parar só avisa (stop_hint): quem decide é o Gabriel.
    expect(await entryOf(replied)).toBe('em_conversa');
    expect(await entryOf(onlySent)).toBe('tentando_contato');
    await pg.query(`update workspace_email set sync_cursor = $1`, [JSON.stringify({ [INBOX]: t0, [SENT]: t0 })]);
    await syncMailbox(await connection(), admin, mailbox);
    expect((await pg.query(`select 1 from events where lead_id = $1 and type = 'pipeline_etapa'`, [replied])).rows).toHaveLength(1);
  });

  it('email antigo não reabre uma entrada que ficou perdida depois dele; um mais novo reabre', async () => {
    const mkLead = async (place: string, email: string) => ((await pg.query(`insert into leads (place_id, name, stage, email) values ($1, 'Pet', 'revisar', $2) returning id`, [place, email])).rows[0] as { id: string }).id;
    const old = await mkLead('p-stale-1', 'velho@pet.com');
    const recent = await mkLead('p-stale-2', 'novo@pet.com');
    // Perdidas há 30 minutos (t0 é há 1 hora).
    const lostAt = new Date(Date.now() - 1_800_000).toISOString();
    for (const id of [old, recent]) await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage, lost_reason, stage_changed_at) values ($1, $2, 'perdido', 'Sem verba', $3)`, [ws, id, lostAt]);
    const mailbox = fakeMailbox(
      { [SENT]: [], [INBOX]: [
        { messageId: 'st1', fromAddress: 'velho@pet.com', subject: 'Re: antigo', receivedTime: String(t0 + 300_000) },
        { messageId: 'st2', fromAddress: 'novo@pet.com', subject: 'Re: novo', receivedTime: String(Date.now() - 60_000) },
      ] },
      {},
    );
    await pg.query(`update workspace_email set sync_cursor = $1`, [JSON.stringify({ [INBOX]: t0, [SENT]: t0 })]);
    await syncMailbox(await connection(), admin, mailbox);
    const entryOf = async (id: string) => (await pg.query<{ stage: string }>(`select stage from pipeline_entries where lead_id = $1`, [id])).rows[0]!.stage;
    expect(await entryOf(old)).toBe('perdido');
    expect(await entryOf(recent)).toBe('em_conversa');
  });

  it('grava o erro na conexão quando a caixa falha', async () => {
    const broken: MailboxReader = { address: 'eu@sharken.com.br', list: async () => { throw new Error('Zoho Mail: INVALID_OAUTHTOKEN'); }, content: async () => '' };
    await expect(syncMailbox(await connection(), admin, broken)).rejects.toThrow('INVALID_OAUTHTOKEN');
    expect((await connection()).sync_error).toBe('Zoho Mail: INVALID_OAUTHTOKEN');
  });
});
