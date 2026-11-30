'use client';

import { Popover } from '@base-ui/react/popover';
import type { CommercialStage } from '@lps/domain';
import { Ban, ChevronLeft, MoreHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { STAGE_OPTIONS, useStageChange, type EntryInfo } from '@/components/crm/stage-control';
import { Button } from '@/components/ui';
import { blockLeadAction, discardLeadAction } from '@/lib/common-lead-actions';

const item = 'flex h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Os "⋯" do cabeçalho do drawer: mover para outra etapa (Perdido pede o motivo), Descartar e Não contatar
 * (este pede confirmação, no próprio popover).
 */
export function LeadMoreMenu({ leadId, entry, canDiscard, canBlock }: { leadId: string; entry: EntryInfo | null; canDiscard: boolean; canBlock: boolean }) {
  const stage = useStageChange(entry);
  const [open, setOpen] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const go = (to: CommercialStage) => { setOpen(false); stage.change(to); };
  return (
    <>
      <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (!next) setConfirmBlock(false); }}>
        <Popover.Trigger aria-label="Mais ações" data-tip="Mais ações" className="press grid size-8 cursor-pointer place-items-center rounded-md border border-border bg-input-bg text-muted-foreground outline-none hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-popup-open:border-brand-bright">
          <MoreHorizontal className="size-4" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} align="end" className="z-[1100]">
            <Popover.Popup className="w-56 origin-(--transform-origin) rounded-md border border-border-strong bg-card p-1 text-sm text-foreground shadow-overlay outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
              {confirmBlock ? (
                <form action={blockLeadAction} className="space-y-3 p-2">
                  <input type="hidden" name="leadId" value={leadId} />
                  <p>Marcar como não contatar? Vale para o negócio todo. Para desfazer, arraste o card de volta no quadro.</p>
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" onClick={() => setConfirmBlock(false)}><ChevronLeft />Voltar</Button>
                    <Button type="submit" variant="danger">Não contatar</Button>
                  </div>
                </form>
              ) : (
                <>
                  {entry && (
                    <>
                      <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">Mover para</p>
                      {STAGE_OPTIONS.filter((s) => s.value !== entry.stage).map((s) => (
                        <button key={s.value} type="button" disabled={stage.pending} onClick={() => go(s.value)} className={item}>
                          <span className={`size-2 shrink-0 rounded-full ${s.dot}`} />{s.label}
                        </button>
                      ))}
                    </>
                  )}
                  {(canDiscard || canBlock) && <div className={entry ? 'my-1 border-t border-border' : ''} />}
                  {canDiscard && (
                    <form action={discardLeadAction}>
                      <input type="hidden" name="leadId" value={leadId} />
                      <button type="submit" className={`${item} text-destructive`}><Trash2 className="size-4" />Descartar</button>
                    </form>
                  )}
                  {canBlock && <button type="button" onClick={() => setConfirmBlock(true)} className={item}><Ban className="size-4 text-muted-foreground" />Não contatar</button>}
                </>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {stage.dialog}
    </>
  );
}
