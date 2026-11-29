import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { LeadStage } from '@lps/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { BLOCK_REASON, DISCARD_REASON } from '@lps/domain';
import { listLeads, moveLead } from '../src/leads';
import { ensureEntry, getEntry, moveEntry } from '../src/pipeline-entries';
import { restoreLead, BLOCKED_LEAD, OPTED_OUT_LEAD, STALE } from '../src/pipeline';
import { fakeDb } from './fake-db';
import { TEST_WORKSPACE_DEFAULTS } from './test-defaults';

const dir = join(import.meta.dirname, '../../../supabase/migrations');
const USER = '00000000-0000-4000-8000-0000000000aa';
let pg: PGlite;
let n = 0;
let batchId: string;

const db = () => fakeDb(pg);

async function lead(stage: LeadStage, extra: { phone?: string | null; flow?: string; reason?: string } = {}) {
  n += 1;
  const phone = extra.phone === undefined ? `55219${String(10000000 + n)}` : extra.phone;
  const { rows } = await pg.query<{ id: string }>(
    `insert into leads (place_id, name, phone_e164, stage, batch_id, flow, reason) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [`pl-${n}`, `Lead ${n}`, phone, stage, batchId, extra.flow ?? null, extra.reason ?? null],
  );
  return rows[0]!.id;
}

async function row(id: string) {
  return (await pg.query<{ stage: string }>(`select stage from leads where id = $1`, [id])).rows[0]!;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean);
  `);
  for (const file of readdirSync(dir).sort()) await pg.exec(readFileSync(join(dir, file), 'utf8'));
  await pg.exec(TEST_WORKSPACE_DEFAULTS);
  batchId = (await pg.query<{ id: string }>(`insert into batches (location, location_key, business_type, quantity, criteria) values ('Rio', 'rio', 'padaria', 5, '{}') returning id`)).rows[0]!.id;
}, 30000);

describe('restoreLead', () => {
  it('volta o descartado para Novo lead e limpa o motivo', async () => {
    const id = await lead('descartado');
    await pg.query(`update leads set exit_reason = 'Descartado por você' where id = $1`, [id]);
    expect(await restoreLead(db(), id)).toEqual({ ok: true });
    expect((await pg.query(`select stage, exit_reason from leads where id = $1`, [id])).rows[0]).toEqual({ stage: 'revisar', exit_reason: null });
  });

  it('restaurar um descartado também traz a entrada de volta para Novo lead', async () => {
    const id = await lead('revisar');
    await ensureEntry(db(), { id, responsible_id: null });
    await moveLead(db(), { id, stage: 'revisar' }, 'descartado');
    expect(await getEntry(db(), id)).toMatchObject({ stage: 'perdido', lost_reason: DISCARD_REASON });
    expect(await restoreLead(db(), id)).toEqual({ ok: true });
    expect((await getEntry(db(), id))?.stage).toBe('novo_lead');
  });

  it('não volta quem está bloqueado ou já saiu', async () => {
    expect(await restoreLead(db(), await lead('crm'))).toEqual({ ok: false, error: STALE });
    const blocked = await lead('descartado', { phone: '5521900000777' });
    await pg.query(`insert into do_not_contact (phone_e164, reason) values ('5521900000777', 'x')`);
    expect(await restoreLead(db(), blocked)).toEqual({ ok: false, error: BLOCKED_LEAD });
  });
});

describe('restoreLead de Não contatar', () => {
  const blocked = async (phone: string, reason: string) => {
    const id = await lead('nao_contatar', { phone });
    await pg.query(`insert into do_not_contact (phone_e164, reason) values ($1, $2)`, [phone, reason]);
    return id;
  };
  const blocks = async (phone: string) => (await pg.query(`select 1 from do_not_contact where phone_e164 = $1`, [phone])).rows.length;

  it('volta o marcado no painel e tira o bloqueio', async () => {
    const id = await blocked('5521900000801', 'Marcado como não contatar');
    expect(await restoreLead(db(), id)).toEqual({ ok: true });
    expect((await row(id)).stage).toBe('revisar');
    expect(await blocks('5521900000801')).toBe(0);
  });

  it('o bloqueio no painel leva a entrada para Perdido e a restauração a traz para Novo lead, com o autor', async () => {
    const phone = '5521900000804';
    const id = await lead('revisar', { phone });
    await ensureEntry(db(), { id, responsible_id: null });
    await moveEntry(db(), id, 'em_conversa', { by: null, automatico: false });
    await moveLead(db(), { id, stage: 'revisar' }, 'nao_contatar', { exit_reason: 'Marcado como não contatar' });
    await pg.query(`insert into do_not_contact (phone_e164, reason) values ($1, 'Marcado como não contatar')`, [phone]);
    expect(await getEntry(db(), id)).toMatchObject({ stage: 'perdido', lost_reason: BLOCK_REASON });
    expect(await restoreLead(db(), id, db(), USER)).toEqual({ ok: true });
    expect(await getEntry(db(), id)).toMatchObject({ stage: 'novo_lead', lost_reason: null });
    const last = (await pg.query<{ data: Record<string, unknown> }>(`select data from events where lead_id = $1 and type = 'pipeline_etapa' order by created_at desc, ctid desc limit 1`, [id])).rows[0]!.data;
    expect(last).toMatchObject({ from: 'perdido', to: 'novo_lead', by: USER, automatico: false });
  });

  it('mantém travado quem pediu para parar, por motivo ou por contato', async () => {
    const id = await blocked('5521900000802', 'pediu para não receber mensagens');
    const viaContact = await blocked('5521900000803', 'Marcado como não contatar');
    await pg.query(`insert into contacts (name, origin, phone_e164, status, lead_id) values ('x', 'manual', '5521900000803', 'nao_contatar', $1)`, [viaContact]);
    for (const [l, phone] of [[id, '5521900000802'], [viaContact, '5521900000803']] as const) {
      expect(await restoreLead(db(), l)).toEqual({ ok: false, error: OPTED_OUT_LEAD });
      expect((await row(l)).stage).toBe('nao_contatar');
      expect(await blocks(phone)).toBe(1);
    }
  });
});

describe('listLeads', () => {
  it('ordena por stage_changed_at, do mais antigo, quando pedido', async () => {
    const b = (await pg.query<{ id: string }>(`insert into batches (location, location_key, business_type, quantity, criteria) values ('SP', 'sp', 'x', 1, '{}') returning id`)).rows[0]!.id;
    const ids: string[] = [];
    for (const [i, score] of [[1, 90], [2, 10], [3, 50]] as const) {
      const { rows } = await pg.query<{ id: string }>(
        `insert into leads (place_id, name, stage, batch_id, score, stage_changed_at) values ($1, 'x', 'pagina', $2, $3, now() - ($4 || ' hours')::interval) returning id`,
        [`ord-${i}`, b, score, String(i * 10)],
      );
      ids.push(rows[0]!.id);
    }
    expect((await listLeads(db(), b, ['pagina'], 'stage_changed_at')).map((l) => l.id)).toEqual([ids[2], ids[1], ids[0]]);
    expect((await listLeads(db(), b, ['pagina'])).map((l) => l.id)).toEqual([ids[0], ids[2], ids[1]]);
  });
});
