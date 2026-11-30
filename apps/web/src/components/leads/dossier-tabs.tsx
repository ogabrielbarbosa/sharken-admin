'use client';

import { useState, type ReactNode } from 'react';

export type DossierTab = { key: string; label: string; badge?: string | number | null; content: ReactNode };

/**
 * Abas do drawer da ficha, no estilo das subpáginas (sublinhadas). Trocam no cliente, sem recarregar; a aba aberta
 * continua a mesma quando a ficha atualiza (marcar step, salvar link).
 */
export function DossierTabs({ tabs, initial }: { tabs: DossierTab[]; initial?: string }) {
  const [current, setCurrent] = useState(tabs.some((t) => t.key === initial) ? initial! : tabs[0]!.key);
  const open = tabs.find((t) => t.key === current) ?? tabs[0]!;
  return (
    <div>
      <div role="tablist" aria-label="Seções da ficha" className="-mx-6 mb-4 flex gap-5 overflow-x-auto overflow-y-hidden border-b border-border px-6">
        {tabs.map((t) => {
          const active = t.key === open.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCurrent(t.key)}
              className={`relative flex shrink-0 cursor-pointer items-center gap-1.5 py-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 ${active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {t.label}
              {t.badge != null && t.badge !== '' && <span className="rounded-full bg-white/10 px-1.5 text-[11px] leading-4 text-muted-foreground tabular-nums">{t.badge}</span>}
              {active && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-brand-bright shadow-[0_0_12px_#1f88c0]" />}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" className="space-y-4">{open.content}</div>
    </div>
  );
}
