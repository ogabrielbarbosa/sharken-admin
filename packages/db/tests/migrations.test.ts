import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { TEST_WORKSPACE_DEFAULTS } from './test-defaults';

const dir = join(import.meta.dirname, '../../../supabase/migrations');
let db: PGlite;
// A conversão da v1 usa etapas que a 0008 já não aceita; esse teste roda no banco até a 0005.
let v1: PGlite;

/** Banco novo com as migrações aplicadas em ordem; `through` limita até o prefixo dado (ex.: '0005'). */
async function migrated(through?: string): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean);
  `);
  for (const file of readdirSync(dir).sort()) {
    if (through && file.slice(0, 4) > through) break;
    await pg.exec(readFileSync(join(dir, file), 'utf8'));
  }
  if (!through) await pg.exec(TEST_WORKSPACE_DEFAULTS);
  return pg;
}

beforeAll(async () => {
  db = await migrated();
  v1 = await migrated('0005');
});

describe('migrações', () => {
  it('cria todas as tabelas com RLS ativo', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='public' and c.relkind='r' order by relname`,
    );
    expect(rows.map((r) => r.relname)).toEqual([
      'apify_runs', 'batch_leads', 'batches', 'calls', 'charges', 'clients', 'contacts', 'contracts', 'do_not_contact', 'email_links', 'emails', 'events',
      'jobs', 'lead_assets', 'lead_duplicate_dismissals', 'leads', 'material_links', 'messages', 'pages', 'pipeline_entries', 'platform_admins', 'quick_replies', 'responsible_events', 'search_terms', 'service_catalog', 'services', 'sites', 'user_profiles', 'videos', 'whatsapp_connection',
      'workspace_apify', 'workspace_billing', 'workspace_email', 'workspace_invites', 'workspace_members', 'workspace_webhooks', 'workspaces',
    ]);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it('cria política restritiva contra escrita por OAuth em toda tabela que authenticated grava', async () => {
    const { rows } = await db.query<{ tablename: string }>(`
      select distinct tablename from pg_policies
      where schemaname = 'public' and 'authenticated' = any(roles) and cmd <> 'SELECT' and permissive = 'PERMISSIVE'
      except
      select tablename from pg_policies
      where policyname like tablename || '_no_oauth_write%' and permissive = 'RESTRICTIVE'`);
    expect(rows).toEqual([]);
  });

  it('a política de OAuth cobre só insert, update e delete', async () => {
    const { rows } = await db.query<{ cmd: string }>(
      `select distinct cmd from pg_policies where policyname like '%\\_no\\_oauth\\_write%'`,
    );
    expect(rows.map((r) => r.cmd).sort()).toEqual(['DELETE', 'INSERT', 'UPDATE']);
  });

  it('recusa etapa desconhecida', async () => {
    await expect(
      db.query(`insert into leads (place_id, name, stage) values ('a', 'x', 'etapa_errada')`),
    ).rejects.toThrow();
  });

  it('entrega cada tarefa uma única vez', async () => {
    await db.query(`insert into jobs (type, payload) values ('analyze_lead', '{}')`);
    const first = await db.query<{ id: string }>(`select * from claim_next_job()`);
    const second = await db.query<{ id: string }>(`select * from claim_next_job()`);
    expect(first.rows).toHaveLength(1);
    expect(second.rows).toHaveLength(0);
  });

  it('não entrega tarefa agendada para o futuro', async () => {
    await db.query(`insert into jobs (type, payload, run_after) values ('x', '{}', now() + interval '5 minutes')`);
    const { rows } = await db.query(`select * from claim_next_job()`);
    expect(rows).toHaveLength(0);
  });

  it('recusa telefone repetido em do_not_contact', async () => {
    await db.query(`insert into do_not_contact (phone_e164) values ('5511987654321')`);
    await expect(db.query(`insert into do_not_contact (phone_e164) values ('5511987654321')`)).rejects.toThrow();
  });

  it('converte leads da v1 em contatos', async () => {
    await v1.query(`insert into leads (place_id, name, phone_e164, stage, contacted_at) values
      ('v1a', 'Aguardando', '5511900000001', 'aguardando', now()),
      ('v1b', 'Conversa', '5511900000002', 'conversa', now())`);
    await v1.query(`select migrate_v1_leads_to_contacts()`);
    const { rows } = await v1.query<{ phone_e164: string; status: string; origin: string }>(
      `select phone_e164, status, origin from contacts where phone_e164 in ('5511900000001','5511900000002') order by phone_e164`,
    );
    expect(rows).toEqual([
      { phone_e164: '5511900000001', status: 'contatado', origin: 'batch' },
      { phone_e164: '5511900000002', status: 'em_conversa', origin: 'batch' },
    ]);
    const leads = await v1.query<{ stage: string }>(`select stage from leads where place_id in ('v1a','v1b')`);
    expect(leads.rows.map((r) => r.stage)).toEqual(['crm', 'crm']);
  });

  it('recusa status de contato desconhecido', async () => {
    await expect(
      db.query(`insert into contacts (name, phone_e164, origin, status) values ('x', '5511900000009', 'manual', 'invalido')`),
    ).rejects.toThrow(/contacts_status_check/);
  });

  it('descarta leads da v1 sem contato e copia os campos dos demais', async () => {
    const batch = await v1.query<{ id: string }>(
      `insert into batches (location, location_key, business_type, quantity, criteria) values ('x', 'x', 'x', 1, '{}') returning id`,
    );
    const batchId = batch.rows[0]!.id;
    await v1.query(
      `insert into leads (place_id, name, phone_e164, stage, batch_id, contacted_at, follow_up_at, responded_at) values
        ('d1', 'Repetido A', '5511900000010', 'aguardando', $1, '2026-01-01T10:00:00Z', '2026-01-03T10:00:00Z', '2026-01-02T10:00:00Z'),
        ('d2', 'Repetido B', '5511900000010', 'aguardando', null, null, null, null),
        ('d3', 'Sem telefone', null, 'conversa', null, null, null, null),
        ('d4', 'Follow-up', '5511900000011', 'follow_up_feito', null, null, null, null),
        ('d5', 'Vendido', '5511900000012', 'vendido', null, null, null, null)`,
      [batchId],
    );
    await v1.query(`select migrate_v1_leads_to_contacts()`);

    const leads = await v1.query<{ place_id: string; stage: string; exit_reason: string | null }>(
      `select place_id, stage, exit_reason from leads where place_id in ('d1','d2','d3','d4','d5') order by place_id`,
    );
    expect(leads.rows).toEqual([
      { place_id: 'd1', stage: 'crm', exit_reason: null },
      { place_id: 'd2', stage: 'descartado', exit_reason: 'migração v2: telefone repetido' },
      { place_id: 'd3', stage: 'descartado', exit_reason: 'migração v2: sem telefone' },
      { place_id: 'd4', stage: 'crm', exit_reason: null },
      { place_id: 'd5', stage: 'vendido', exit_reason: null },
    ]);

    const shared = await v1.query(`select 1 from contacts where phone_e164 = '5511900000010'`);
    expect(shared.rows).toHaveLength(1);

    const contacts = await v1.query<{ phone_e164: string; status: string; follow_ups_without_reply: number }>(
      `select phone_e164, status, follow_ups_without_reply from contacts
       where phone_e164 in ('5511900000011','5511900000012') order by phone_e164`,
    );
    expect(contacts.rows).toEqual([
      { phone_e164: '5511900000011', status: 'follow_up', follow_ups_without_reply: 1 },
      { phone_e164: '5511900000012', status: 'fechado', follow_ups_without_reply: 0 },
    ]);

    const copied = await v1.query<Record<string, string | null>>(
      `select batch_id, first_contact_at::text, follow_up_at::text, responded_at::text, name, lead_id
       from contacts where phone_e164 = '5511900000010'`,
    );
    const lead = await v1.query<{ id: string }>(`select id from leads where place_id = 'd1'`);
    expect(copied.rows[0]).toEqual({
      batch_id: batchId,
      first_contact_at: '2026-01-01 10:00:00+00',
      follow_up_at: '2026-01-03 10:00:00+00',
      responded_at: '2026-01-02 10:00:00+00',
      name: 'Repetido A',
      lead_id: lead.rows[0]!.id,
    });
  });

  it('aceita pagina e video e recusa as etapas removidas', async () => {
    await db.query(`insert into leads (place_id, name, stage) values ('s1', 'x', 'pagina'), ('s2', 'x', 'video')`);
    for (const stage of ['gerando_material', 'revisar_material', 'abordar', 'aguardando', 'follow_up_feito', 'conversa']) {
      await expect(db.query(`insert into leads (place_id, name, stage) values ('bad-${stage}', 'x', '${stage}')`)).rejects.toThrow(/leads_stage_check/);
    }
  });

  it('stage_changed_at muda com a etapa e não com o comentário', async () => {
    const { rows } = await db.query<{ id: string }>(`insert into leads (place_id, name, stage) values ('sc', 'x', 'revisar') returning id`);
    const id = rows[0]!.id;
    const read = async () => (await db.query<{ t: string }>(`select stage_changed_at::text as t from leads where id = $1`, [id])).rows[0]!.t;
    const born = await read();
    await db.query(`select pg_sleep(0.05)`);
    await db.query(`update leads set comment = 'oi' where id = $1`, [id]);
    expect(await read()).toBe(born);
    const before = (await db.query<{ t: string }>(`select clock_timestamp()::text as t`)).rows[0]!.t;
    await db.query(`update leads set stage = 'completar' where id = $1`, [id]);
    const after = (await db.query<{ t: string }>(`select clock_timestamp()::text as t`)).rows[0]!.t;
    const changed = await read();
    expect(changed > born).toBe(true);
    expect(changed >= before.slice(0, 19)).toBe(true);
    expect(changed <= after).toBe(true);
  });

  it('converte leads em material para pagina e cancela a geração automática pendente', async () => {
    const old = await migrated('0007');
    await old.query(`insert into leads (place_id, name, stage) values ('m1', 'x', 'gerando_material'), ('m2', 'x', 'revisar_material'), ('m3', 'x', 'crm')`);
    await old.query(`insert into leads (place_id, name, stage, updated_at) values ('m4', 'x', 'revisar', '2026-01-01T00:00:00Z')`);
    await old.query(`insert into jobs (type, payload, dedupe_key) values
      ('build_page', '{}', 'k1'), ('generate_page', '{}', 'k2'), ('render_video', '{}', 'k3'), ('transcode_video', '{}', 'k4'), ('analyze_lead', '{}', 'k5')`);
    await old.query(`insert into jobs (type, payload, dedupe_key, status) values ('build_page', '{}', 'k6', 'concluido')`);
    await old.exec(readFileSync(join(dir, '0008_pipeline.sql'), 'utf8'));

    const leads = await old.query<{ place_id: string; stage: string }>(`select place_id, stage from leads order by place_id`);
    expect(leads.rows).toEqual([
      { place_id: 'm1', stage: 'pagina' },
      { place_id: 'm2', stage: 'pagina' },
      { place_id: 'm3', stage: 'crm' },
      { place_id: 'm4', stage: 'revisar' },
    ]);
    const kept = await old.query<{ updated_at: string; stage_changed_at: string }>(
      `select updated_at::text, stage_changed_at::text from leads where place_id = 'm4'`,
    );
    expect(kept.rows[0]).toEqual({ updated_at: '2026-01-01 00:00:00+00', stage_changed_at: '2026-01-01 00:00:00+00' });
    const jobs = await old.query<{ dedupe_key: string; status: string; error: string | null }>(`select dedupe_key, status, error from jobs order by dedupe_key`);
    const cancelled = { status: 'erro', error: 'Cancelado: geração automática removida' };
    expect(jobs.rows).toEqual([
      { dedupe_key: 'k1', ...cancelled },
      { dedupe_key: 'k2', ...cancelled },
      { dedupe_key: 'k3', ...cancelled },
      { dedupe_key: 'k4', ...cancelled },
      { dedupe_key: 'k5', status: 'pendente', error: null },
      { dedupe_key: 'k6', status: 'concluido', error: null },
    ]);
  });
  it('0038: preenche pipeline_entries pela regra de legacyStage e conta aberturas do material', async () => {
    const old = await migrated('0037');
    await old.exec(TEST_WORKSPACE_DEFAULTS);
    const seed = async (placeId: string, stage: string, statuses: string[] = []) => {
      const { rows } = await old.query<{ id: string }>(`insert into leads (place_id, name, stage) values ('${placeId}', 'x', '${stage}') returning id`);
      for (const [i, st] of statuses.entries()) {
        await old.query(`insert into contacts (name, phone_e164, origin, status, lead_id) values ('c', '5511900${placeId.slice(1)}${i}0000', 'manual', '${st}', '${rows[0]!.id}')`);
      }
      return rows[0]!.id;
    };
    await seed('b1', 'pagina');
    await seed('b2', 'crm', ['perdido', 'fechado']);
    await seed('b3', 'crm', ['novo']);
    await seed('b4', 'vendido');
    await seed('b5', 'sem_interesse');
    await seed('b6', 'descartado');
    await seed('b7', 'analisando');
    await seed('b8', 'nao_contatar');
    await old.exec(readFileSync(join(dir, '0038_pipeline_comercial.sql'), 'utf8'));

    const { rows } = await old.query<{ place_id: string; stage: string; pipeline: string }>(
      `select l.place_id, e.stage, e.pipeline from pipeline_entries e join leads l on l.id = e.lead_id order by l.place_id`,
    );
    expect(rows).toEqual([
      { place_id: 'b1', stage: 'novo_lead', pipeline: 'comercial' },
      { place_id: 'b2', stage: 'ganho', pipeline: 'comercial' },
      { place_id: 'b3', stage: 'novo_lead', pipeline: 'comercial' },
      { place_id: 'b4', stage: 'ganho', pipeline: 'comercial' },
      { place_id: 'b5', stage: 'perdido', pipeline: 'comercial' },
    ]);

    const lead = await old.query<{ id: string; workspace_id: string }>(`select id, workspace_id from leads where place_id = 'b1'`);
    const { id, workspace_id } = lead.rows[0]!;
    await expect(
      old.query(`insert into pipeline_entries (workspace_id, lead_id, stage) values ('${workspace_id}', '${id}', 'em_conversa')`),
    ).rejects.toThrow(/duplicate key|unique/);

    const link = await old.query<{ id: string }>(
      `insert into material_links (workspace_id, lead_id, kind, url) values ('${workspace_id}', '${id}', 'pagina', 'https://x.test/p') returning id`,
    );
    const lid = link.rows[0]!.id;
    const url = await old.query<{ u: string }>(`select material_link_click('${lid}', true) as u`);
    expect(url.rows[0]!.u).toBe('https://x.test/p');
    await old.query(`select material_link_click('${lid}', true)`);
    await old.query(`select material_link_click('${lid}', false)`);
    const after = await old.query<{ clicks: number }>(`select clicks from material_links where id = '${lid}'`);
    expect(after.rows[0]!.clicks).toBe(2);
    const ev = await old.query<{ data: { kind: string; link_id: string } }>(`select data from events where type = 'material_aberto' and lead_id = '${id}'`);
    expect(ev.rows).toEqual([{ data: { kind: 'pagina', link_id: lid } }]);
  });

  it('0039 (pendente): leva as etapas antigas para revisar, recusa-as depois e close_deal não mexe em leads.stage', async () => {
    const pg = await migrated();
    await pg.query(`insert into leads (place_id, name, stage) values ('o1', 'x', 'pagina'), ('o2', 'x', 'crm'), ('o3', 'x', 'vendido'), ('o4', 'x', 'descartado'),
      ('o5', 'x', 'revisar'), ('o6', 'x', 'sem_interesse'), ('o7', 'x', 'video'), ('o8', 'x', 'analisando')`);
    await pg.query(`update leads set stage_changed_at = '2026-01-02T03:04:05Z' where place_id like 'o%'`);
    // o7 já tem entrada (criada pelo código): o preenchimento não mexe nela.
    await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) select workspace_id, id, 'em_conversa' from leads where place_id = 'o7'`);
    await pg.exec(readFileSync(join(dir, '../pending/0039_leads_stage_cleanup.sql'), 'utf8'));

    // Leads que ficaram sem entrada (ex.: worker antigo na janela do deploy) ganham a entrada, pela regra da 0038.
    const entries = await pg.query<{ place_id: string; stage: string; since: string }>(
      `select l.place_id, e.stage, e.stage_changed_at::text as since from pipeline_entries e join leads l on l.id = e.lead_id where l.place_id like 'o%' order by l.place_id`);
    expect(entries.rows.map(({ place_id, stage }) => ({ place_id, stage }))).toEqual([
      { place_id: 'o1', stage: 'novo_lead' },
      { place_id: 'o2', stage: 'novo_lead' },
      { place_id: 'o3', stage: 'ganho' },
      { place_id: 'o5', stage: 'novo_lead' },
      { place_id: 'o6', stage: 'perdido' },
      { place_id: 'o7', stage: 'em_conversa' },
    ]);
    // A troca de leads.stage não carimba stage_changed_at com a hora da migração.
    const since = await pg.query<{ since: Date }>(`select distinct stage_changed_at as since from leads where place_id like 'o%'`);
    expect(since.rows.map((r) => new Date(r.since).toISOString())).toEqual(['2026-01-02T03:04:05.000Z']);
    const fresh = await pg.query<{ since: Date }>(`select e.stage_changed_at as since from pipeline_entries e join leads l on l.id = e.lead_id where l.place_id = 'o1'`);
    expect(new Date(fresh.rows[0]!.since).toISOString()).toBe('2026-01-02T03:04:05.000Z');

    const old = await pg.query<{ place_id: string; stage: string }>(`select place_id, stage from leads where place_id like 'o%' order by place_id`);
    expect(old.rows).toEqual([
      { place_id: 'o1', stage: 'revisar' },
      { place_id: 'o2', stage: 'revisar' },
      { place_id: 'o3', stage: 'revisar' },
      { place_id: 'o4', stage: 'descartado' },
      { place_id: 'o5', stage: 'revisar' },
      { place_id: 'o6', stage: 'revisar' },
      { place_id: 'o7', stage: 'revisar' },
      { place_id: 'o8', stage: 'analisando' },
    ]);
    for (const stage of ['completar', 'pagina', 'video', 'crm', 'vendido', 'sem_interesse']) {
      await expect(pg.query(`insert into leads (place_id, name, stage) values ('n-${stage}', 'x', '${stage}')`)).rejects.toThrow(/leads_stage_check/);
    }

    const lead = await pg.query<{ id: string }>(`insert into leads (place_id, name, stage) values ('cd', 'x', 'revisar') returning id`);
    const leadId = lead.rows[0]!.id;
    const contact = await pg.query<{ id: string }>(
      `insert into contacts (name, phone_e164, origin, status, lead_id) values ('c', '5519981999001', 'manual', 'em_conversa', $1) returning id`,
      [leadId],
    );
    await pg.query(`select close_deal($1::jsonb)`, [JSON.stringify({
      contact_id: contact.rows[0]!.id,
      client: { legal_name: 'Pet', document: '52998224725', contact_name: '', email: '', phone: '', address: '', location: '' },
      service: { name: 'Site', kind: 'unico', amount_cents: 1000, start_date: '2026-11-29', notes: '' },
      payment: { method: 'pix', first_due_date: '2026-11-30', cycle: null },
    })]);
    expect((await pg.query<{ stage: string }>(`select stage from leads where id = $1`, [leadId])).rows[0]!.stage).toBe('revisar');
    expect((await pg.query<{ status: string }>(`select status from contacts where id = $1`, [contact.rows[0]!.id])).rows[0]!.status).toBe('fechado');
    const ev = await pg.query<{ type: string }>(`select type from events where lead_id = $1 order by type`, [leadId]);
    expect(ev.rows.map((r) => r.type)).toEqual(['contato_fechado', 'contrato_criado']);
  });
});
