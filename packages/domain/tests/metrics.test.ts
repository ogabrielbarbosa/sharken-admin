import { describe, expect, it } from 'vitest';
import { buildPendencies, commercialFunnel, pendencyHref, summarizeResults, type ResultRow } from '../src/metrics';
import { selectExpired, shouldDeleteLead } from '../src/retention';

const row = (over: Partial<ResultRow> = {}): ResultRow => ({
  flow: 'sem_site', business_type: 'pet shop', contacted: true, opened: true, replied: false, sold: false, ...over,
});

describe('summarizeResults', () => {
  const out = summarizeResults([
    row({ replied: true, sold: true }),
    row({ flow: 'melhorar_site', business_type: 'dentista', opened: false }),
    row({ contacted: false, opened: false }),
  ]);
  it('conta cada lead uma vez e deixa descartados fora dos contatos', () => {
    expect(out.totals).toMatchObject({ contacts: 2, opens: 1, replies: 1, sales: 1 });
  });
  it('agrupa por fluxo e por tipo de negócio', () => {
    expect(out.byFlow.find((s) => s.key === 'sem_site')).toMatchObject({ contacts: 1, sales: 1 });
    expect(out.byBusinessType.find((s) => s.key === 'dentista')).toMatchObject({ contacts: 1, opens: 0 });
  });
});

describe('commercialFunnel', () => {
  const funnel = commercialFunnel(['novo_lead', 'novo_lead', 'em_conversa', 'ganho', null, undefined]);
  it('conta por etapa da Comercial, na ordem, ignorando quem não está na pipeline', () => {
    expect(funnel.map((s) => s.label)).toEqual(['Novo lead', 'Tentando contato', 'Em conversa', 'Qualificado', 'Material enviado', 'Negociação', 'Ganho', 'Perdido']);
    expect(funnel.map((s) => s.count)).toEqual([2, 0, 1, 0, 0, 0, 1, 0]);
  });
  it('a taxa é a parte do total na pipeline', () => {
    expect(funnel[0].rate).toBe(50);
    expect(funnel[2].rate).toBe(25);
    expect(commercialFunnel([]).every((s) => s.count === 0 && s.rate === null)).toBe(true);
  });
});

describe('pendências', () => {
  const leads = [
    { batch_id: 'a', commercial: 'novo_lead' },
    { batch_id: 'b', commercial: 'novo_lead' },
    { batch_id: 'a', commercial: 'em_conversa' },
    { batch_id: 'a', commercial: 'perdido' },
    { batch_id: 'a', commercial: null },
  ] as never;
  const list = buildPendencies({ leads, crm: { hoje: 3, novos: 0, em_conversa: 1 }, overdueCharges: 2 });
  it('conta só o que precisa de ação', () => {
    expect(list.find((p) => p.kind === 'hoje')?.count).toBe(3);
    expect(list.find((p) => p.kind === 'em_conversa')?.count).toBe(1);
    expect(list.find((p) => p.kind === 'novos')).toBeUndefined();
    expect(list.find((p) => p.kind === 'revisar')?.count).toBe(2);
    expect(list.find((p) => p.kind === 'cobranca')?.count).toBe(2);
  });
  it('abre a caixa do CRM, o batch ou a lista filtrada', () => {
    expect(pendencyHref(list.find((p) => p.kind === 'hoje')!)).toBe('/painel/crm?aba=pendente');
    expect(pendencyHref(list.find((p) => p.kind === 'em_conversa')!)).toBe('/painel/crm?aba=aberto');
    expect(pendencyHref(list.find((p) => p.kind === 'revisar')!)).toBe('/painel/leads?etapa=novo_lead');
    expect(pendencyHref(list.find((p) => p.kind === 'cobranca')!)).toBe('/painel/clientes?situacao=em_atraso');
  });
  it('abre direto com um só batch', () => {
    const one = buildPendencies({ leads: [{ batch_id: 'a', commercial: 'novo_lead' }], crm: { hoje: 0, novos: 0, em_conversa: 0 }, overdueCharges: 0 });
    expect(pendencyHref(one[0])).toBe('/painel/leads?batch=a&etapa=novo_lead');
    const loose = buildPendencies({ leads: [{ batch_id: null, commercial: 'novo_lead' }], crm: { hoje: 0, novos: 0, em_conversa: 0 }, overdueCharges: 0 });
    expect(pendencyHref(loose[0])).toBe('/painel/leads?batch=sem&etapa=novo_lead');
  });
});

describe('retenção', () => {
  const now = new Date('2026-11-06T12:00:00Z');
  const ago = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
  const lead = (over = {}) => ({ stage: 'descartado', commercial: 'perdido', created_at: ago(400), contacted_at: ago(181), follow_up_at: null, responded_at: null, hasClient: false, hasContact: false, ...over }) as never;
  it('remove lead sem resposta depois de 180 dias', () => {
    expect(shouldDeleteLead(lead(), now)).toBe(true);
    expect(shouldDeleteLead(lead({ contacted_at: ago(179) }), now)).toBe(false);
  });
  it('conta o prazo a partir do follow-up, se houver', () => {
    expect(shouldDeleteLead(lead({ follow_up_at: ago(10) }), now)).toBe(false);
  });
  it('usa a criação para quem nunca foi contatado', () => {
    expect(shouldDeleteLead(lead({ stage: 'revisar', commercial: 'novo_lead', contacted_at: null, created_at: ago(181) }), now)).toBe(true);
    expect(shouldDeleteLead(lead({ stage: 'revisar', commercial: 'novo_lead', contacted_at: null, created_at: ago(5) }), now)).toBe(false);
  });
  it('preserva quem respondeu ou virou cliente', () => {
    expect(shouldDeleteLead(lead({ responded_at: ago(300) }), now)).toBe(false);
    expect(shouldDeleteLead(lead({ hasClient: true }), now)).toBe(false);
  });
  it('preserva quem está em Em conversa ou depois, menos Perdido', () => {
    for (const commercial of ['em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho']) {
      expect(shouldDeleteLead(lead({ commercial, contacted_at: null }), now)).toBe(false);
    }
    expect(shouldDeleteLead(lead({ commercial: 'perdido', contacted_at: null }), now)).toBe(true);
  });
  it('ainda expira quem só está em Novo lead ou Tentando contato, ou fora da pipeline', () => {
    for (const commercial of ['novo_lead', 'tentando_contato', null]) expect(shouldDeleteLead(lead({ commercial }), now)).toBe(true);
  });
  it('preserva quem tem contato no CRM, mesmo em Novo lead sem resposta', () => {
    expect(shouldDeleteLead(lead({ commercial: 'novo_lead', hasContact: true }), now)).toBe(false);
    expect(shouldDeleteLead(lead({ commercial: 'novo_lead', hasContact: false }), now)).toBe(true);
  });
});

describe('selectExpired (mapeamento do cron)', () => {
  const base = { created_at: ago0(400), contacted_at: null, follow_up_at: null, responded_at: null };
  function ago0(d: number) { return new Date(new Date('2026-11-06T12:00:00Z').getTime() - d * 86_400_000).toISOString(); }
  const now = new Date('2026-11-06T12:00:00Z');
  it('lê os embeds (lista ou objeto) e protege cliente e contato', () => {
    const rows = [
      { id: 'velho', ...base, clients: [], contacts: [], entries: [{ stage: 'novo_lead' as const }] },
      { id: 'contato', ...base, clients: [], contacts: [{ id: 'c' }], entries: { stage: 'novo_lead' as const } },
      { id: 'cliente', ...base, clients: { id: 'x' }, contacts: [], entries: [] },
      { id: 'conversa', ...base, clients: [], contacts: [], entries: [{ stage: 'em_conversa' as const }] },
    ];
    expect(selectExpired(rows, now).expired.map((r) => r.id)).toEqual(['velho']);
  });
  it('pula a linha cujo embed não veio', () => {
    const rows = [{ id: 'a', ...base, clients: [], entries: [] }, { id: 'b', ...base, clients: [], contacts: [] }];
    const out = selectExpired(rows, now);
    expect(out.expired).toEqual([]);
    expect(out.skipped.map((r) => r.id)).toEqual(['a', 'b']);
  });
});
