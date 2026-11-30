'use client';

import { Popover } from '@base-ui/react/popover';
import { ChevronRight, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { startLeadChatAction } from '@/app/painel/pipeline/actions';
import { cx } from '@/components/ui';
import { WhatsAppIcon } from '@/components/ui/whatsapp-icon';
import { formatPhone } from '@/lib/crm';

/** Um número do lead: o celular da ficha, um achado no site ou no CNPJ, ou um contato já ligado (com conversa). */
export type LeadNumber = { e164: string; label: string; hasChat: boolean };

const GREEN = 'text-[#25D366] hover:bg-[#25D366]/25';

/**
 * Botão do WhatsApp do topo da ficha. Um número: inicia a conversa direto. Vários: escolhe qual.
 * Iniciar cria o contato ligado ao lead (se não existe), abre o atendimento e vai para o CRM.
 */
export function WhatsAppButton({ leadId, numbers, small }: { leadId: string; numbers: LeadNumber[]; small?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<string | null>(null);

  const go = (e164: string) => {
    setError(null);
    setPicked(e164);
    start(async () => {
      const out = await startLeadChatAction(leadId, e164);
      if (!out.ok) { setError(out.error); setOpen(true); return; }
      setOpen(false);
      router.push(out.href);
    });
  };

  const box = cx('flex cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-40', small ? 'size-7 bg-[#25D366]/15 [&_svg]:size-3.5' : 'size-9 border border-[#25D366]/40 bg-[#25D366]/15 [&_svg]:size-4', GREEN);
  const icon = pending ? <Loader2 className="animate-spin" /> : <WhatsAppIcon />;

  if (!numbers.length) {
    return <span data-tip="Sem celular: adicione em Dados" className="inline-flex"><button type="button" disabled aria-label="WhatsApp" className={box}><WhatsAppIcon /></button></span>;
  }

  const single = numbers.length === 1 ? numbers[0]! : null;
  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) setError(null); }}>
      <Popover.Trigger
        aria-label="Conversar no WhatsApp"
        data-tip={single ? `WhatsApp ${formatPhone(single.e164)}` : 'WhatsApp: escolher o número'}
        disabled={pending}
        className={box}
        // Um número só: vai direto, sem abrir a lista (ela só aparece se der erro).
        onClick={single ? (e) => { e.preventDefault(); go(single.e164); } : undefined}
      >
        {icon}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-[1100]">
          <Popover.Popup className="w-72 origin-(--transform-origin) rounded-lg border border-border-strong bg-card p-1.5 text-foreground shadow-overlay outline-none transition-[opacity,scale] duration-150 ease-(--ease-out-expo) data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <p className="flex items-center gap-2 px-2 pb-1.5 pt-1 text-xs font-medium text-muted-foreground"><WhatsAppIcon className="size-3.5 text-[#25D366]" />Conversar por qual número?</p>
            {numbers.map((n) => (
              <button key={n.e164} type="button" disabled={pending} onClick={() => go(n.e164)} className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors hover:bg-white/[0.06] focus-visible:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-50">
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-[13px]">{formatPhone(n.e164)}</span>
                  <span className="block truncate text-xs text-muted-foreground">{n.label}{n.hasChat ? ' · já tem conversa' : ''}</span>
                </span>
                {pending && picked === n.e164 ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <ChevronRight className="size-4 text-muted-foreground" />}
              </button>
            ))}
            {error && <p role="alert" className="mx-1 mt-1 rounded-md bg-destructive-subtle px-2 py-1.5 text-xs text-destructive">{error}</p>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
