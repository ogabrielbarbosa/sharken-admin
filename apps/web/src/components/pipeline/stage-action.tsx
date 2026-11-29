'use client';

import type { PipelineResult } from '@lps/db';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

/** Mesmo texto de `STALE` em `@lps/db` (o teste confere); o pacote do banco não entra no cliente. */
export const STALE_NOTICE = 'Este lead já mudou de etapa.';

/** `href` com um aviso para o quadro mostrar depois que o modal fecha. */
export function withNotice(href: string, text: string): string {
  return `${href}${href.includes('?') ? '&' : '?'}aviso=${encodeURIComponent(text)}`;
}

/**
 * Roda uma ação de etapa e guarda o aviso. Com `closeHref` (modais), um lead que já mudou de etapa
 * fecha o modal e leva o aviso ao quadro pela URL, porque o modal pode ser trocado por outro na recarga.
 */
export type StageNotice = { tone: 'error' | 'warning'; text: string };

export function useStageAction(closeHref?: string) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<StageNotice | null>(null);
  const run = (fn: () => Promise<PipelineResult>, after?: (r: PipelineResult) => void) =>
    start(async () => {
      const result = await fn();
      if (!result.ok && result.error === STALE_NOTICE && closeHref) {
        router.replace(withNotice(closeHref, STALE_NOTICE), { scroll: false });
        return;
      }
      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error });
        router.refresh();
      } else {
        setNotice(result.warning ? { tone: 'warning', text: result.warning } : null);
      }
      after?.(result);
    });
  return { pending, notice, run, clear: () => setNotice(null), show: setNotice };
}

export function Notice({ notice }: { notice: StageNotice | null }) {
  if (!notice) return null;
  const cls = notice.tone === 'error' ? 'bg-destructive-subtle text-destructive' : 'bg-warning-subtle text-warning';
  return <p role="status" className={`rounded-md px-3 py-2 text-sm ${cls}`}>{notice.text}</p>;
}
