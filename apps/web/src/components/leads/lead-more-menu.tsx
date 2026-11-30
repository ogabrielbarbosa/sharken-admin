'use client';

import { Popover } from '@base-ui/react/popover';
import { COMMERCIAL_STAGES, nextCommercialStage, type CommercialStage } from '@lps/domain';
import { ArrowRight, Ban, Check, ChevronLeft, ChevronRight, Loader2, Mail, MessageCircle, MessagesSquare, MoreVertical, Phone, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useStageChange, type EntryInfo } from '@/components/crm/stage-control';
import { Button } from '@/components/ui';
import { blockLeadAction, discardLeadAction } from '@/lib/common-lead-actions';

export type ContactMenuItem = { kind: 'conversa' | 'conversas' | 'ligacao' | 'email'; href: string };

const CONTACT = {
  conversa: { label: 'Conversa no WhatsApp', icon: MessageCircle },
  conversas: { label: 'Conversas no WhatsApp', icon: MessagesSquare },
  ligacao: { label: 'Registrar ligação', icon: Phone },
  email: { label: 'Enviar email', icon: Mail },
} as const;

const row = 'flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none transition-colors hover:bg-white/[0.06] focus-visible:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0';

function SubHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="mb-1 flex items-center gap-1 border-b border-border pb-1">
      <button type="button" onClick={onBack} aria-label="Voltar" className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"><ChevronLeft className="size-4" /></button>
      <p className="text-sm font-medium">{title}</p>
    </div>
  );
}

/**
 * O "⋮" do cabeçalho do drawer: as ações do lead (registrar contato, avançar, descartar, não contatar) e a posição
 * na Pipeline, onde clicar numa etapa move o card. Registrar contato e Não contatar abrem um segundo painel, que desliza.
 */
export function LeadMoreMenu({ leadId, entry, contacts, canDiscard, canBlock }: {
  leadId: string;
  entry: EntryInfo | null;
  contacts: ContactMenuItem[];
  canDiscard: boolean;
  canBlock: boolean;
}) {
  const stage = useStageChange(entry);
  const [open, setOpen] = useState(false);
  const [panel, setPanelState] = useState<'contato' | 'bloquear' | null>(null);
  // O segundo painel continua com o conteúdo enquanto desliza de volta.
  const [shown, setShown] = useState<'contato' | 'bloquear'>('contato');
  const setPanel = (p: 'contato' | 'bloquear' | null) => { if (p) setShown(p); setPanelState(p); };
  const mainRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  // A altura acompanha o painel aberto (anima junto com o deslize).
  useLayoutEffect(() => {
    if (!open) { setHeight(undefined); return; }
    const el = panel ? sideRef.current : mainRef.current;
    if (el) setHeight(el.offsetHeight);
  }, [open, panel, shown]);
  const next = entry ? nextCommercialStage(entry.stage) : null;
  const current = entry ? COMMERCIAL_STAGES.findIndex((s) => s.key === entry.stage) : -1;
  const close = () => { setOpen(false); setPanel(null); };
  const move = (to: CommercialStage) => { close(); stage.change(to); };

  let side: ReactNode = null;
  if (shown === 'contato') {
    side = (
      <>
        <SubHeader title="Registrar contato" onBack={() => setPanel(null)} />
        {contacts.map((c) => {
          const { label, icon: Icon } = CONTACT[c.kind];
          return <Link key={c.kind} href={c.href} scroll={false} onClick={close} className={row}><Icon className="text-muted-foreground" />{label}</Link>;
        })}
      </>
    );
  } else {
    side = (
      <form action={blockLeadAction}>
        <input type="hidden" name="leadId" value={leadId} />
        <SubHeader title="Não contatar" onBack={() => setPanel(null)} />
        <p className="px-2 py-1.5 text-sm leading-relaxed text-muted-foreground">Vale para o negócio todo: nenhuma mensagem sai mais para ele. Para desfazer, arraste o card de volta no quadro.</p>
        <div className="px-2 pt-1 pb-1.5"><Button type="submit" variant="danger" className="h-8 w-full"><Ban />Marcar como não contatar</Button></div>
      </form>
    );
  }

  return (
    <>
      <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) setPanel(null); }}>
        <Popover.Trigger aria-label="Ações do lead" data-tip="Ações" className="press grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-white/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-popup-open:bg-white/10 data-popup-open:text-foreground">
          {stage.pending ? <Loader2 className="size-4 animate-spin" /> : <MoreVertical className="size-4" />}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} align="start" className="z-[1100]">
            <Popover.Popup className="w-64 origin-(--transform-origin) overflow-hidden rounded-lg border border-border-strong bg-card text-foreground shadow-overlay outline-none transition-[opacity,scale] duration-150 ease-(--ease-out-expo) data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
              {/* Dois painéis lado a lado: o segundo entra deslizando da direita. */}
              <div style={{ height }} className="overflow-hidden transition-[height] duration-200 ease-(--ease-out-expo)">
              <div className={`flex w-[200%] items-start transition-transform duration-200 ease-(--ease-out-expo) ${panel ? '-translate-x-1/2' : 'translate-x-0'}`}>
                <div ref={mainRef} className="w-1/2 p-1.5" aria-hidden={!!panel} inert={!!panel}>
                  <button type="button" onClick={() => setPanel('contato')} className={row}><MessageCircle className="text-muted-foreground" /><span className="flex-1">Registrar contato</span><ChevronRight className="text-muted-foreground" /></button>
                  {next && <button type="button" disabled={stage.pending} onClick={() => move(next)} className={row}><ArrowRight className="text-muted-foreground" />{COMMERCIAL_STAGES.find((s) => s.key === next)?.label}</button>}
                  {canDiscard && (
                    <form action={discardLeadAction} onSubmit={close}>
                      <input type="hidden" name="leadId" value={leadId} />
                      <button type="submit" className={row}><Trash2 className="text-muted-foreground" />Descartar</button>
                    </form>
                  )}
                  {canBlock && <button type="button" onClick={() => setPanel('bloquear')} className={row}><Ban className="text-muted-foreground" /><span className="flex-1">Não contatar</span><ChevronRight className="text-muted-foreground" /></button>}

                  {entry && (
                    <div className="mt-1.5 border-t border-border pt-2">
                      <p className="px-2 pb-1 text-xs text-muted-foreground">Na pipeline</p>
                      <ol className="relative">
                        {COMMERCIAL_STAGES.map((s, i) => {
                          const isCurrent = i === current;
                          const passed = i < current && entry.stage !== 'perdido';
                          return (
                            <li key={s.key}>
                              <button
                                type="button"
                                disabled={isCurrent || stage.pending}
                                onClick={() => move(s.key)}
                                data-tip={isCurrent ? undefined : `Mover para ${s.label}`}
                                data-tip-side="left"
                                className={`flex h-7 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] outline-none ${isCurrent ? 'bg-white/[0.06] font-medium text-foreground' : 'cursor-pointer text-muted-foreground hover:bg-white/[0.04] hover:text-foreground'}`}
                              >
                                <span className={`grid size-4 shrink-0 place-items-center rounded-full border ${isCurrent ? 'border-foreground bg-foreground text-background' : passed ? 'border-neutral-500 text-neutral-400' : 'border-neutral-700'}`}>
                                  {(isCurrent || passed) && <Check className="size-2.5" strokeWidth={3} />}
                                </span>
                                <span className="flex-1 truncate">{s.label}</span>
                                {isCurrent && <span className="text-[11px] text-muted-foreground">atual</span>}
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}
                </div>
                <div ref={sideRef} className="w-1/2 p-1.5" aria-hidden={!panel} inert={!panel}>{side}</div>
              </div>
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {stage.dialog}
    </>
  );
}
