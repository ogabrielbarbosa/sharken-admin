import { beforeAll, describe, expect, it } from 'vitest';
import { addToDoNotContact, getContactContext } from '../src/contact';
import { insertEmail, insertEmailLinks, isEmailBlocked, leadsByEmails, listDueActions, setNextAction } from '../src/emails';
import { scopeDb } from '../src/scope';
import { migratedDb } from './migrated-db';

let pg: Awaited<ReturnType<typeof migratedDb>>['pg'];
let db: ReturnType<typeof scopeDb>;
let leadId: string;

beforeAll(async () => {
  const m = await migratedDb();
  pg = m.pg;
  const ws = ((await pg.query(`select id from workspaces where slug = 'sharken'`)).rows[0] as { id: string }).id;
  db = scopeDb(m.db, ws);
  leadId = ((await pg.query(`insert into leads (place_id, name, stage, email) values ('e1', 'Padaria X', 'crm', ' Contato@PadariaX.com.br ') returning id`)).rows[0] as { id: string }).id;
});

describe('email do lead', () => {
  it('acha o lead pelo e-mail sem diferenciar maiúsculas', async () => {
    expect((await leadsByEmails(db, ['"Dono" <CONTATO@padariax.com.br>'])).map((l) => l.id)).toEqual([leadId]);
    expect(await leadsByEmails(db, ['outro@x.com'])).toEqual([]);
  });

  it('conta o clique no link e no email', async () => {
    const email = await insertEmail(db, { lead_id: leadId, direction: 'saida', status: 'enviado', tracked: true });
    const [link] = await insertEmailLinks(db, email.id, ['https://pages.test/a']);
    const url = await pg.query<{ url: string }>(`select email_link_click($1, true) as url`, [link!.id]);
    await pg.query(`select email_link_click($1, false)`, [link!.id]);
    expect(url.rows[0]!.url).toBe('https://pages.test/a');
    const { rows } = await pg.query<{ click_count: number; first_clicked_at: string | null }>(`select click_count, first_clicked_at from emails where id = $1`, [email.id]);
    expect(rows[0]!.click_count).toBe(1);
    expect(rows[0]!.first_clicked_at).not.toBeNull();
  });

  it('marca e conclui o retorno, com evento', async () => {
    await setNextAction(db, leadId, new Date('2026-12-01T12:00:00Z'), ' ligar ', null);
    expect((await listDueActions(db, new Date('2026-12-02T00:00:00Z'))).map((l) => [l.id, l.next_action_note])).toEqual([[leadId, 'ligar']]);
    expect(await listDueActions(db, new Date('2026-11-30T00:00:00Z'))).toEqual([]);
    await setNextAction(db, leadId, null, null, null);
    expect(await listDueActions(db, new Date('2027-01-01T00:00:00Z'))).toEqual([]);
    const { rows } = await pg.query<{ type: string }>(`select type from events where lead_id = $1 order by created_at`, [leadId]);
    expect(rows.map((r) => r.type)).toEqual(['retorno_marcado', 'retorno_concluido']);
  });

  it('não contatar por e-mail vale também para o WhatsApp do mesmo negócio', async () => {
    await addToDoNotContact(db, { phone_e164: null, place_id: null, email: 'Contato@PadariaX.com.br', reason: 'teste' });
    expect(await isEmailBlocked(db, 'contato@padariax.com.br')).toBe(true);
    expect((await getContactContext(db, { id: 'outro', phone_e164: null, place_id: null, email: 'contato@padariax.com.br' })).blocked).toBe(true);
  });
});
