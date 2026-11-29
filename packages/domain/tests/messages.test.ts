import { describe, expect, it } from 'vitest';
import { buildWhatsAppLink, materialText, renderMessage, selectFirstMessage, type MessageTemplates } from '../src/messages';
import { MESSAGES } from '@lps/config/messages';
import { completeLead, improveLead } from './fixtures/leads';

const templates: MessageTemplates = {
  sem_site: 'Oi [nome do negócio] em [cidade]: [link]',
  fora_do_ar: 'Tentei abrir o site da [nome do negócio]: [link]',
  melhorar_site: 'Site da [nome do negócio]: [motivo]. [link]',
  follow_up: 'De novo: [link]',
};
const vars = { link: 'https://x.co/p/a' };

describe('buildWhatsAppLink', () => {
  it('mantém &, acentos e quebras de linha', () => {
    const text = 'Oi, Pão & Café!\nVeja: https://x.co/p/a';
    const link = buildWhatsAppLink('5511987654321', text);
    expect(link.startsWith('https://wa.me/5511987654321?text=')).toBe(true);
    expect(new URL(link).searchParams.get('text')).toBe(text);
  });
});

describe('renderMessage', () => {
  it('preenche os campos', () => {
    expect(renderMessage('Oi [nome do negócio]', { nome: 'Pet', cidade: '', tipo: '', motivo: '', link: '' })).toBe('Oi Pet');
  });
  it('lança erro se um campo ficar sem valor', () => {
    expect(() => renderMessage('Oi [cidade]', { nome: '', cidade: '', tipo: '', motivo: '', link: '' })).toThrow(/cidade/);
    expect(() => renderMessage('Oi [desconhecido]', { nome: 'x', cidade: 'x', tipo: 'x', motivo: 'x', link: 'x' })).toThrow(/desconhecido/);
  });
});

describe('selectFirstMessage', () => {
  it('usa o modelo do fluxo', () => {
    expect(selectFirstMessage(completeLead, templates, vars)).toBe('Oi Pet Shop Patinhas em Campinas: https://x.co/p/a');
  });
  it('usa o modelo próprio para site fora do ar', () => {
    expect(selectFirstMessage({ ...completeLead, site_status: 'fora_do_ar' }, templates, vars)).toContain('Tentei abrir');
  });
  it('coloca o motivo em melhorar site', () => {
    expect(selectFirstMessage(improveLead, templates, vars)).toContain('não funciona bem no celular');
  });
  it('nunca usa o comentário interno', () => {
    expect(selectFirstMessage({ ...improveLead, comment: 'Dona Carla' }, templates, vars)).not.toContain('Carla');
  });
});

describe('MESSAGES', () => {
  it('primeiro contato e follow-up oferecem o material sem link', () => {
    for (const key of ['sem_site', 'fora_do_ar', 'melhorar_site', 'follow_up'] as const) {
      expect(MESSAGES[key]).not.toContain('[link');
      expect(MESSAGES[key]).toContain('[seu nome]');
      expect(MESSAGES[key]).toContain('Se preferir não receber mais mensagens, é só avisar.');
    }
  });
  it('material leva os dois links', () => {
    expect(MESSAGES.material).toContain('[link página]');
    expect(MESSAGES.material).toContain('[link vídeo]');
  });
  it('o primeiro contato renderiza sem link', () => {
    expect(selectFirstMessage(completeLead, MESSAGES, { signer: 'Gabriel' })).toContain('Aqui é o Gabriel');
    expect(selectFirstMessage(improveLead, MESSAGES, { signer: 'Gabriel' })).toContain('não funciona bem no celular');
  });
});

describe('materialText', () => {
  const tpl = 'Oi, [nome do negócio]!\nPágina: [link página]\nVídeo: [link vídeo]';
  it('não interpreta $ do nome nem do link como padrão de substituição', () => {
    expect(materialText({ name: "Bar $& $' $$" }, { pagina: 'https://x.test/$1', video: 'https://v.test/$&' }, tpl)).toBe(
      "Oi, Bar $& $' $$!\nPágina: https://x.test/$1\nVídeo: https://v.test/$&",
    );
  });
  it('tira a linha do material que falta', () => {
    expect(materialText({ name: 'Pet' }, { pagina: 'https://x.test/p' }, tpl)).toBe('Oi, Pet!\nPágina: https://x.test/p');
  });
});
