import type { PGlite } from '@electric-sql/pglite';
import type { CommercialStage, LeadStage } from '@lps/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/client';
import { listAllLeads } from '../src/lead-list';
import { migratedDb } from './migrated-db';

let pg: PGlite;
let db: Db;
let batchA: string;
let batchB: string;
let n = 0;

const mkBatch = async (key: string) =>
  (await pg.query<{ id: string }>(`insert into batches (location, location_key, business_type, quantity, criteria) values ($1, $1, 'padaria', 5, '{}') returning id`, [key])).rows[0]!.id;

/** Lead do batch (o gatilho do banco já cria o vínculo em batch_leads) e, opcionalmente, com a entrada na Comercial. */
async function mkLead(batchId: string | null, stage: LeadStage, entry?: CommercialStage) {
  n += 1;
  const id = (await pg.query<{ id: string }>(`insert into leads (place_id, name, stage, batch_id) values ($1, $2, $3, $4) returning id`, [`ll-${n}`, `Lead ${n}`, stage, batchId])).rows[0]!.id;
  if (entry) await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) select workspace_id, id, $2 from leads where id = $1`, [id, entry]);
  return id;
}

let conversa: string;
let novo: string;
let outroBatch: string;
let analisando: string;
let solto: string;

beforeAll(async () => {
  ({ pg, db } = await migratedDb());
  batchA = await mkBatch('a');
  batchB = await mkBatch('b');
  conversa = await mkLead(batchA, 'revisar', 'em_conversa');
  novo = await mkLead(batchA, 'revisar', 'novo_lead');
  analisando = await mkLead(batchA, 'analisando');
  outroBatch = await mkLead(batchB, 'revisar', 'em_conversa');
  solto = await mkLead(null, 'revisar', 'em_conversa');
}, 30000);

describe('listAllLeads', () => {
  it('filtra pela etapa da Comercial e devolve a entrada de cada lead', async () => {
    const { leads, total } = await listAllLeads(db, { commercial: ['em_conversa'], page: 1 });
    expect(leads.map((l) => l.id).sort()).toEqual([conversa, outroBatch, solto].sort());
    expect(total).toBe(3);
    expect(leads.every((l) => l.entry?.stage === 'em_conversa')).toBe(true);
  });

  it('junta o filtro do batch com o da etapa', async () => {
    const { leads } = await listAllLeads(db, { batchIds: [batchA], commercial: ['em_conversa'], page: 1 });
    expect(leads.map((l) => l.id)).toEqual([conversa]);
  });

  it('sem filtro de etapa, traz quem ainda não tem entrada com `entry` nulo', async () => {
    const { leads, total } = await listAllLeads(db, { batchIds: [batchA], page: 1 });
    expect(total).toBe(3);
    const byId = Object.fromEntries(leads.map((l) => [l.id, l]));
    expect(byId[analisando]!.entry).toBeNull();
    expect(byId[novo]!.entry).toEqual({ stage: 'novo_lead' });
    expect(byId[novo]!.found).toEqual([{ batch_id: batchA }]);
  });

  it('`ids` limita aos leads pedidos', async () => {
    const { leads, total } = await listAllLeads(db, { ids: [novo, solto], page: 1 });
    expect(leads.map((l) => l.id).sort()).toEqual([novo, solto].sort());
    expect(total).toBe(2);
    expect(await listAllLeads(db, { ids: [], page: 1 })).toEqual({ leads: [], total: 0 });
  });

  it('sem batch e com etapa: só os soltos naquela etapa', async () => {
    const { leads } = await listAllLeads(db, { noBatch: true, commercial: ['em_conversa'], page: 1 });
    expect(leads.map((l) => l.id)).toEqual([solto]);
  });
});
