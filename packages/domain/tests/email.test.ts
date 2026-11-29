import { describe, expect, it } from 'vitest';
import {
  EMAIL_TEMPLATES, bouncedAddresses, countsAsClick, extractUrls, fillEmailTemplate, htmlToText, isBounceSender, isZohoAccountsServer, nextActionInDays, parseAddresses,
  parseDuration, parseLocalDateTime, replySubject, stripQuoted, textToEmailHtml, unfilledFields, zohoMailBase,
} from '../src/email';

describe('endereços', () => {
  it('lê nome e endereço, com o escape do Zoho, sem repetir e em minúsculas', () => {
    expect(parseAddresses('&quot;Padaria X&quot; &lt;Contato@PadariaX.com.br&gt;, outro@x.com, contato@padariax.com.br')).toEqual(['contato@padariax.com.br', 'outro@x.com']);
  });
  it('ignora vazio e "Not Provided"', () => {
    expect(parseAddresses(null)).toEqual([]);
    expect(parseAddresses('Not Provided')).toEqual([]);
  });
});

describe('corpo do email', () => {
  it('faz parágrafos, quebras e links, sem a pontuação do fim', () => {
    expect(textToEmailHtml('Oi <b>\nveja: https://p.com/a.\n\nAbraço')).toBe(
      '<p>Oi &lt;b&gt;<br>veja: <a href="https://p.com/a">https://p.com/a</a>.</p>\n<p>Abraço</p>',
    );
  });
  it('troca o destino pelo link rastreado e completa www', () => {
    const html = textToEmailHtml('www.site.com', (u) => `https://t/${encodeURIComponent(u)}`);
    expect(html).toBe('<p><a href="https://t/https%3A%2F%2Fwww.site.com">www.site.com</a></p>');
  });
  it('lista os links uma vez cada', () => {
    expect(extractUrls('a https://x.com, b https://x.com e www.y.com!')).toEqual(['https://x.com', 'https://www.y.com']);
  });
  it('tira as tags e o estilo', () => {
    expect(htmlToText('<style>p{}</style><p>Oi&nbsp;tudo</p><div>bem &amp; você?</div>')).toBe('Oi tudo\nbem & você?');
  });
  it('corta a citação da resposta', () => {
    expect(stripQuoted('Pode parar de mandar.\n\nEm seg., 1 de dez. de 2026 às 10:00, Gabriel escreveu:\n> é só responder pedindo para parar')).toBe('Pode parar de mandar.');
    expect(stripQuoted('Tenho interesse\nOn Mon, Dec 1, 2026 at 10:00 AM Gabriel wrote:\n> texto')).toBe('Tenho interesse');
  });
});

describe('devolução', () => {
  it('reconhece o remetente', () => {
    expect(isBounceSender('mailer-daemon@mail.zoho.com')).toBe(true);
    expect(isBounceSender('postmaster@x.com')).toBe(true);
    expect(isBounceSender('maria@x.com')).toBe(false);
  });
  it('acha o endereço devolvido, sem o da própria caixa', () => {
    expect(bouncedAddresses('Delivery to errado@x.com failed. From: eu@sharken.com.br', ['eu@sharken.com.br'])).toEqual(['errado@x.com']);
  });
});

describe('clique', () => {
  const sentAt = new Date('2026-12-01T10:00:00Z');
  it('não conta o primeiro minuto nem robô', () => {
    expect(countsAsClick({ sentAt, now: new Date('2026-12-01T10:00:20Z'), userAgent: 'Mozilla/5.0 Chrome/140' })).toBe(false);
    expect(countsAsClick({ sentAt, now: new Date('2026-12-01T12:00:00Z'), userAgent: 'Mozilla/5.0 (compatible; Barracuda)' })).toBe(false);
    expect(countsAsClick({ sentAt, now: new Date('2026-12-01T12:00:00Z'), userAgent: null })).toBe(false);
  });
  it('conta pessoa depois do primeiro minuto', () => {
    expect(countsAsClick({ sentAt, now: new Date('2026-12-01T12:00:00Z'), userAgent: 'Mozilla/5.0 (iPhone) Safari/604.1' })).toBe(true);
  });
});

describe('Zoho', () => {
  it('acha a API do Mail pelo servidor de login', () => {
    expect(zohoMailBase('https://accounts.zoho.com')).toBe('https://mail.zoho.com');
    expect(zohoMailBase('https://accounts.zoho.eu')).toBe('https://mail.zoho.eu');
    expect(zohoMailBase('https://accounts.zohocloud.ca')).toBe('https://mail.zohocloud.ca');
    expect(() => zohoMailBase('https://evil.com')).toThrow();
  });
  it('só aceita servidor de login do Zoho', () => {
    expect(isZohoAccountsServer('https://accounts.zoho.com.au')).toBe(true);
    expect(isZohoAccountsServer('https://accounts.zoho.com.evil.io')).toBe(false);
    expect(isZohoAccountsServer('http://accounts.zoho.com')).toBe(false);
  });
});

describe('modelos e campos', () => {
  const lead = { name: 'Padaria X', city: 'Campinas', business_type: 'padaria', page_url: 'https://pages.sharkenapps.com/abc', loom_url: null };
  it('preenche e deixa à mostra o que falta', () => {
    expect(fillEmailTemplate('[nome do negócio] em [cidade]: [link] — [seu nome]', lead, null)).toBe('Padaria X em Campinas: https://pages.sharkenapps.com/abc — [seu nome]');
    expect(unfilledFields('Oi [seu nome], [link] [outra coisa]')).toEqual(['[seu nome]', '[link]']);
  });
  it('primeiro contato e follow-up oferecem o material sem link', () => {
    for (const t of [EMAIL_TEMPLATES.primeiro_contato, EMAIL_TEMPLATES.follow_up]) expect(t.body).not.toContain('[link]');
  });
  it('não repete Re:', () => {
    expect(replySubject('Re: Oi')).toBe('Re: Oi');
    expect(replySubject('Oi')).toBe('Re: Oi');
  });
  it('lê a duração', () => {
    expect(parseDuration('3:05')).toBe(185);
    expect(parseDuration('4')).toBe(240);
    expect(parseDuration('12 min')).toBe(720);
    expect(parseDuration('90s')).toBe(90);
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('abc')).toBeNull();
  });
  it('marca o retorno às 9h de São Paulo', () => {
    expect(nextActionInDays(3, new Date('2026-12-01T02:00:00Z')).toISOString()).toBe('2026-12-03T12:00:00.000Z');
    expect(parseLocalDateTime('2026-12-05T14:30')?.toISOString()).toBe('2026-12-05T17:30:00.000Z');
  });
});
