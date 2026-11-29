import { describe, expect, it } from 'vitest';
import type { CommercialStage } from '@lps/domain';
import { daysInStage, groupEntries, materialOpened, pipelineHref } from '@/lib/commercial-board';

const entry = (id: string, stage: CommercialStage, at: string, score: number | null = null) => ({ id, stage, stage_changed_at: at, lead: { score } });

describe('groupEntries', () => {
  it('põe cada entrada na sua coluna, com todas as etapas presentes', () => {
    const out = groupEntries([entry('a', 'novo_lead', '2026-11-01T00:00:00Z'), entry('b', 'perdido', '2026-11-01T00:00:00Z')]);
    expect(Object.keys(out)).toEqual(['novo_lead', 'tentando_contato', 'em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho', 'perdido']);
    expect(out.novo_lead.map((e) => e.id)).toEqual(['a']);
    expect(out.perdido.map((e) => e.id)).toEqual(['b']);
    expect(out.ganho).toEqual([]);
  });

  it('Novo lead pela pontuação (maior primeiro, sem pontuação no fim, empate pelo mais antigo)', () => {
    const out = groupEntries([
      entry('sem', 'novo_lead', '2026-11-01T00:00:00Z'),
      entry('baixo', 'novo_lead', '2026-11-01T00:00:00Z', 40),
      entry('alto-novo', 'novo_lead', '2026-11-05T00:00:00Z', 90),
      entry('alto-antigo', 'novo_lead', '2026-11-02T00:00:00Z', 90),
    ]);
    expect(out.novo_lead.map((e) => e.id)).toEqual(['alto-antigo', 'alto-novo', 'baixo', 'sem']);
  });

  it('as outras colunas pelo tempo na etapa, o mais antigo primeiro (a pontuação não conta)', () => {
    const out = groupEntries([
      entry('recente', 'em_conversa', '2026-11-20T00:00:00Z', 99),
      entry('antigo', 'em_conversa', '2026-11-02T00:00:00Z', 10),
      entry('meio', 'em_conversa', '2026-11-10T00:00:00Z'),
    ]);
    expect(out.em_conversa.map((e) => e.id)).toEqual(['antigo', 'meio', 'recente']);
  });
});

describe('daysInStage', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  it('conta dias inteiros', () => {
    expect(daysInStage('2026-11-29T08:00:00Z', now)).toBe('Na etapa desde hoje');
    expect(daysInStage('2026-11-28T10:00:00Z', now)).toBe('1 dia na etapa');
    expect(daysInStage('2026-11-17T12:00:00Z', now)).toBe('12 dias na etapa');
  });
  it('data no futuro (relógio adiantado) não fica negativa', () => {
    expect(daysInStage('2026-11-30T12:00:00Z', now)).toBe('Na etapa desde hoje');
  });
});

describe('materialOpened', () => {
  it('só conta links enviados; enviado sem clique vira lista vazia ("Não abriu")', () => {
    const out = materialOpened([
      { lead_id: 'l1', kind: 'pagina', sent_at: '2026-11-20T00:00:00Z', first_clicked_at: null },
      { lead_id: 'l2', kind: 'pagina', sent_at: null, first_clicked_at: '2026-11-21T00:00:00Z' },
    ]);
    expect(out).toEqual({ l1: [] });
  });

  it('primeiro clique de cada material, página antes do vídeo', () => {
    const out = materialOpened([
      { lead_id: 'l1', kind: 'video', sent_at: '2026-11-20T00:00:00Z', first_clicked_at: '2026-11-22T00:00:00Z' },
      { lead_id: 'l1', kind: 'pagina', sent_at: '2026-11-25T00:00:00Z', first_clicked_at: '2026-11-26T00:00:00Z' },
      { lead_id: 'l1', kind: 'pagina', sent_at: '2026-11-20T00:00:00Z', first_clicked_at: '2026-11-21T00:00:00Z' },
    ]);
    expect(out.l1).toEqual([{ kind: 'pagina', at: '2026-11-21T00:00:00Z' }, { kind: 'video', at: '2026-11-22T00:00:00Z' }]);
  });
});

describe('pipelineHref', () => {
  it('mantém os filtros e abre o lead (com o material só junto do lead)', () => {
    expect(pipelineHref({})).toBe('/painel/pipeline');
    expect(pipelineHref({ origem: 'manual', responsavel: 'u1' }, { lead: 'l1' })).toBe('/painel/pipeline?origem=manual&responsavel=u1&lead=l1');
    expect(pipelineHref({ origem: 'b1' }, { lead: 'l1', material: 'video' })).toBe('/painel/pipeline?origem=b1&lead=l1&material=video');
    expect(pipelineHref({}, { material: 'pagina' })).toBe('/painel/pipeline');
  });
});
