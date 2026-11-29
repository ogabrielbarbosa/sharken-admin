import { describe, expect, it } from 'vitest';
import { summarizeBatch } from '../src/batch-summary';

const lead = (commercial: string | null, stage = 'revisar') => ({ stage, commercial }) as never;

describe('summarizeBatch', () => {
  it('conta por etapa da Comercial e ignora quem não entrou nela', () => {
    const r = summarizeBatch([lead('novo_lead'), lead('novo_lead'), lead('em_conversa'), lead('perdido', 'descartado'), lead(null, 'analisando')]);
    expect(r.counts).toEqual({ novo_lead: 2, tentando_contato: 0, em_conversa: 1, qualificado: 0, material_enviado: 0, negociacao: 0, ganho: 0, perdido: 1 });
  });
  it('aponta a primeira pendência', () => {
    expect(summarizeBatch([lead('novo_lead'), lead('em_conversa')]).nextAction).toBe('1 para avaliar');
    expect(summarizeBatch([lead('em_conversa'), lead('em_conversa'), lead('material_enviado')]).nextAction).toBe('2 em conversa');
    expect(summarizeBatch([lead('material_enviado')]).nextAction).toBe('1 com material enviado');
    expect(summarizeBatch([lead('ganho'), lead('perdido'), lead('tentando_contato')]).nextAction).toBeNull();
    expect(summarizeBatch([]).nextAction).toBeNull();
  });
});
