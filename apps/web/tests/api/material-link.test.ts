// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
const mocks = vi.hoisted(() => ({ row: null as unknown, rpc: vi.fn(), from: vi.fn() }));
vi.mock('@lps/db', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      mocks.from(table);
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.row, error: null }) }) }) };
    },
    rpc: mocks.rpc,
  }),
}));

const { GET } = await import('@/app/api/m/[id]/route');

const get = (id = ID, ua: string | null = UA) =>
  GET(new Request(`https://admin.sharkenapps.com/api/m/${id}`, { headers: ua ? { 'user-agent': ua } : {} }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.row = null;
});

describe('link rastreado do material', () => {
  it('conta o clique de quem recebeu e leva ao destino', async () => {
    mocks.row = { url: 'https://pages.sharkenapps.com/abc', sent_at: new Date(Date.now() - 5 * 60_000).toISOString() };
    const res = await get();
    expect(mocks.from).toHaveBeenCalledWith('material_links');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://pages.sharkenapps.com/abc');
    expect(mocks.rpc).toHaveBeenCalledWith('material_link_click', { p_link: ID, p_count: true });
  });

  it('sem envio, no primeiro minuto ou de robô não conta, mas redireciona', async () => {
    mocks.row = { url: 'https://www.loom.com/share/x', sent_at: null };
    expect((await get()).status).toBe(302);
    mocks.row = { url: 'https://www.loom.com/share/x', sent_at: new Date().toISOString() };
    expect((await get()).status).toBe(302);
    mocks.row = { url: 'https://www.loom.com/share/x', sent_at: new Date(Date.now() - 5 * 60_000).toISOString() };
    expect((await get(ID, 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php) bot')).status).toBe(302);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('id inválido ou inexistente responde 404', async () => {
    expect((await get('nao-e-uuid')).status).toBe(404);
    expect((await get()).status).toBe(404);
  });
});
