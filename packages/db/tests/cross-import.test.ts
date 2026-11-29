import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { NewLead } from '@lps/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { dismissDuplicate, listPossibleDuplicates, mergeLeads } from '../src/duplicates';
import { addManualLead, importLeads, listLeads } from '../src/leads';
import { createManualBatch, deleteBatch } from '../src/batches';
import { scopeDb } from '../src/scope';
import { findSearchTerm, saveSearchTerm } from '../src/search-terms';
import type { Db } from '../src/client';
import { fakeDb } from './fake-db';
import { TEST_WORKSPACE_DEFAULTS } from './test-defaults';

const dir = join(import.meta.dirname, '../../../supabase/migrations');
let pg: PGlite;
let db: Db;
let other: Db;

const base = (batch_id: string, o: Partial<NewLead>): NewLead => ({
  batch_id, place_id: null, name: 'x', business_type: 'Dentista', phone_raw: null, phone_e164: null, address: null,
  city: 'São José dos Campos', is_open: true, rating: null, reviews_count: 0, images_count: 0, description: null,
  categories: [], photos: [], reviews: [], website_url: null, ...o,
});

async function batch(name: string): Promise<string> {
  return ((await pg.query<{ id: string }>(
    `insert into batches (location, location_key, business_type, quantity, criteria, source) values ('SJC', 'sjc', $1, 10, '{}', 'instagram') returning id`, [name])).rows[0]).id;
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
  const ws = ((await pg.query(`select id from workspaces where slug = 'sharken'`)).rows[0] as { id: string }).id;
  const ws2 = ((await pg.query(`insert into workspaces (name, slug) values ('Primo', 'primo') returning id`)).rows[0] as { id: string }).id;
  db = scopeDb(fakeDb(pg), ws);
  other = scopeDb(fakeDb(pg), ws2);
});

describe('Instagram primeiro, Maps em cima', () => {
  it('cruza pelo telefone e pelo domínio, completa e mantém a etapa', async () => {
    const insta = await batch('lentes');
    await importLeads(db, [
      base(insta, { name: 'Clínica Sorriso', instagram_url: 'https://www.instagram.com/clinica.sorriso/', phone_e164: '5512999990001', instagram_last_post_at: '2026-11-20T00:00:00Z' }),
      base(insta, { name: 'Dra. Ana Lentes', instagram_url: 'https://www.instagram.com/dra.ana/', website_url: 'https://draana.com.br' }),
    ]);
    const [sorriso] = (await listLeads(db, insta)).filter((l) => l.name === 'Clínica Sorriso');
    await pg.query(`update leads set stage = 'pagina' where id = $1`, [sorriso.id]);

    const maps = await batch('dentista');
    const result = await importLeads(db, [
      base(maps, { place_id: 'P1', name: 'Clínica Sorriso Odontologia', phone_e164: '5512999990001', address: 'Rua A, 1', rating: 4.9, reviews_count: 80 }),
      base(maps, { place_id: 'P2', name: 'Ana Odontologia', website_url: 'https://www.draana.com.br/', phone_e164: '5512999990002' }),
      base(maps, { place_id: 'P3', name: 'Dente de Ouro', phone_e164: '5512999990003' }),
    ]);
    expect(result).toEqual({ inserted: 1, updated: 2, known: 2, ids: expect.any(Array) });

    const inMaps = await listLeads(db, maps);
    expect(inMaps).toHaveLength(3);
    const again = inMaps.find((l) => l.id === sorriso.id)!;
    expect(again).toMatchObject({ stage: 'pagina', place_id: 'P1', address: 'Rua A, 1', name: 'Clínica Sorriso', batch_id: insta });
    expect(Number(again.rating)).toBe(4.9);
    const known = await pg.query<{ lead_id: string }>(`select lead_id from batch_leads where batch_id = $1 and already_known`, [maps]);
    expect(known.rows).toHaveLength(2);
    expect(known.rows.map((r) => r.lead_id)).toContain(sorriso.id);
    expect((await pg.query(`select 1 from leads where workspace_id = (select id from workspaces where slug = 'sharken')`)).rows).toHaveLength(3);
  });

  it('não cruza com outro workspace', async () => {
    const b = ((await pg.query<{ id: string }>(
      `insert into batches (location, location_key, business_type, quantity, criteria, workspace_id) values ('SJC', 'sjc', 'x', 10, '{}', (select id from workspaces where slug = 'primo')) returning id`)).rows[0]).id;
    expect(await importLeads(other, [base(b, { place_id: 'P1', name: 'Clínica Sorriso' })])).toMatchObject({ inserted: 1, updated: 0, known: 0 });
  });
});

describe('possíveis duplicados', () => {
  it('lista, junta e separa', async () => {
    const b = await batch('estetica');
    await importLeads(db, [
      base(b, { name: 'Studio Bella Pele', instagram_url: 'https://instagram.com/bellapele' }),
      base(b, { place_id: 'P9', name: 'Bella Pele Estética' }),
      base(b, { name: 'Bela Pelle', instagram_url: 'https://instagram.com/belapelle' }),
    ]);
    const pairs = await listPossibleDuplicates(db);
    const names = pairs.map((p) => [p.a.name, p.b.name].sort().join(' / '));
    expect(names).toContain('Bella Pele Estética / Studio Bella Pele');

    const pair = pairs.find((p) => [p.a.name, p.b.name].includes('Bella Pele Estética') && [p.a.name, p.b.name].includes('Studio Bella Pele'))!;
    const { kept, removed } = await mergeLeads(db, pair.a.id, pair.b.id);
    const { rows } = await pg.query<{ place_id: string; instagram_url: string }>(`select place_id, instagram_url from leads where id = $1`, [kept]);
    expect(rows[0]).toEqual({ place_id: 'P9', instagram_url: 'https://instagram.com/bellapele' });
    expect((await pg.query(`select 1 from leads where id = $1`, [removed])).rows).toHaveLength(0);
    expect((await listLeads(db, b)).map((l) => l.id)).toContain(kept);

    for (const p of await listPossibleDuplicates(db)) await dismissDuplicate(db, p.a.id, p.b.id);
    expect(await listPossibleDuplicates(db)).toEqual([]);
  });
});

describe('juntar leads com entrada na Comercial', () => {
  let n = 0;
  async function pair(): Promise<[string, string]> {
    const b = await batch(`juntar-${++n}`);
    const { ids: [a] } = await importLeads(db, [base(b, { name: `Antigo ${n}`, instagram_url: `https://instagram.com/antigo${n}` })]);
    await pg.query(`update leads set created_at = now() - interval '1 day' where id = $1`, [a]);
    const { ids: [bb] } = await importLeads(db, [base(b, { name: `Novo ${n}`, instagram_url: `https://instagram.com/novo${n}` })]);
    return [a!, bb!];
  }
  const entry = (leadId: string, stage: string) => pg.query(
    `insert into pipeline_entries (workspace_id, pipeline, lead_id, stage) select workspace_id, 'comercial', id, $2 from leads where id = $1`, [leadId, stage]);
  const merged = async (leadId: string) => (await pg.query<{ data: Record<string, unknown> }>(
    `select data from events where lead_id = $1 and type = 'pipeline_etapa' and (data->>'juntado')::boolean`, [leadId])).rows.map((r) => r.data);
  const by = '00000000-0000-0000-0000-000000000009';
  const entryOf = async (leadId: string) => (await pg.query<{ stage: string }>(`select stage from pipeline_entries where lead_id = $1`, [leadId])).rows.map((r) => r.stage);

  it('os dois com entrada: fica a mais avançada', async () => {
    const [a, b] = await pair();
    await entry(a, 'em_conversa');
    await entry(b, 'qualificado');
    const { kept, removed } = await mergeLeads(db, a, b, by);
    expect(kept).toBe(a);
    expect(await entryOf(kept)).toEqual(['qualificado']);
    expect(await entryOf(removed)).toEqual([]);
    expect(await merged(kept)).toEqual([{ pipeline: 'comercial', from: 'em_conversa', to: 'qualificado', by, automatico: true, juntado: true }]);
  });

  it('a entrada do que fica vence: nada no histórico', async () => {
    const [a, b] = await pair();
    await entry(a, 'negociacao');
    await entry(b, 'tentando_contato');
    const { kept } = await mergeLeads(db, a, b, by);
    expect(await entryOf(kept)).toEqual(['negociacao']);
    expect(await merged(kept)).toEqual([]);
  });

  it('Ganho herdado fecha os contatos do que fica', async () => {
    const [a, b] = await pair();
    await entry(b, 'ganho');
    const phone = `55129${String(Date.now()).slice(-8)}`;
    await pg.query(`insert into contacts (name, phone_e164, lead_id, origin, status, workspace_id, responded_at) select 'C', $2, id, 'manual', 'em_conversa', workspace_id, now() from leads where id = $1`, [a, phone]);
    await pg.query(`insert into contacts (name, phone_e164, lead_id, origin, status, workspace_id) select 'S', $2, id, 'manual', 'contatado', workspace_id from leads where id = $1`, [a, `${phone.slice(0, -1)}9`]);
    const { kept } = await mergeLeads(db, a, b, by);
    expect(kept).toBe(a);
    expect(await entryOf(kept)).toEqual(['ganho']);
    // Quem nunca respondeu não vira fechado (fechado não conta o limite de alcance).
    expect((await pg.query(`select name, status from contacts where lead_id = $1 order by name`, [kept])).rows).toEqual([{ name: 'C', status: 'fechado' }, { name: 'S', status: 'contatado' }]);
    expect(await merged(kept)).toEqual([expect.objectContaining({ from: null, to: 'ganho', juntado: true, contatos: [expect.any(String)] })]);
  });

  it('perdido conta como a menos avançada', async () => {
    const [a, b] = await pair();
    await entry(a, 'perdido');
    await entry(b, 'novo_lead');
    const { kept } = await mergeLeads(db, a, b);
    expect(await entryOf(kept)).toEqual(['novo_lead']);
  });

  it('só o que sai tem entrada: ela passa para o que fica', async () => {
    const [a, b] = await pair();
    await entry(b, 'negociacao');
    const { kept } = await mergeLeads(db, a, b, by);
    expect(kept).toBe(a);
    expect(await entryOf(kept)).toEqual(['negociacao']);
    expect(await merged(kept)).toEqual([{ pipeline: 'comercial', from: null, to: 'negociacao', by, automatico: true, juntado: true }]);
  });

  it('emails, ligações e trocas de responsável do que sai passam para o que fica', async () => {
    const [a, b] = await pair();
    await pg.query(`insert into emails (workspace_id, lead_id, direction, status, subject) select workspace_id, id, 'saida', 'enviado', 'Oi' from leads where id = $1`, [b]);
    await pg.query(`insert into calls (workspace_id, lead_id, outcome) select workspace_id, id, 'atendeu' from leads where id = $1`, [b]);
    await pg.query(`insert into responsible_events (workspace_id, lead_id, to_id) select workspace_id, id, $2 from leads where id = $1`, [b, by]);
    // O email conta como conversa: fica o lead que tem a troca de emails, mesmo sendo o mais novo.
    const { kept, removed } = await mergeLeads(db, a, b);
    expect(removed).toBe(a);
    expect((await pg.query(`select subject from emails where lead_id = $1`, [kept])).rows).toEqual([{ subject: 'Oi' }]);
    expect((await pg.query(`select outcome from calls where lead_id = $1`, [kept])).rows).toEqual([{ outcome: 'atendeu' }]);
    expect((await pg.query(`select 1 from responsible_events where lead_id = $1 and to_id = $2`, [kept, by])).rows).toHaveLength(1);
  });

  it('os links rastreados do material passam para o que fica', async () => {
    const [a, b] = await pair();
    await pg.query(`insert into material_links (workspace_id, lead_id, kind, url) select workspace_id, id, 'pagina', 'https://x.com' from leads where id = $1`, [b]);
    const { kept } = await mergeLeads(db, a, b);
    expect((await pg.query(`select 1 from material_links where lead_id = $1`, [kept])).rows).toHaveLength(1);
  });
});

describe('variações salvas', () => {
  it('acha pelo texto parecido e troca ao salvar de novo', async () => {
    await saveSearchTerm(db, 'nicho', 'Lente dental', ['lentes de contato dental', 'lentes dentais', 'facetas']);
    expect((await findSearchTerm(db, 'nicho', 'lentes dentais'))?.variants).toEqual(['lentes de contato dental', 'lentes dentais', 'facetas']);
    expect((await findSearchTerm(db, 'nicho', 'lente dentl'))?.label).toBe('lente dental');
    expect(await findSearchTerm(db, 'nicho', 'estacionamento')).toBeNull();
    expect(await findSearchTerm(db, 'local', 'lente dental')).toBeNull();
    await saveSearchTerm(db, 'nicho', 'lentes dentais', ['facetas', 'lentes dentais']);
    expect((await findSearchTerm(db, 'nicho', 'lente dental'))?.variants).toEqual(['facetas', 'lentes dentais']);
  });
});

describe('apagar batch com lead que está em outro', () => {
  it('o lead fica e passa a ter o outro batch como origem', async () => {
    const b1 = await batch('um');
    const b2 = await batch('dois');
    await importLeads(db, [base(b1, { place_id: 'D1', name: 'Compartilhado' }), base(b1, { place_id: 'D2', name: 'Só do um' })]);
    await importLeads(db, [base(b2, { place_id: 'D1', name: 'Compartilhado' })]);
    await deleteBatch(db, b1);
    const { rows } = await pg.query<{ place_id: string; batch_id: string }>(`select place_id, batch_id from leads where place_id in ('D1', 'D2')`);
    expect(rows).toEqual([{ place_id: 'D1', batch_id: b2 }]);
    expect((await listLeads(db, b2)).map((l) => l.place_id)).toEqual(['D1']);
  });
});

describe('batch manual', () => {
  it('cadastra, põe na fila e não repete um negócio conhecido', async () => {
    const b = await createManualBatch(db, 'Advocacia');
    expect(b).toMatchObject({ source: 'manual', location: 'Leads manuais' });
    const lead = base(b.id, { name: 'Silva Adv', instagram_url: 'https://www.instagram.com/silva.adv/' });
    expect(await addManualLead(db, { ...lead, batch_id: lead.batch_id! })).toEqual({ known: false });
    expect(await addManualLead(db, { ...lead, batch_id: lead.batch_id! })).toEqual({ known: true });
    const [saved, ...rest] = await listLeads(db, b.id);
    expect(rest).toHaveLength(0);
    expect((await pg.query(`select 1 from jobs where type = 'analyze_lead' and payload->>'lead_id' = $1`, [saved.id])).rows).toHaveLength(1);
    expect((await pg.query<{ status: string }>(`select status from batches where id = $1`, [b.id])).rows[0].status).toBe('analisando');
  });
});
