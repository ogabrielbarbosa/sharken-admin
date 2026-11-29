import type { PGlite } from '@electric-sql/pglite';
import type { CommercialStage, LeadStage } from '@lps/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/client';
import { commercialStagesOf, listBatchStages, listNoBatchStages } from '../src/leads';
import { listOverviewLeads } from '../src/overview';
import { migratedDb } from './migrated-db';

let pg: PGlite;
let db: Db;
let batch: string;
let n = 0;
const ids: Record<string, string> = {};

async function mkLead(key: string, batchId: string | null, stage: LeadStage, entry?: CommercialStage) {
  n += 1;
  const id = (await pg.query<{ id: string }>(`insert into leads (place_id, name, stage, batch_id) values ($1, $2, $3, $4) returning id`, [`ov-${n}`, `Lead ${n}`, stage, batchId])).rows[0]!.id;
  if (entry) await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) select workspace_id, id, $2 from leads where id = $1`, [id, entry]);
  ids[key] = id;
}

beforeAll(async () => {
  ({ pg, db } = await migratedDb());
  batch = (await pg.query<{ id: string }>(`insert into batches (location, location_key, business_type, quantity, criteria) values ('a', 'a', 'padaria', 5, '{}') returning id`)).rows[0]!.id;
  await mkLead('novo', batch, 'revisar', 'novo_lead');
  await mkLead('conversa', batch, 'completar', 'em_conversa');
  await mkLead('analisando', batch, 'analisando');
  await mkLead('solto', null, 'revisar', 'ganho');
  await mkLead('soltoSem', null, 'analisando');
}, 30000);

describe('etapa da Comercial nas listas', () => {
  it('listBatchStages traz a etapa da entrada, nula sem entrada', async () => {
    const rows = await listBatchStages(db);
    expect(rows.filter((r) => r.batch_id === batch).map((r) => r.commercial).sort()).toEqual(['em_conversa', 'novo_lead', null]);
  });
  it('commercialStagesOf traz a etapa só dos leads pedidos que têm entrada', async () => {
    const map = await commercialStagesOf(db, [ids.novo!, ids.conversa!, ids.analisando!]);
    expect(Object.fromEntries(map)).toEqual({ [ids.novo!]: 'novo_lead', [ids.conversa!]: 'em_conversa' });
    expect((await commercialStagesOf(db, [])).size).toBe(0);
  });
  it('listNoBatchStages traz a etapa da entrada', async () => {
    const rows = await listNoBatchStages(db);
    expect(rows.find((r) => r.id === ids.solto)).toMatchObject({ stage: 'revisar', commercial: 'ganho' });
    expect(rows.find((r) => r.id === ids.soltoSem)?.commercial).toBeNull();
    expect(rows.some((r) => r.id === ids.novo)).toBe(false);
  });
  it('listOverviewLeads traz a etapa da entrada e mantém o batch de origem', async () => {
    const rows = await listOverviewLeads(db);
    expect(rows.find((r) => r.id === ids.conversa)).toMatchObject({ batch_id: batch, commercial: 'em_conversa' });
    expect(rows.find((r) => r.id === ids.analisando)?.commercial).toBeNull();
    expect(rows).toHaveLength(5);
  });
});
