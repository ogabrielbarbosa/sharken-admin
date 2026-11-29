import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/client';
import { MATERIAL_MISSING, listSentMaterial, markMaterialSent, materialLeadOf, prepareMaterial, unsentMaterialIn } from '../src/material';
import { NO_LEAD_PHONE, NOT_LOOM, openLeadConversation, saveMaterialUrl } from '../src/pipeline';
import { ensureEntry, getEntry } from '../src/pipeline-entries';
import { migratedDb } from './migrated-db';

let pg: PGlite;
let db: Db;
let batchId: string;
let n = 0;
const owner = '00000000-0000-4000-8000-000000000001';
const BASE = 'https://admin.sharkenapps.com';
const PAGE = 'https://pages.sharkenapps.com/abc';
const LOOM = 'https://www.loom.com/share/abc123def456';

beforeAll(async () => {
  ({ pg, db } = await migratedDb());
  batchId = (await pg.query<{ id: string }>(`insert into batches (location, location_key, business_type, quantity, criteria) values ('Campinas', 'campinas', 'padaria', 5, '{}') returning id`)).rows[0]!.id;
  const ws = (await pg.query<{ id: string }>(`select id from workspaces where slug = 'sharken'`)).rows[0]!.id;
  await pg.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing`, [ws, owner]);
}, 30000);

async function mkLead(extra: { page?: string | null; loom?: string | null; phone?: string | null } = {}) {
  n += 1;
  const phone = extra.phone === undefined ? `55199${String(30000000 + n)}` : extra.phone;
  return (await pg.query<{ id: string }>(
    `insert into leads (place_id, name, city, stage, batch_id, page_url, loom_url, phone_e164) values ($1, $2, 'Campinas', 'revisar', $3, $4, $5, $6) returning id`,
    [`mt-${n}`, `Lead ${n}`, batchId, extra.page ?? null, extra.loom ?? null, phone],
  )).rows[0]!.id;
}

const links = async (leadId: string) =>
  (await pg.query<{ id: string; kind: string; url: string; sent_at: string | null; workspace_id: string }>(
    `select id, kind, url, sent_at, workspace_id from material_links where lead_id = $1 order by kind`, [leadId])).rows;

describe('prepareMaterial', () => {
  it('sem página nem vídeo dá erro e não cria link', async () => {
    const id = await mkLead();
    expect(await prepareMaterial(db, id, BASE)).toEqual({ error: MATERIAL_MISSING });
    expect(MATERIAL_MISSING).toBe('Cole o link da página ou do vídeo antes de enviar o material.');
    expect(await links(id)).toHaveLength(0);
  });

  it('com os dois cria dois links rastreados', async () => {
    const id = await mkLead({ page: PAGE, loom: LOOM });
    const r = await prepareMaterial(db, id, BASE);
    if ('error' in r) throw new Error(r.error);
    const rows = await links(id);
    expect(rows.map((l) => [l.kind, l.url])).toEqual([['pagina', PAGE], ['video', LOOM]]);
    expect([...r.linkIds].sort()).toEqual(rows.map((l) => l.id).sort());
    expect(r.text.match(/\/api\/m\//g)).toHaveLength(2);
    for (const l of rows) expect(r.text).toContain(`${BASE}/api/m/${l.id}`);
    expect(r.text).not.toContain(PAGE);
    expect(r.text).not.toMatch(/\[link/);
    expect(rows.every((l) => l.sent_at === null && !!l.workspace_id)).toBe(true);
  });

  it('só com página tira a linha do vídeo', async () => {
    const id = await mkLead({ page: PAGE });
    const r = await prepareMaterial(db, id, BASE);
    if ('error' in r) throw new Error(r.error);
    expect(await links(id)).toHaveLength(1);
    expect(r.linkIds).toHaveLength(1);
    expect(r.text.match(/\/api\/m\//g)).toHaveLength(1);
    expect(r.text).not.toContain('[link vídeo]');
    expect(r.text).not.toMatch(/vídeo/i);
  });

  it('só com vídeo tira a linha da página', async () => {
    const id = await mkLead({ loom: LOOM });
    const r = await prepareMaterial(db, id, BASE);
    if ('error' in r) throw new Error(r.error);
    expect(r.linkIds).toHaveLength(1);
    expect(r.text).not.toContain('[link página]');
    expect(r.text.match(/\/api\/m\//g)).toHaveLength(1);
  });
});

describe('markMaterialSent', () => {
  it('grava o envio e leva a entrada para material_enviado', async () => {
    const id = await mkLead({ page: PAGE, loom: LOOM });
    const r = await prepareMaterial(db, id, BASE);
    if ('error' in r) throw new Error(r.error);
    await markMaterialSent(db, id, r.linkIds, {}, owner);
    expect((await links(id)).every((l) => l.sent_at !== null)).toBe(true);
    expect((await getEntry(db, id))?.stage).toBe('material_enviado');
  });

  it('sem nenhum link do lead atualizado não move a entrada', async () => {
    const id = await mkLead({ page: PAGE });
    const other = await mkLead({ page: PAGE });
    const r = await prepareMaterial(db, other, BASE);
    if ('error' in r) throw new Error(r.error);
    const before = (await getEntry(db, id))?.stage;
    await markMaterialSent(db, id, r.linkIds, {}, owner);
    await markMaterialSent(db, id, [], {}, owner);
    expect((await getEntry(db, id))?.stage).toBe(before);
    expect((await links(other)).every((l) => l.sent_at === null)).toBe(true);
  });
});

describe('listSentMaterial e materialLeadOf', () => {
  it('lista só os enviados, com o canal e os cliques', async () => {
    const id = await mkLead({ page: PAGE, loom: LOOM });
    const unsent = await prepareMaterial(db, id, BASE);
    const sent = await prepareMaterial(db, id, BASE);
    if ('error' in unsent || 'error' in sent) throw new Error('falhou');
    await markMaterialSent(db, id, sent.linkIds, {}, owner);
    await pg.query(`update material_links set clicks = 2, first_clicked_at = now() where id = $1`, [sent.linkIds[0]]);
    const list = await listSentMaterial(db, id);
    expect(list.map((l) => l.id).sort()).toEqual([...sent.linkIds].sort());
    expect(list.every((l) => l.via === null)).toBe(true);
    expect(list.find((l) => l.id === sent.linkIds[0])?.clicks).toBe(2);
  });

  it('materialLeadOf devolve o lead dos links, ou null quando são de leads diferentes', async () => {
    const a = await mkLead({ page: PAGE });
    const b = await mkLead({ page: PAGE });
    const ra = await prepareMaterial(db, a, BASE);
    const rb = await prepareMaterial(db, b, BASE);
    if ('error' in ra || 'error' in rb) throw new Error('falhou');
    expect(await materialLeadOf(db, ra.linkIds)).toBe(a);
    expect(await materialLeadOf(db, [...ra.linkIds, ...rb.linkIds])).toBeNull();
    expect(await materialLeadOf(db, [])).toBeNull();
  });
});

describe('saveMaterialUrl', () => {
  it('vídeo do YouTube não serve', async () => {
    const id = await mkLead();
    expect(await saveMaterialUrl(db, id, 'video', 'https://www.youtube.com/watch?v=abc')).toEqual({ ok: false, error: NOT_LOOM });
  });

  it('grava página e vídeo sem mudar a etapa', async () => {
    const id = await mkLead();
    expect(await saveMaterialUrl(db, id, 'pagina', PAGE)).toEqual({ ok: true });
    expect(await saveMaterialUrl(db, id, 'video', LOOM)).toEqual({ ok: true });
    const row = (await pg.query<{ stage: string; page_url: string; loom_url: string }>(`select stage, page_url, loom_url from leads where id = $1`, [id])).rows[0]!;
    expect(row).toEqual({ stage: 'revisar', page_url: PAGE, loom_url: LOOM });
  });
});

describe('openLeadConversation', () => {
  it('cria o contato uma vez só', async () => {
    const id = await mkLead();
    const a = await openLeadConversation(db, id, owner);
    const b = await openLeadConversation(db, id, owner);
    if ('error' in a || 'error' in b) throw new Error('erro');
    expect(a.contactId).toBe(b.contactId);
    expect((await pg.query(`select 1 from contacts where lead_id = $1`, [id])).rows).toHaveLength(1);
  });

  it('entrada sem responsável fica com quem abriu a conversa; com responsável, não muda', async () => {
    const id = await mkLead();
    await ensureEntry(db, { id, responsible_id: null });
    await openLeadConversation(db, id, owner);
    expect((await getEntry(db, id))?.responsible_id).toBe(owner);
    expect((await pg.query(`select to_id, by_id from responsible_events where lead_id = $1 and from_id is null and to_id = $2`, [id, owner])).rows).toHaveLength(1);

    const other = await mkLead();
    const someone = '00000000-0000-4000-8000-000000000002';
    await ensureEntry(db, { id: other, responsible_id: null });
    await pg.query(`update pipeline_entries set responsible_id = $2 where lead_id = $1`, [other, someone]);
    await openLeadConversation(db, other, owner);
    expect((await getEntry(db, other))?.responsible_id).toBe(someone);
  });

  it('quem abre sem ser membro (administrador da plataforma) não vira responsável, e a conversa abre', async () => {
    const id = await mkLead();
    await ensureEntry(db, { id, responsible_id: null });
    const out = await openLeadConversation(db, id, '00000000-0000-4000-8000-00000000abcd');
    expect('contactId' in out).toBe(true);
    expect((await getEntry(db, id))?.responsible_id).toBeNull();
  });

  it('sem celular dá erro', async () => {
    const id = await mkLead({ phone: null });
    expect(await openLeadConversation(db, id, owner)).toEqual({ error: NO_LEAD_PHONE });
    expect(NO_LEAD_PHONE).toBe('Este lead não tem celular. Adicione um número.');
  });
});

describe('unsentMaterialIn', () => {
  it('acha no texto os links do material ainda não enviados (reenvio de uma mensagem que falhou)', async () => {
    const id = await mkLead({ page: PAGE, loom: LOOM });
    const out = await prepareMaterial(db, id, BASE);
    if ('error' in out) throw new Error(out.error);
    expect((await unsentMaterialIn(db, out.text)).sort()).toEqual([...out.linkIds].sort());
    await markMaterialSent(db, id, [out.linkIds[0]!], { messageId: undefined }, owner);
    // O já enviado não conta de novo (não reescreve o envio); um id que não existe também não.
    expect(await unsentMaterialIn(db, out.text)).toEqual([out.linkIds[1]]);
    expect(await unsentMaterialIn(db, `${BASE}/api/m/00000000-0000-4000-8000-00000000ffff`)).toEqual([]);
    expect(await unsentMaterialIn(db, 'sem link')).toEqual([]);
  });
});

