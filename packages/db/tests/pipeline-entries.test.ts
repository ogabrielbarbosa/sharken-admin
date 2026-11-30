import type { PGlite } from '@electric-sql/pglite';
import { DISCARD_REASON, type CommercialStage, type LeadStage } from '@lps/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/client';
import { getLead, moveLead } from '../src/leads';
import { discardFromPipeline } from '../src/pipeline';
import { advanceEntry, ensureEntry, ensureMissingEntries, getEntry, listEntries, moveEntry, setEntryResponsible } from '../src/pipeline-entries';
import { migratedDb } from './migrated-db';

let pg: PGlite;
let db: Db;
let batchId: string;
let n = 0;
const owner = '00000000-0000-4000-8000-000000000001';

beforeAll(async () => {
  ({ pg, db } = await migratedDb());
  batchId = (await pg.query<{ id: string }>(`insert into batches (location, location_key, business_type, quantity, criteria) values ('Rio', 'rio', 'padaria', 5, '{}') returning id`)).rows[0]!.id;
  const ws = (await pg.query<{ id: string }>(`select id from workspaces where slug = 'sharken'`)).rows[0]!.id;
  await pg.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing`, [ws, owner]);
}, 30000);

async function mkLead(stage: LeadStage = 'revisar', withBatch = true) {
  n += 1;
  return (await pg.query<{ id: string }>(
    `insert into leads (place_id, name, stage, batch_id) values ($1, $2, $3, $4) returning id`,
    [`pe-${n}`, `Lead ${n}`, stage, withBatch ? batchId : null],
  )).rows[0]!.id;
}

async function mkEntry(stage: CommercialStage, leadStage: LeadStage = 'revisar') {
  const id = await mkLead(leadStage);
  await pg.query(`insert into pipeline_entries (workspace_id, lead_id, stage) select workspace_id, id, $2 from leads where id = $1`, [id, stage]);
  return id;
}

async function mkContact(leadId: string, status: string) {
  n += 1;
  return (await pg.query<{ id: string }>(
    `insert into contacts (name, phone_e164, origin, status, lead_id) values ('C', $1, 'manual', $2, $3) returning id`,
    [`55219${String(20000000 + n)}`, status, leadId],
  )).rows[0]!.id;
}

const contactStatus = async (id: string) => (await pg.query<{ status: string }>(`select status from contacts where id = $1`, [id])).rows[0]!.status;
const stageEvents = async (leadId: string) =>
  (await pg.query<{ data: { pipeline: string; from: string | null; to: string; by: string | null; automatico: boolean } }>(
    `select data from events where lead_id = $1 and type = 'pipeline_etapa' order by created_at, ctid`, [leadId])).rows.map((r) => r.data);

describe('ensureEntry', () => {
  it('cria uma vez só, em novo_lead, com o evento', async () => {
    const id = await mkLead();
    const a = await ensureEntry(db, { id, responsible_id: null }, { by: owner });
    const b = await ensureEntry(db, { id, responsible_id: null });
    expect(a.id).toBe(b.id);
    expect(a.stage).toBe('novo_lead');
    expect((await pg.query(`select 1 from pipeline_entries where lead_id = $1`, [id])).rows).toHaveLength(1);
    expect(await stageEvents(id)).toEqual([{ pipeline: 'comercial', from: null, to: 'novo_lead', by: owner, automatico: true }]);
  });
});

describe('moveEntry', () => {
  it('em qualificado não lê o Instagram sozinho (só pelo botão da ficha)', async () => {
    const id = await mkEntry('em_conversa');
    const entry = await moveEntry(db, id, 'qualificado', { by: owner, automatico: false });
    expect(entry.stage).toBe('qualificado');
    const jobs = (await pg.query(`select 1 from jobs where type = 'instagram_media' and payload->>'lead_id' = $1`, [id])).rows;
    expect(jobs).toHaveLength(0);
    expect(await stageEvents(id)).toEqual([{ pipeline: 'comercial', from: 'em_conversa', to: 'qualificado', by: owner, automatico: false }]);
  });

  it('em ganho fecha só os contatos que responderam; quem nunca respondeu e o não contatar ficam', async () => {
    const id = await mkEntry('negociacao');
    const talking = await mkContact(id, 'em_conversa');
    await pg.query(`update contacts set responded_at = now() where id = $1`, [talking]);
    const silent = await mkContact(id, 'contatado');
    const followUp = await mkContact(id, 'follow_up');
    const blocked = await mkContact(id, 'nao_contatar');
    await moveEntry(db, id, 'ganho', { by: owner, automatico: false });
    expect(await contactStatus(talking)).toBe('fechado');
    expect(await contactStatus(silent)).toBe('contatado');
    expect(await contactStatus(followUp)).toBe('follow_up');
    expect(await contactStatus(blocked)).toBe('nao_contatar');
  });

  it('saída manual de perdido só reabre os números que o Perdido da entrada marcou; o perdido um a um fica', async () => {
    const id = await mkEntry('em_conversa');
    const wrong = await mkContact(id, 'perdido');
    const active = await mkContact(id, 'contatado');
    await moveEntry(db, id, 'perdido', { by: owner, automatico: false, lostReason: 'Sem verba' });
    expect(await contactStatus(active)).toBe('perdido');
    await moveEntry(db, id, 'em_conversa', { by: owner, automatico: false });
    expect(await contactStatus(active)).toBe('contatado');
    expect(await contactStatus(wrong)).toBe('perdido');
  });

  it('saída manual de ganho reabre o fechado pelo contrato e os que o Ganho fechou; perdido um a um fica', async () => {
    const id = await mkEntry('negociacao');
    const closer = await mkContact(id, 'fechado');
    await pg.query(`update contacts set responded_at = now() where id = $1`, [closer]);
    const other = await mkContact(id, 'em_conversa');
    await pg.query(`update contacts set responded_at = now() where id = $1`, [other]);
    const wrong = await mkContact(id, 'perdido');
    const silent = await mkContact(id, 'contatado');
    await moveEntry(db, id, 'ganho', { by: null, automatico: true });
    expect(await contactStatus(other)).toBe('fechado');
    await moveEntry(db, id, 'negociacao', { by: owner, automatico: false });
    expect(await contactStatus(closer)).toBe('em_conversa');
    expect(await contactStatus(other)).toBe('em_conversa');
    expect(await contactStatus(wrong)).toBe('perdido');
    expect(await contactStatus(silent)).toBe('contatado');
  });

  it('em perdido os contatos viram perdido e o motivo fica gravado; ao sair, o motivo some', async () => {
    const id = await mkEntry('em_conversa');
    const c = await mkContact(id, 'contatado');
    const lost = await moveEntry(db, id, 'perdido', { by: owner, automatico: false, lostReason: 'Sem verba' });
    expect(lost.lost_reason).toBe('Sem verba');
    expect(await contactStatus(c)).toBe('perdido');
    const back = await moveEntry(db, id, 'em_conversa', { by: owner, automatico: false });
    expect(back.lost_reason).toBeNull();
  });

  it('saída manual de perdido: quem respondeu volta para em_conversa, os outros para contatado; não contatar fica', async () => {
    const id = await mkEntry('perdido');
    const answered = await mkContact(id, 'perdido');
    await pg.query(`update contacts set responded_at = now() where id = $1`, [answered]);
    const silent = await mkContact(id, 'perdido');
    const blocked = await mkContact(id, 'nao_contatar');
    await moveEntry(db, id, 'negociacao', { by: owner, automatico: false });
    expect(await contactStatus(answered)).toBe('em_conversa');
    expect(await contactStatus(silent)).toBe('contatado');
    expect(await contactStatus(blocked)).toBe('nao_contatar');
    expect((await pg.query(`select status_at from contacts where id = $1`, [silent])).rows[0]).toMatchObject({ status_at: expect.anything() });
    // O gatilho do chat grava o log com o autor (changed_by) e zera a coluna.
    const log = (await pg.query<{ sent_by: string | null }>(
      `select sent_by from messages where contact_id = $1 and direction = 'log' and meta->'log'->>'to' = 'contatado'`, [silent])).rows;
    expect(log.map((r) => r.sent_by)).toEqual([owner]);
  });

  it('saída manual de ganho reabre os contatos fechados; de ganho para perdido eles viram perdido', async () => {
    const id = await mkEntry('ganho');
    const closed = await mkContact(id, 'fechado');
    await moveEntry(db, id, 'material_enviado', { by: owner, automatico: false });
    expect(await contactStatus(closed)).toBe('contatado');

    const other = await mkEntry('ganho');
    const closed2 = await mkContact(other, 'fechado');
    await moveEntry(db, other, 'perdido', { by: owner, automatico: false });
    expect(await contactStatus(closed2)).toBe('perdido');
  });

  it('saída automática de perdido não mexe nos contatos', async () => {
    const id = await mkEntry('perdido');
    const c = await mkContact(id, 'perdido');
    await moveEntry(db, id, 'em_conversa', { by: null, automatico: true });
    expect(await contactStatus(c)).toBe('perdido');
  });
});

describe('advanceEntry', () => {
  it('resposta em material_enviado não muda nada', async () => {
    const id = await mkEntry('material_enviado');
    expect(await advanceEntry(db, id, 'resposta')).toBeNull();
    expect((await getEntry(db, id))?.stage).toBe('material_enviado');
    expect(await stageEvents(id)).toEqual([]);
  });

  it('primeiro envio em lead revisar sem entrada: cria e vai para tentando_contato', async () => {
    const id = await mkLead('revisar');
    const entry = await advanceEntry(db, id, 'primeiro_envio', owner);
    expect(entry?.stage).toBe('tentando_contato');
    expect((await stageEvents(id)).map((e) => [e.from, e.to, e.automatico])).toEqual([[null, 'novo_lead', true], ['novo_lead', 'tentando_contato', true]]);
  });

  it('não cria entrada para lead em analisando', async () => {
    const id = await mkLead('analisando');
    expect(await advanceEntry(db, id, 'primeiro_envio')).toBeNull();
    expect(await getEntry(db, id)).toBeNull();
  });
});

describe('moveLead e a entrada', () => {
  it('revisar cria a entrada em novo_lead', async () => {
    const id = await mkLead('analisando');
    await moveLead(db, { id, stage: 'analisando' }, 'revisar');
    expect((await getEntry(db, id))?.stage).toBe('novo_lead');
  });

  it('descartar pela pipeline: entrada perdida com o motivo e lead descartado; restaurar volta para novo_lead', async () => {
    const id = await mkEntry('tentando_contato');
    expect(await discardFromPipeline(db, id, owner)).toBe(true);
    const entry = await getEntry(db, id);
    expect(entry?.stage).toBe('perdido');
    expect(entry?.lost_reason).toBe(DISCARD_REASON);
    expect((await getLead(db, id))?.stage).toBe('descartado');
    expect(await stageEvents(id)).toEqual([{ pipeline: 'comercial', from: 'tentando_contato', to: 'perdido', by: owner, automatico: false, contatos: [] }]);

    await moveLead(db, { id, stage: 'descartado' }, 'revisar');
    const back = await getEntry(db, id);
    expect(back?.stage).toBe('novo_lead');
    expect(back?.lost_reason).toBeNull();
    expect((await stageEvents(id)).map((e) => e.to)).toEqual(['perdido', 'novo_lead']);
  });

  it('descartar lead em revisar sem entrada: cria a entrada e ela fica perdida pelo descarte', async () => {
    const id = await mkLead('revisar');
    expect(await discardFromPipeline(db, id, owner)).toBe(true);
    const entry = await getEntry(db, id);
    expect(entry?.stage).toBe('perdido');
    expect(entry?.lost_reason).toBe(DISCARD_REASON);
    expect((await getLead(db, id))?.stage).toBe('descartado');
  });

  it('descartar não mexe em ganho, perdido nem em lead fora da Comercial', async () => {
    const won = await mkEntry('ganho');
    expect(await discardFromPipeline(db, won, owner)).toBe(false);
    expect((await getEntry(db, won))?.stage).toBe('ganho');
    const analysing = await mkLead('analisando');
    expect(await discardFromPipeline(db, analysing, owner)).toBe(false);
    expect(await getEntry(db, analysing)).toBeNull();
    expect((await getLead(db, analysing))?.stage).toBe('analisando');
  });

  it('descartado que volta pela reanálise (analisando → revisar) traz a entrada de volta a novo_lead; perdido por outro motivo fica', async () => {
    const id = await mkEntry('perdido', 'analisando');
    await pg.query(`update pipeline_entries set lost_reason = $2 where lead_id = $1`, [id, DISCARD_REASON]);
    await moveLead(db, { id, stage: 'analisando' }, 'revisar');
    const back = await getEntry(db, id);
    expect(back?.stage).toBe('novo_lead');
    expect(back?.lost_reason).toBeNull();

    const other = await mkEntry('perdido', 'analisando');
    await pg.query(`update pipeline_entries set lost_reason = 'Sem verba' where lead_id = $1`, [other]);
    await moveLead(db, { id: other, stage: 'analisando' }, 'revisar');
    expect((await getEntry(db, other))?.stage).toBe('perdido');
  });

  it('não contatar leva a entrada para perdido', async () => {
    const id = await mkEntry('em_conversa');
    await moveLead(db, { id, stage: 'revisar' }, 'nao_contatar');
    expect((await getEntry(db, id))?.stage).toBe('perdido');
  });

  it('o descarte da análise não cria entrada', async () => {
    const id = await mkLead('analisando');
    await moveLead(db, { id, stage: 'analisando' }, 'descartado');
    expect(await getEntry(db, id)).toBeNull();
  });
});

describe('moveEntry com a etapa mudada no meio', () => {
  it('não sobrescreve, nem registra, nem mexe nos contatos quando outra chamada já mudou a etapa', async () => {
    const id = await mkEntry('novo_lead');
    const c = await mkContact(id, 'em_conversa');
    // A primeira leitura da entrada vê novo_lead; logo depois outra chamada leva para em_conversa.
    let first = true;
    const racing = new Proxy(db, {
      get(target, prop) {
        if (prop !== 'from') return Reflect.get(target, prop);
        return (table: string) => {
          const q = target.from(table);
          if (table !== 'pipeline_entries' || !first) return q;
          first = false;
          const wrapped: object = new Proxy(q, {
            get(qt, p) {
              const v = Reflect.get(qt, p);
              // Os métodos encadeados devolvem o próprio construtor: mantém o embrulho.
              if (p !== 'then') return typeof v === 'function' ? (...a: unknown[]) => { const r = (v as Function).apply(qt, a); return r === qt ? wrapped : r; } : v;
              return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) => (v as Function).call(qt, async (r: unknown) => {
                await pg.query(`update pipeline_entries set stage = 'em_conversa' where lead_id = $1`, [id]);
                return res(r);
              }, rej);
            },
          });
          return wrapped;
        };
      },
    }) as Db;
    const got = await moveEntry(racing, id, 'perdido', { by: owner, automatico: false, lostReason: 'x' });
    expect(got.stage).toBe('em_conversa');
    expect(await stageEvents(id)).toEqual([]);
    expect(await contactStatus(c)).toBe('em_conversa');
  });
});

describe('listEntries e responsável', () => {
  it('origin manual só traz lead sem batch', async () => {
    const manual = await mkLead('revisar', false);
    await ensureEntry(db, { id: manual, responsible_id: null });
    const fromBatch = await mkEntry('novo_lead');
    const manualIds = (await listEntries(db, { origin: 'manual' })).map((e) => e.lead.id);
    expect(manualIds).toContain(manual);
    expect(manualIds).not.toContain(fromBatch);
    const batchIds = (await listEntries(db, { origin: batchId })).map((e) => e.lead_id);
    expect(batchIds).toContain(fromBatch);
    expect(batchIds).not.toContain(manual);
  });

  it('ensureMissingEntries cria a entrada de quem está em revisar sem ela, e só uma vez', async () => {
    const orphan = await mkLead('revisar');
    const analysing = await mkLead('analisando');
    const existing = await mkEntry('em_conversa');
    expect(await ensureMissingEntries(db)).toBeGreaterThanOrEqual(1);
    expect((await getEntry(db, orphan))?.stage).toBe('novo_lead');
    expect(await getEntry(db, analysing)).toBeNull();
    expect((await getEntry(db, existing))?.stage).toBe('em_conversa');
    expect(await ensureMissingEntries(db)).toBe(0);
    expect((await listEntries(db)).map((e) => e.lead_id)).toContain(orphan);
  });

  it('setEntryResponsible grava e registra a troca; o filtro por responsável funciona', async () => {
    const id = await mkEntry('novo_lead');
    await setEntryResponsible(db, id, owner, owner);
    expect((await getEntry(db, id))?.responsible_id).toBe(owner);
    const ev = (await pg.query(`select from_id, to_id, by_id from responsible_events where lead_id = $1`, [id])).rows;
    expect(ev).toEqual([{ from_id: null, to_id: owner, by_id: owner }]);
    expect((await listEntries(db, { responsible: owner })).map((e) => e.lead_id)).toEqual([id]);
  });
});
