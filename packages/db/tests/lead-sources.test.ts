import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { batchIdsOfLead } from '../src/lead-edit';
import { createLeadsFromSource, ensureLeadSource, listLeadSources, MAX_LEADS_PER_CALL } from '../src/lead-sources';
import { getLead, listEvents } from '../src/leads';
import { scopeDb } from '../src/scope';
import type { Db } from '../src/client';
import { fakeDb } from './fake-db';
import { TEST_WORKSPACE_DEFAULTS } from './test-defaults';

const dir = join(import.meta.dirname, '../../../supabase/migrations');
let pg: PGlite;
let db: Db;
let other: Db;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean);
  `);
  for (const file of readdirSync(dir).sort()) await pg.exec(readFileSync(join(dir, file), 'utf8'));
  await pg.exec(TEST_WORKSPACE_DEFAULTS);
  const ws = ((await pg.query(`select id from workspaces where slug = 'sharken'`)).rows[0] as { id: string }).id;
  const ws2 = ((await pg.query(`insert into workspaces (name, slug) values ('Primo', 'primo') returning id`)).rows[0] as { id: string }).id;
  db = scopeDb(fakeDb(pg), ws);
  other = scopeDb(fakeDb(pg), ws2);
});

const by = '00000000-0000-0000-0000-000000000001';

describe('fonte personalizada', () => {
  it('cria um batch manual com o nome e reaproveita pelo nome, sem diferenciar maiúsculas', async () => {
    const a = await ensureLeadSource(db, '  Agente IA · dentistas SP ', 'Dentista');
    expect(a.created).toBe(true);
    expect(a.batch).toMatchObject({ name: 'Agente IA · dentistas SP', source: 'manual', business_type: 'Dentista', status: 'concluido' });
    const b = await ensureLeadSource(db, 'agente ia · DENTISTAS sp');
    expect(b).toMatchObject({ created: false, batch: { id: a.batch.id } });
    expect((await listLeadSources(db)).map((s) => s.name)).toContain('Agente IA · dentistas SP');
  });
  it('cada workspace tem as suas', async () => {
    const mine = await ensureLeadSource(db, 'Só meu');
    const theirs = await ensureLeadSource(other, 'Só meu');
    expect(theirs.created).toBe(true);
    expect(theirs.batch.id).not.toBe(mine.batch.id);
  });
});

describe('criar leads numa fonte', () => {
  it('cria, liga à fonte, marca a origem e diz quem já existia', async () => {
    const { batch } = await ensureLeadSource(db, 'Agente IA');
    const out = await createLeadsFromSource(db, [
      { name: 'Clínica Sorriso', phone: '(11) 98888-7777', city: 'São Paulo' },
      { name: 'Clínica Sorriso de novo', phone: '+55 11 98888-7777' },
      {},
    ], { batchId: batch.id, by, via: 'mcp' });
    expect(out[0]).toMatchObject({ ok: true, known: false });
    expect(out[1]).toMatchObject({ ok: true, known: true });
    expect(out[2]).toMatchObject({ ok: false });
    const id = (out[0] as { id: string }).id;
    expect((out[1] as { id: string }).id).toBe(id);
    expect(await getLead(db, id)).toMatchObject({ batch_id: batch.id, stage: 'analisando', city: 'São Paulo' });
    expect(await batchIdsOfLead(db, id)).toEqual([batch.id]);
    const created = (await listEvents(db, id)).find((e) => e.type === 'encontrado');
    expect(created?.data).toMatchObject({ por: by, via: 'mcp', batch_id: batch.id });
  });
  it('sem fonte o lead fica sem batch', async () => {
    const [r] = await createLeadsFromSource(db, [{ website_url: 'semfonte.com.br' }], { batchId: null, by });
    expect(r).toMatchObject({ ok: true, known: false });
    expect(await getLead(db, (r as { id: string }).id)).toMatchObject({ batch_id: null });
  });
  it('recusa lote grande demais', async () => {
    const many = Array.from({ length: MAX_LEADS_PER_CALL + 1 }, (_, i) => ({ name: `L${i}` }));
    await expect(createLeadsFromSource(db, many, { batchId: null, by })).rejects.toThrow();
  });
});
