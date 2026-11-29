'use client';

import type { PipelineResult } from '@lps/db';
import type { CommercialStage } from '@lps/domain';
import { Trash2, Undo2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { discardAction, moveEntryAction } from '@/app/painel/pipeline/actions';
import { Button, Field, Textarea } from '@/components/ui';
import { Modal } from './modal';
import { Notice, STALE_NOTICE, useStageAction } from './stage-action';

/**
 * Card solto em Perdido: motivo opcional. De Novo lead, "Descartar" é o atalho da triagem
 * (o lead fica Descartado e a perda leva o motivo "Descartado").
 * Se o lead já mudou de etapa, o diálogo fecha e `onStale` leva o aviso ao quadro.
 */
export function LostDialog({ leadId, leadName, from, onClose, onStale }: { leadId: string; leadName: string; from: CommercialStage; onClose: () => void; onStale: (text: string) => void }) {
  const [reason, setReason] = useState('');
  const { pending, notice, run } = useStageAction();
  const done = (r: PipelineResult) => {
    if (r.ok) onClose();
    else if (r.error === STALE_NOTICE) { onClose(); onStale(r.error); }
  };
  return (
    <Modal
      title={`Marcar ${leadName} como perdido`}
      onClose={onClose}
      footer={
        <>
          <div>
            {from === 'novo_lead' && (
              <Button variant="ghost" disabled={pending} onClick={() => run(() => discardAction([leadId]), done)} data-tip="Tira o lead da triagem: ele fica como Descartado">
                <Trash2 />Descartar
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" disabled={pending} onClick={onClose}>Cancelar</Button>
            <Button disabled={pending} onClick={() => run(() => moveEntryAction(leadId, 'perdido', reason), done)}><XCircle />Marcar como perdido</Button>
          </div>
        </>
      }
    >
      <form className="space-y-3 p-6" onSubmit={(e) => { e.preventDefault(); run(() => moveEntryAction(leadId, 'perdido', reason), done); }}>
        <Field label="Motivo" hint="Opcional. Fica no histórico do lead.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Ex.: sem orçamento agora" />
        </Field>
        <Notice notice={notice} />
      </form>
    </Modal>
  );
}

/** Lead bloqueado no painel (Não contatar) saindo de Perdido: tirar o bloqueio pede confirmação. */
export function RestoreDialog({ leadId, leadName, to, toLabel, onClose }: { leadId: string; leadName: string; to: CommercialStage; toLabel: string; onClose: () => void }) {
  const { pending, notice, run } = useStageAction();
  return (
    <Modal
      title={`Voltar ${leadName} para ${toLabel}?`}
      onClose={onClose}
      footer={
        <>
          <span />
          <div className="flex items-center gap-1">
            <Button variant="ghost" disabled={pending} onClick={onClose}>Cancelar</Button>
            <Button disabled={pending} onClick={() => run(() => moveEntryAction(leadId, to), (r) => { if (r.ok) onClose(); })}><Undo2 />Voltar ao quadro</Button>
          </div>
        </>
      }
    >
      <div className="space-y-3 p-6 text-sm">
        <p className="text-muted-foreground">O negócio sai da lista de não contatar e volta a poder receber mensagens.</p>
        <Notice notice={notice} />
      </div>
    </Modal>
  );
}
