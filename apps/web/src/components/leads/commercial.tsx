'use client';

import { commercialStageLabel, nextCommercialStage, type CommercialStage } from '@lps/domain';
import { ArrowRight, ExternalLink, Loader2, MessageCircle, PanelTop, Pencil, Video } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type ReactNode } from 'react';
import { materialOnWhatsAppAction } from '@/app/painel/leads/[id]/actions';
import { saveMaterialUrlAction } from '@/app/painel/pipeline/actions';
import { STAGE_OPTIONS, useStageChange, type EntryInfo } from '@/components/crm/stage-control';
import { Button, ErrorNote, Input, LinkButton, Select } from '@/components/ui';

/** Etapa da Comercial na ficha: muda como no quadro (Perdido pede o motivo). */
export function EntryStageSelect({ entry }: { entry: EntryInfo }) {
  const stage = useStageChange(entry);
  return (
    <div className="space-y-1">
      <Select
        aria-label="Etapa da Comercial"
        size="sm"
        className="w-44"
        value={entry.stage}
        disabled={stage.pending}
        onValueChange={(v) => stage.change(v as CommercialStage)}
        options={STAGE_OPTIONS.map(({ value, label }) => ({ value, label }))}
      />
      {stage.error && <p role="status" className="text-xs text-warning">{stage.error}</p>}
      {stage.dialog}
    </div>
  );
}

/** Leva o lead para a etapa seguinte do quadro (as mesmas regras do arrastar). Some em Ganho e Perdido. */
export function AdvanceStageButton({ entry, className = 'h-9' }: { entry: EntryInfo; className?: string }) {
  const stage = useStageChange(entry);
  const next = nextCommercialStage(entry.stage);
  if (!next) return null;
  return (
    <div className="space-y-1">
      <Button className={className} disabled={stage.pending} onClick={() => stage.change(next)} data-tip={`Mover para ${commercialStageLabel(next)}`}>
        {stage.pending ? <Loader2 className="animate-spin" /> : <ArrowRight />}{commercialStageLabel(next)}
      </Button>
      {stage.error && <p role="status" className="text-xs text-warning">{stage.error}</p>}
    </div>
  );
}

/**
 * Enviar material pelo WhatsApp: abre a conversa do lead com a mensagem do material (links rastreados) no campo.
 * Se o número já é contato de outro lead, avisa antes de ir, como na Pipeline.
 */
export function SendMaterialButton({ leadId }: { leadId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [out, setOut] = useState<{ error: string } | { warning: string; href: string } | null>(null);
  const go = () => start(async () => {
    const r = await materialOnWhatsAppAction(leadId);
    if (!r.ok) { setOut({ error: r.error }); return; }
    if (r.warning) { setOut({ warning: r.warning, href: r.href }); return; }
    router.push(r.href);
  });
  return (
    <div className="space-y-2">
      {out && 'warning' in out ? (
        <>
          <p role="status" className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">{out.warning}</p>
          <LinkButton href={out.href} className="w-full"><MessageCircle />Ir para a conversa</LinkButton>
        </>
      ) : (
        <Button className="w-full" disabled={pending} onClick={go} data-tip="Abre a conversa com a mensagem do material no campo; você revisa e envia">
          {pending ? <Loader2 className="animate-spin" /> : <MessageCircle />}Enviar material pelo WhatsApp
        </Button>
      )}
      {out && 'error' in out && <ErrorNote>{out.error}</ErrorNote>}
    </div>
  );
}

/** Link da página ou do vídeo, editável sem mudar a etapa. */
export function MaterialUrlField({ leadId, kind, url }: { leadId: string; kind: 'pagina' | 'video'; url: string | null }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(url ?? '');
  const [note, setNote] = useState<{ error?: string; warning?: string } | null>(null);
  const [pending, start] = useTransition();
  const label = kind === 'pagina' ? 'Página' : 'Vídeo';
  const icon: ReactNode = kind === 'pagina' ? <PanelTop /> : <Video />;
  const save = () => start(async () => {
    const r = await saveMaterialUrlAction(leadId, kind, value);
    if (!r.ok) { setNote({ error: r.error }); return; }
    setNote(r.warning ? { warning: r.warning } : null);
    setEditing(false);
    router.refresh();
  });
  return (
    <div className="space-y-1.5 py-2">
      <p className="flex items-center gap-2 text-xs text-muted-foreground [&_svg]:size-3.5">{icon}{label}</p>
      {editing || !url ? (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Input aria-label={`Link ${label}`} value={value} disabled={pending} placeholder={kind === 'pagina' ? 'Cole o link da página' : 'Cole o link do Loom'} onChange={(e) => setValue(e.target.value)} className="h-8 text-xs" />
          <Button type="submit" variant="outline" disabled={pending || !value.trim()}>Salvar</Button>
          {editing && <Button type="button" variant="ghost" disabled={pending} onClick={() => { setEditing(false); setValue(url ?? ''); setNote(null); }}>Cancelar</Button>}
        </form>
      ) : (
        <div className="flex items-center gap-2">
          <a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-xs text-brand-soft hover:underline">{url.replace(/^https?:\/\//, '')}</a>
          <a href={url} target="_blank" rel="noreferrer" aria-label={`Abrir ${label}`} data-tip="Abrir" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><ExternalLink className="size-4" /></a>
          <button type="button" aria-label={`Editar ${label}`} data-tip="Editar" onClick={() => setEditing(true)} className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><Pencil className="size-4" /></button>
        </div>
      )}
      {note?.error && <ErrorNote>{note.error}</ErrorNote>}
      {note?.warning && <p className="text-xs text-warning">{note.warning}</p>}
    </div>
  );
}
