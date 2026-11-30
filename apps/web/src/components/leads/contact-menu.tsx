'use client';

import { Menu } from '@base-ui/react/menu';
import { ChevronDown, Mail, MessageCircle, MessagesSquare, Phone } from 'lucide-react';
import Link from 'next/link';

export type ContactMenuItem = { kind: 'conversa' | 'conversas' | 'ligacao' | 'email'; href: string };

const ITEM = {
  conversa: { label: 'Conversa no WhatsApp', icon: MessageCircle },
  conversas: { label: 'Conversas no WhatsApp', icon: MessagesSquare },
  ligacao: { label: 'Registrar ligação', icon: Phone },
  email: { label: 'Enviar email', icon: Mail },
} as const;

/** Um botão só para falar com o lead: WhatsApp, ligação ou email. */
export function ContactMenu({ items }: { items: ContactMenuItem[] }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="press flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-input-bg px-3 text-sm font-medium outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring/60 data-popup-open:border-brand-bright">
        <MessageCircle className="size-4" />Registrar contato<ChevronDown className="size-3.5 text-muted-foreground" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" className="z-[1100]">
          <Menu.Popup className="min-w-52 origin-(--transform-origin) rounded-md border border-border-strong bg-card p-1 text-sm text-foreground shadow-overlay outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            {items.map((it) => {
              const { label, icon: Icon } = ITEM[it.kind];
              return (
                <Menu.Item
                  key={it.kind}
                  render={<Link href={it.href} scroll={false} />}
                  className="flex h-8 cursor-pointer items-center gap-2 rounded-sm px-2 outline-none data-highlighted:bg-accent"
                >
                  <Icon className="size-4 text-muted-foreground" />{label}
                </Menu.Item>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
