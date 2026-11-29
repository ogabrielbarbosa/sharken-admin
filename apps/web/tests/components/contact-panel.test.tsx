import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Contact } from '@lps/domain';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContactPanel, type PanelProps } from '@/components/crm/contact-panel';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({
  default: ({ href, children, replace: _r, scroll: _s, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children: ReactNode; replace?: boolean; scroll?: boolean }) => <a href={href} {...rest}>{children}</a>,
}));
const crm = vi.hoisted(() => ({
  closeChatAction: vi.fn(), renameContactAction: vi.fn(), openChatAction: vi.fn(), setChatResponsibleAction: vi.fn(), saveLeadCommentAction: vi.fn(),
  setStatusAction: vi.fn(), updateContactLinkAction: vi.fn(), saveFollowUpAction: vi.fn(),
}));
vi.mock('@/app/painel/crm/actions', () => crm);
const pipeline = vi.hoisted(() => ({ moveEntryAction: vi.fn() }));
vi.mock('@/app/painel/pipeline/actions', () => pipeline);
HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

const contact = {
  id: 'c1', created_at: '2026-11-20T00:00:00Z', updated_at: '', name: 'Ana', phone_e164: '5511999990000', whatsapp_lid: null, lead_id: 'l1', origin: 'manual',
  batch_id: null, status: 'contatado', status_at: '', first_contact_at: null, responded_at: null, follow_up_at: null, follow_up_note: null, follow_ups_without_reply: 0,
  last_message_at: null, last_message_preview: null, last_inbound_at: null, last_outbound_at: null, unread_count: 0, comment: null, chat_state: 'aberto',
  chat_state_at: '', responsible_id: null, responsible_by: null, avatar_url: null, avatar_checked_at: null,
} as Contact;

const props: PanelProps = {
  contact, lead: null, origin: { label: 'Manual', href: null }, flowLabel: null, history: [], connectionName: null, media: [], notes: [],
  now: '2026-11-29T12:00:00Z', members: [],
  entry: { stage: 'em_conversa', lost_reason: null, leadId: 'l1', leadName: 'Pet', leadStage: 'revisar' },
};

describe('ContactPanel com a entrada da Comercial', () => {
  it('"Número perdido" perde só este número, pelo status do contato, sem mexer na etapa', async () => {
    crm.setStatusAction.mockResolvedValue({ ok: true });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ContactPanel {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Número perdido/ }));
    await waitFor(() => expect(crm.setStatusAction).toHaveBeenCalledWith('c1', 'perdido'));
    expect(pipeline.moveEntryAction).not.toHaveBeenCalled();
  });

  it('o número já perdido não oferece a ação de novo', () => {
    render(<ContactPanel {...props} contact={{ ...contact, status: 'perdido' }} />);
    expect((screen.getByRole('button', { name: /Número perdido/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('sem entrada, não há "Número perdido" (o Perdido já é do número)', () => {
    render(<ContactPanel {...props} entry={null} />);
    expect(screen.queryByRole('button', { name: /Número perdido/ })).toBeNull();
  });
});
