'use client';

import type { Lead } from '@lps/domain';
import { ExternalLink, Save } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Input, LinkButton } from '@/components/ui';
import { saveMaterialUrlAction } from '@/app/painel/pipeline/actions';
import { leadMeta } from '@/lib/lead-labels';
import { Notice, useStageAction, withNotice } from './stage-action';
import { Modal } from './modal';

/** Na Pipeline Comercial (Qualificado): só guarda o link; o envio sai pelo "Enviar material" da conversa. */
const COPY = {
  pagina: { field: 'Link da página', placeholder: 'https://…', hint: 'Qualquer endereço https://. O lead continua em Qualificado até o material ser enviado.' },
  video: { field: 'Link do Loom', placeholder: 'https://www.loom.com/share/…', hint: 'O lead continua em Qualificado até o material ser enviado.' },
} as const;

/** Modal da página ou do vídeo: um campo e Salvar, que só guarda o link, sem mudar a etapa. */
export function LinkModal({ kind, lead, closeHref }: { kind: 'pagina' | 'video'; lead: Lead; closeHref: string }) {
  const router = useRouter();
  const copy = COPY[kind];
  const current = kind === 'pagina' ? lead.page_url : lead.loom_url;
  const [value, setValue] = useState(current ?? '');
  const { pending, notice, run } = useStageAction(closeHref);
  const close = (warning?: string) => router.replace(warning ? withNotice(closeHref, warning) : closeHref, { scroll: false });
  const save = () => {
    if (!value.trim()) return;
    run(() => saveMaterialUrlAction(lead.id, kind, value), (r) => { if (r.ok) close(r.warning); });
  };

  return (
    <Modal
      title={lead.name}
      subtitle={leadMeta(lead)}
      closeHref={closeHref}
      footer={
        <>
          <span />
          <Button disabled={pending || !value.trim()} onClick={save}><Save />Salvar</Button>
        </>
      }
    >
      <form className="space-y-3 p-6" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {kind === 'video' && lead.page_url && (
          <p className="text-sm text-muted-foreground">
            Página: <a href={lead.page_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-foreground hover:underline">{lead.page_url.replace(/^https?:\/\//, '')}<ExternalLink className="size-3" /></a>
          </p>
        )}
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium">{copy.field}</span>
          <div className="flex gap-2">
            <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={copy.placeholder} inputMode="url" className="h-10 flex-1" />
            {current && <LinkButton href={current} external variant="outline" className="h-10"><ExternalLink />Abrir</LinkButton>}
          </div>
          <span className="block text-xs text-muted-foreground">{copy.hint}</span>
        </label>
        <Notice notice={notice} />
      </form>
    </Modal>
  );
}
