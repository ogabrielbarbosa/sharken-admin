import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPT_OUT_LOST_REASON, type CommercialStage, type Lead } from '@lps/domain';
import { CommercialBoard } from '@/components/pipeline/commercial-board';
import type { BoardEntry } from '@/lib/commercial-board';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, replace: _r, scroll: _s, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children: ReactNode; replace?: boolean; scroll?: boolean }) => <a href={href} {...rest}>{children}</a>,
  useLinkStatus: () => ({ pending: false }),
}));
const actions = vi.hoisted(() => ({ moveEntryAction: vi.fn(), discardAction: vi.fn(), setEntryResponsibleAction: vi.fn(), saveMaterialUrlAction: vi.fn(), openConversationAction: vi.fn() }));
vi.mock('@/app/painel/pipeline/actions', () => actions);
HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function entry(stage: CommercialStage, extra: Partial<Lead> = {}): BoardEntry {
  const id = `l-${stage}`;
  return {
    id: `e-${stage}`, workspace_id: 'w', pipeline: 'comercial', lead_id: id, stage, stage_changed_at: '2026-11-20T00:00:00Z', responsible_id: null,
    lost_reason: stage === 'perdido' ? 'Sem orçamento' : null, created_at: '', updated_at: '',
    lead: { id, name: `Negócio ${stage}`, stage: 'revisar', batch_id: 'b1', business_type: 'Dentista', city: 'Taubaté', score: 70, site_status: 'sem_site', page_url: null, loom_url: null, ...extra } as unknown as Lead,
  };
}

const stages: CommercialStage[] = ['novo_lead', 'tentando_contato', 'em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho', 'perdido'];
const entries = stages.map((s) => entry(s, s === 'qualificado' ? { page_url: 'https://x.com' } : {}));
const props = { entries, origins: { 'l-novo_lead': 'Dentistas em Taubaté' }, contacts: { 'l-em_conversa': [{ id: 'c1', status: 'em_conversa' as const, chat_state: 'aberto' as const }] }, opened: { 'l-material_enviado': [] }, filters: { origem: 'b1' }, members: [], now: '2026-11-29T12:00:00Z' };
const column = (label: string) => screen.getByRole('region', { name: label });

describe('CommercialBoard', () => {
  it('mostra as etapas da Comercial, com Perdido recolhida', () => {
    render(<CommercialBoard {...props} />);
    for (const label of ['Novo lead', 'Tentando contato', 'Em conversa', 'Qualificado', 'Material enviado', 'Negociação', 'Ganho']) {
      expect(within(column(label)).getByRole('heading').textContent).toBe(`${label}1`);
    }
    expect(within(column('Perdido')).getByRole('button', { name: 'Perdido (1)' })).toBeTruthy();
    expect(screen.queryByText('Negócio perdido')).toBeNull();
  });

  it('card: origem, dias na etapa, conversa direta com um contato e lista com nenhum', () => {
    render(<CommercialBoard {...props} />);
    expect(within(column('Novo lead')).getByText('Dentistas em Taubaté · Dentista · Taubaté')).toBeTruthy();
    expect(within(column('Novo lead')).getByText('9 dias na etapa')).toBeTruthy();
    expect(within(column('Em conversa')).getByRole('link', { name: 'Negócio em_conversa' }).getAttribute('href')).toBe('/painel/crm?aba=aberto&contato=c1');
    expect(within(column('Novo lead')).getByRole('link', { name: 'Negócio novo_lead' }).getAttribute('href')).toBe('/painel/pipeline?origem=b1&lead=l-novo_lead');
  });

  it('Qualificado mostra o que falta e Material enviado mostra "Não abriu"', () => {
    render(<CommercialBoard {...props} />);
    const q = column('Qualificado');
    expect(within(q).getByText('Falta vídeo')).toBeTruthy();
    expect(within(q).getByRole('link', { name: 'Vídeo' }).getAttribute('href')).toBe('/painel/pipeline?origem=b1&lead=l-qualificado&material=video');
    expect(within(column('Material enviado')).getByText('Não abriu')).toBeTruthy();
  });

  it('soltar em Perdido abre o diálogo do motivo, com Descartar vindo de Novo lead', () => {
    render(<CommercialBoard {...props} />);
    const card = screen.getByTestId('card-l-novo_lead');
    fireEvent.dragStart(card, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    fireEvent.drop(column('Perdido'), { dataTransfer: {} });
    expect(actions.moveEntryAction).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Marcar Negócio novo_lead como perdido' });
    expect(within(dialog).getByRole('button', { name: /Descartar/ })).toBeTruthy();
  });

  it('soltar em outra coluna move a entrada', () => {
    actions.moveEntryAction.mockResolvedValue({ ok: true });
    render(<CommercialBoard {...props} />);
    fireEvent.dragStart(screen.getByTestId('card-l-em_conversa'), { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    fireEvent.drop(column('Qualificado'), { dataTransfer: {} });
    expect(actions.moveEntryAction).toHaveBeenCalledWith('l-em_conversa', 'qualificado');
  });

  it('Novo lead tem o atalho para a ficha; as outras etapas não', () => {
    render(<CommercialBoard {...props} />);
    expect(within(column('Novo lead')).getByRole('link', { name: 'Ficha' }).getAttribute('href')).toBe('/painel/leads/l-novo_lead');
    expect(within(column('Em conversa')).queryByRole('link', { name: 'Ficha' })).toBeNull();
  });

  it('quem pediu para parar não sai de Perdido: aviso no quadro, sem diálogo nem ação', () => {
    const optedOut = { ...entry('perdido'), lost_reason: OPT_OUT_LOST_REASON };
    render(<CommercialBoard {...props} entries={[optedOut]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Perdido (1)' }));
    fireEvent.dragStart(screen.getByTestId('card-l-perdido'), { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    fireEvent.drop(column('Novo lead'), { dataTransfer: {} });
    expect(screen.getByText('Esta pessoa pediu para não receber mensagens.')).toBeTruthy();
    expect(actions.moveEntryAction).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('diálogo de Perdido com lead que já mudou de etapa: fecha e mostra o aviso no quadro', async () => {
    actions.moveEntryAction.mockResolvedValue({ ok: false, error: 'Este lead já mudou de etapa.' });
    render(<CommercialBoard {...props} />);
    fireEvent.dragStart(screen.getByTestId('card-l-em_conversa'), { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    fireEvent.drop(column('Perdido'), { dataTransfer: {} });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Marcar como perdido/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Este lead já mudou de etapa.')).toBeTruthy();
  });
});
