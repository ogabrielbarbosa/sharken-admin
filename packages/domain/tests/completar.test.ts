import { expect, it } from 'vitest';
import { normalizeLinkUrl } from '../src/completar';

it('normaliza links', () => {
  expect(normalizeLinkUrl('instagram.com/foco')).toBe('https://instagram.com/foco');
  expect(normalizeLinkUrl('javascript:alert(1)')).toBeNull();
  expect(normalizeLinkUrl('duas palavras')).toBeNull();
});
