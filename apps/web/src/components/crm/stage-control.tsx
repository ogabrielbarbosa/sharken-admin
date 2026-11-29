'use client';

import { COMMERCIAL_STAGES, OPT_OUT_LOST_REASON, type CommercialStage, type LeadStage, type PipelineEntry } from '@lps/domain';
import { useState, type ReactNode } from 'react';
import { moveEntryAction } from '@/app/painel/pipeline/actions';
import { LostDialog } from '@/components/pipeline/lost-dialog';
import { useStageAction } from '@/components/pipeline/stage-action';
import { STAGE_TONE, TONE_DOT } from '@/lib/crm';

/** Entrada da Comercial que o CRM e a ficha mostram e mudam. */
export type EntryInfo = Pick<PipelineEntry, 'stage' | 'lost_reason'> & { leadId: string; leadName: string; leadStage: LeadStage };

export const STAGE_OPTIONS = COMMERCIAL_STAGES.map((s) => ({ value: s.key, label: s.label, dot: TONE_DOT[STAGE_TONE[s.key]] }));

const OPTED_OUT = 'Esta pessoa pediu para não receber mensagens.';

/**
 * Mudar a etapa como no quadro: Perdido pede o motivo (diálogo), quem pediu para parar não sai de Perdido
 * e o negócio bloqueado no painel só volta com confirmação (tira o bloqueio).
 */
export function useStageChange(entry: EntryInfo | null): { change: (to: CommercialStage) => void; dialog: ReactNode; pending: boolean; error: string | null } {
  const { pending, notice, run, show } = useStageAction();
  const [lost, setLost] = useState(false);
  const change = (to: CommercialStage) => {
    if (!entry || entry.stage === to) return;
    if (to === 'perdido') { setLost(true); return; }
    if (entry.stage === 'perdido' && entry.lost_reason === OPT_OUT_LOST_REASON) { show({ tone: 'warning', text: OPTED_OUT }); return; }
    if (entry.leadStage === 'nao_contatar' && !window.confirm('O negócio sai da lista de não contatar e volta a poder receber mensagens. Continuar?')) return;
    run(() => moveEntryAction(entry.leadId, to));
  };
  const dialog = lost && entry
    ? <LostDialog leadId={entry.leadId} leadName={entry.leadName} from={entry.stage} onClose={() => setLost(false)} onStale={(text) => show({ tone: 'warning', text })} />
    : null;
  return { change, dialog, pending, error: notice?.text ?? null };
}
