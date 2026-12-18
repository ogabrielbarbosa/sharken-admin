import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { batchIdsOfLead } from '../src/lead-edit';
import { createLeadsFromSource, deleteBatchWithReport, deleteLeads, ensureLeadSource, listLeadSources, MAX_LEADS_PER_CALL } from '../src/lead-sources';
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

describe('dados do agente de prospecção', () => {
  const agent = {
    rating: 4.5, reviews_count: 770, images_count: 32, instagram_followers: 4291, score: 100,
    score_reasons: [{ label: 'Muitas avaliações', met: true, points: 100 }],
    site_status: 'sem_site' as const, summary: 'Clínica grande sem site.',
    partners: [{ name: 'Ana Souza', role: 'Sócia' }], company: { cnpj: '12345678000190', size: 'ME' },
    reviews: [{ author: 'João', stars: 5, text: 'Ótimo', date: '2026-11-01' }],
  };

  it('grava as colunas, registra no histórico e diz à análise o que pular', async () => {
    const [r] = await createLeadsFromSource(db, [{ name: 'Clínica Agente', phone: '11977776666', agent }], { batchId: null, by, via: 'mcp' });
    const id = (r as { id: string }).id;
    const lead = await getLead(db, id);
    // O PGlite devolve numeric como texto (a API do Supabase devolve número).
    expect(Number(lead!.rating)).toBe(4.5);
    expect(lead).toMatchObject({
      reviews_count: 770, images_count: 32, instagram_followers: 4291, score: 100, site_status: 'sem_link', flow: 'sem_site',
      summary: 'Clínica grande sem site.', reviews: [{ author: 'João', stars: 5, text: 'Ótimo', date: '2026-11-01' }],
      enrichment: { company: { cnpj: '12345678000190', size: 'ME' }, people: [{ name: 'Ana Souza', role: 'Sócia', source: 'cnpj' }] },
      stage: 'analisando',
    });
    expect((await listEvents(db, id)).map((e) => e.type)).toContain('dados_do_agente');
    const job = (await pg.query(`select payload from jobs where payload->>'lead_id' = $1`, [id])).rows[0] as { payload: Record<string, string> };
    expect(job.payload).toMatchObject({ no_maps: '1', keep_summary: '1', keep_score: '1' });
  });

  it('sem_apify pula o Google mesmo sem a nota', async () => {
    const [r] = await createLeadsFromSource(db, [{ name: 'Sem Apify', maps_url: 'https://maps.app.goo.gl/abc' }], { batchId: null, by, noApify: true });
    const job = (await pg.query(`select payload from jobs where payload->>'lead_id' = $1`, [(r as { id: string }).id])).rows[0] as { payload: Record<string, string> };
    expect(job.payload.no_maps).toBe('1');
    expect(job.payload.keep_score).toBeUndefined();
  });

  it('lead que já existe: sem sobrescrever só preenche o vazio; com sobrescrever troca o enviado', async () => {
    const [first] = await createLeadsFromSource(db, [{ name: 'Clínica Já', phone: '11966665555', agent: { score: 100 } }], { batchId: null, by });
    const id = (first as { id: string }).id;
    const [again] = await createLeadsFromSource(db, [{ name: 'Clínica Já', phone: '11966665555', agent: { score: 90, rating: 4.8 } }], { batchId: null, by });
    expect(again).toMatchObject({ ok: true, id, known: true, updated: true });
    expect(await getLead(db, id)).toMatchObject({ score: 100 });
    expect(Number((await getLead(db, id))!.rating)).toBe(4.8);
    const [over] = await createLeadsFromSource(db, [{ name: 'Clínica Já', phone: '11966665555', agent: { score: 90 } }], { batchId: null, by, overwrite: true });
    expect(over).toMatchObject({ known: true, updated: true });
    expect(await getLead(db, id)).toMatchObject({ score: 90, name: 'Clínica Já', stage: 'analisando' });
    const [same] = await createLeadsFromSource(db, [{ name: 'Clínica Já', phone: '11966665555', agent: { score: 90 } }], { batchId: null, by, overwrite: true });
    expect(same).toMatchObject({ known: true, updated: false });
  });
});

describe('apagar', () => {
  it('apaga o lead sem contato e mantém o que tem conversa', async () => {
    const out = await createLeadsFromSource(db, [{ name: 'Apagar A' }, { name: 'Apagar B', phone: '11955554444' }], { batchId: null, by });
    const [a, b] = out.map((r) => (r as { id: string }).id);
    await pg.query(`insert into contacts (workspace_id, lead_id, phone_e164, name, origin) select workspace_id, id, '+5511955554444', name, 'batch' from leads where id = $1`, [b]);
    const res = await deleteLeads(db, [a!, b!, '00000000-0000-4000-8000-000000000000']);
    expect(res.map((r) => r.result)).toEqual(['apagado', 'mantido', 'nao_encontrado']);
    expect(res[1]!.reason).toBe('tem conversa no WhatsApp');
    expect(await getLead(db, a!)).toBeNull();
    expect(await getLead(db, b!)).not.toBeNull();
  });
  it('apagar_batch tira só os leads do batch e não mexe em outro workspace', async () => {
    const { batch } = await ensureLeadSource(db, 'Fonte para apagar');
    const out = await createLeadsFromSource(db, [{ name: 'Só daqui' }, { name: 'Daqui também' }], { batchId: batch.id, by });
    expect(await deleteBatchWithReport(other, batch.id)).toEqual({ error: 'Batch não encontrado.' });
    const r = await deleteBatchWithReport(db, batch.id);
    expect(r).toMatchObject({ batch: 'Fonte para apagar', apagados: 2, mantidos: [] });
    for (const l of out) expect(await getLead(db, (l as { id: string }).id)).toBeNull();
    expect((await listLeadSources(db)).map((s) => s.id)).not.toContain(batch.id);
  });
});
