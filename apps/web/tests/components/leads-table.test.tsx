import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LeadListRow } from '@lps/db';
import type { Batch } from '@lps/domain';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LeadsTable } from '@/components/leads/leads-table';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
const actions = vi.hoisted(() => ({ discardAction: vi.fn() }));
vi.mock('@/app/painel/pipeline/actions', () => actions);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const batch = { id: 'b1', created_at: '2026-11-20T00:00:00Z', business_type: 'Dentista', location: 'Taubaté', locations: [], source: 'maps', name: null } as unknown as Batch;

function row(id: string, stage: LeadListRow['stage'], entry: LeadListRow['entry']): LeadListRow {
  return {
    id, name: `Negócio ${id}`, stage, entry, created_at: '', batch_id: 'b1', business_type: 'Dentista', city: 'Taubaté', phone_raw: null, phone_e164: null, email: null,
    rating: null, reviews_count: 0, place_id: null, website_url: null, site_status: 'sem_link', instagram_url: null, score: null, found: [{ batch_id: 'b1' }],
  };
}

const leads = [
  row('a', 'revisar', { stage: 'em_conversa' }),
  row('b', 'analisando', null),
  row('c', 'descartado', { stage: 'perdido' }),
  row('d', 'revisar', { stage: 'novo_lead' }),
  row('e', 'revisar', { stage: 'ganho' }),
  row('f', 'revisar', null),
];
const cellOf = (name: string) => screen.getByRole('link', { name }).closest('tr')!;

describe('LeadsTable', () => {
  it('coluna Comercial: etapa da entrada, ou Analisando/Descartado', () => {
    render(<LeadsTable leads={leads} batchesById={{ b1: batch }} />);
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toContain('Comercial');
    expect(within(cellOf('Negócio a')).getByText('Em conversa')).toBeTruthy();
    expect(within(cellOf('Negócio b')).getByText('Analisando')).toBeTruthy();
    expect(within(cellOf('Negócio c')).getByText('Descartado')).toBeTruthy();
    expect(within(cellOf('Negócio d')).getByText('Novo lead')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('com seleção, descarta os escolhidos; em análise, descartado ou ganho não pode ser marcado; revisar sem entrada pode', async () => {
    actions.discardAction.mockResolvedValue({ ok: true });
    render(<LeadsTable leads={leads} batchesById={{ b1: batch }} selectable />);
    expect((screen.getByRole('checkbox', { name: 'Selecionar Negócio b' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Selecionar Negócio c' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Selecionar Negócio e' }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar todos' }));
    expect(screen.getByText('3 selecionados')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Descartar/ }));
    await waitFor(() => expect(actions.discardAction).toHaveBeenCalledWith(['a', 'd', 'f']));
    await waitFor(() => expect(screen.queryByText('3 selecionados')).toBeNull());
  });
});
