import { describe, expect, it } from 'vitest';
import { canDiscard, canMoveManually, isQualifiedOrLater, legacyStage, nextCommercialStage, stageAfter } from '../src/pipelines';

describe('pipelines', () => {
  it('nextCommercialStage segue a ordem do quadro e para em Ganho e Perdido', () => {
    expect(nextCommercialStage('novo_lead')).toBe('tentando_contato');
    expect(nextCommercialStage('qualificado')).toBe('material_enviado');
    expect(nextCommercialStage('negociacao')).toBe('ganho');
    expect(nextCommercialStage('ganho')).toBeNull();
    expect(nextCommercialStage('perdido')).toBeNull();
  });

  it('primeiro envio só avança de novo_lead', () => {
    expect(stageAfter('novo_lead', 'primeiro_envio')).toBe('tentando_contato');
    expect(stageAfter('em_conversa', 'primeiro_envio')).toBeNull();
  });
  it('resposta leva novo_lead, tentando_contato e perdido para em_conversa, e não volta etapas à frente', () => {
    expect(stageAfter('novo_lead', 'resposta')).toBe('em_conversa');
    expect(stageAfter('tentando_contato', 'resposta')).toBe('em_conversa');
    expect(stageAfter('perdido', 'resposta')).toBe('em_conversa');
    for (const s of ['em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho'] as const) expect(stageAfter(s, 'resposta')).toBeNull();
  });
  it('material enviado avança de qualquer etapa antes dele, menos ganho/perdido', () => {
    expect(stageAfter('em_conversa', 'material_enviado')).toBe('material_enviado');
    expect(stageAfter('qualificado', 'material_enviado')).toBe('material_enviado');
    expect(stageAfter('negociacao', 'material_enviado')).toBeNull();
    expect(stageAfter('ganho', 'material_enviado')).toBeNull();
  });
  it('fechou vai para ganho de qualquer etapa; parou vai para perdido de qualquer etapa menos ganho', () => {
    expect(stageAfter('negociacao', 'fechou')).toBe('ganho');
    expect(stageAfter('ganho', 'fechou')).toBeNull();
    expect(stageAfter('em_conversa', 'parou')).toBe('perdido');
    expect(stageAfter('ganho', 'parou')).toBeNull();
    expect(stageAfter('perdido', 'parou')).toBeNull();
  });
  it('canMoveManually exige etapa diferente', () => {
    expect(canMoveManually('novo_lead', 'ganho')).toBe(true);
    expect(canMoveManually('ganho', 'ganho')).toBe(false);
  });
  it('legacyStage segue a tabela da spec', () => {
    expect(legacyStage('revisar', [])).toBe('novo_lead');
    expect(legacyStage('pagina', [])).toBe('novo_lead');
    expect(legacyStage('crm', ['em_conversa'])).toBe('novo_lead');
    expect(legacyStage('crm', ['perdido', 'fechado'])).toBe('ganho');
    expect(legacyStage('vendido', [])).toBe('ganho');
    expect(legacyStage('sem_interesse', [])).toBe('perdido');
    expect(legacyStage('descartado', [])).toBeNull();
    expect(legacyStage('nao_contatar', [])).toBeNull();
    expect(legacyStage('analisando', [])).toBeNull();
  });
  it('descartar: quem está na Comercial e não foi ganho nem perdido; revisar sem entrada também', () => {
    expect(canDiscard('revisar', 'novo_lead')).toBe(true);
    expect(canDiscard('revisar', 'em_conversa')).toBe(true);
    expect(canDiscard('revisar', null)).toBe(true);
    expect(canDiscard('revisar', 'ganho')).toBe(false);
    expect(canDiscard('revisar', 'perdido')).toBe(false);
    expect(canDiscard('pagina', null)).toBe(false);
    expect(canDiscard('analisando', null)).toBe(false);
    expect(canDiscard('descartado', 'perdido')).toBe(false);
    expect(canDiscard('nao_contatar', 'novo_lead')).toBe(false);
  });
  it('Qualificado ou depois: qualificado, material enviado, negociação e ganho', () => {
    for (const s of ['qualificado', 'material_enviado', 'negociacao', 'ganho'] as const) expect(isQualifiedOrLater(s)).toBe(true);
    for (const s of ['novo_lead', 'tentando_contato', 'em_conversa', 'perdido'] as const) expect(isQualifiedOrLater(s)).toBe(false);
    expect(isQualifiedOrLater(null)).toBe(false);
  });
});
