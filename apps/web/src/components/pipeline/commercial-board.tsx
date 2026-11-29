'use client';

import { COMMERCIAL_STAGES, OPT_OUT_LOST_REASON, type CommercialStage } from '@lps/domain';
import { useState } from 'react';
import { moveEntryAction, setEntryResponsibleAction } from '@/app/painel/pipeline/actions';
import { groupEntries, pipelineHref, type BoardEntry, type MaterialOpened, type PipelineFilters } from '@/lib/commercial-board';
import { crmHref } from '@/lib/crm';
import type { Member } from '@/lib/members';
import { Column } from './column';
import { EntryCard, ResponsibleContext, type CardContact } from './lead-card';
import { LostDialog, RestoreDialog } from './lost-dialog';
import { Notice, useStageAction } from './stage-action';

const EMPTY: Partial<Record<CommercialStage, string>> = {
  novo_lead: 'Nenhum lead novo.',
  tentando_contato: 'Ninguém esperando resposta.',
  em_conversa: 'Nenhuma conversa em andamento.',
  qualificado: 'Arraste para cá quem aceitou receber o material.',
  material_enviado: 'Nenhum material enviado.',
  negociacao: 'Nenhuma negociação.',
  ganho: 'Nenhum negócio fechado ainda.',
};

/** Quem pediu para parar não volta pelo quadro (o servidor também recusa). */
const OPTED_OUT = 'Esta pessoa pediu para não receber mensagens.';

const LABEL = Object.fromEntries(COMMERCIAL_STAGES.map((s) => [s.key, s.label])) as Record<CommercialStage, string>;

/**
 * Quadro da Pipeline Comercial. Qualquer card vai para qualquer coluna; soltar em Perdido pede o motivo
 * (e, vindo de Novo lead, oferece Descartar). Perdido fica recolhida, como Descartados no quadro do batch.
 */
export function CommercialBoard({ entries, origins, contacts, opened, filters, openId, members, now }: {
  entries: BoardEntry[];
  /** Nome da origem de cada lead (batch ou "Manual"). */
  origins: Record<string, string>;
  contacts: Record<string, CardContact[]>;
  /** Material enviado: o que cada lead abriu. */
  opened: Record<string, MaterialOpened>;
  filters: PipelineFilters;
  openId?: string;
  members: Member[];
  now: string;
}) {
  const [tab, setTab] = useState<CommercialStage>('novo_lead');
  const [showLost, setShowLost] = useState(false);
  const [dragging, setDragging] = useState<BoardEntry | null>(null);
  const [lost, setLost] = useState<BoardEntry | null>(null);
  const [restore, setRestore] = useState<{ entry: BoardEntry; to: CommercialStage } | null>(null);
  const { notice, run, pending, show } = useStageAction();
  const at = new Date(now);
  const byStage = groupEntries(entries);

  const dropOn = (to: CommercialStage) => {
    const entry = dragging;
    if (!entry || entry.stage === to) return undefined;
    return () => {
      setDragging(null);
      if (to === 'perdido') setLost(entry);
      else if (entry.stage === 'perdido' && entry.lost_reason === OPT_OUT_LOST_REASON) show({ tone: 'warning', text: OPTED_OUT });
      // Bloqueado no painel: voltar tira o bloqueio, então pede confirmação.
      else if (entry.lead.stage === 'nao_contatar') setRestore({ entry, to });
      else run(() => moveEntryAction(entry.lead_id, to));
    };
  };

  const hrefOf = (entry: BoardEntry) => {
    // Um contato só: abre a conversa direto. Vários (ou nenhum): a lista de conversas do lead.
    const list = contacts[entry.lead_id] ?? [];
    return list.length === 1 ? crmHref(list[0].chat_state ?? 'aberto', { contato: list[0].id }) : pipelineHref(filters, { lead: entry.lead_id });
  };

  return (
    <ResponsibleContext.Provider value={{ members, pending, assign: (leadId, userId) => run(() => setEntryResponsibleAction(leadId, userId)) }}>
      <div role="tablist" aria-label="Etapas" className="mb-3 flex gap-1 overflow-x-auto md:hidden">
        {COMMERCIAL_STAGES.map((s) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-selected={tab === s.key}
            onClick={() => setTab(s.key)}
            className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm ${tab === s.key ? 'bg-primary font-medium text-primary-foreground' : 'text-muted-foreground'}`}
          >
            {s.label}
            <span className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs ${tab === s.key ? 'bg-neutral-300' : 'bg-secondary text-foreground'}`}>{byStage[s.key].length}</span>
          </button>
        ))}
      </div>
      {notice && <div className="mb-3"><Notice notice={notice} /></div>}
      <div className="flex flex-col gap-4 md:min-h-96 md:flex-1 md:flex-row md:gap-3 md:overflow-x-auto md:pb-2">
        {COMMERCIAL_STAGES.map((s) => {
          const list = byStage[s.key];
          const isLost = s.key === 'perdido';
          const drop = dropOn(s.key);
          return (
            <Column
              key={s.key}
              label={s.label}
              count={list.length}
              visible={tab === s.key}
              // No celular a aba já é a escolha de ver os perdidos.
              collapsed={isLost && !showLost && tab !== 'perdido'}
              onExpand={() => setShowLost(true)}
              onCollapse={isLost ? () => setShowLost(false) : undefined}
              empty={EMPTY[s.key]}
              trash={isLost ? { armed: !!dragging && dragging.stage !== 'perdido', onDrop: drop ?? (() => setDragging(null)), label: 'Solte para marcar como perdido' } : undefined}
              target={!isLost && drop ? { onDrop: drop } : undefined}
            >
              {list.map((entry) => (
                <EntryCard
                  key={entry.id}
                  entry={entry}
                  lead={entry.lead}
                  origin={origins[entry.lead_id] ?? 'Manual'}
                  href={hrefOf(entry)}
                  active={entry.lead_id === openId}
                  contactsCount={contacts[entry.lead_id]?.length ?? 0}
                  now={at}
                  drag={{ onStart: () => setDragging(entry), onEnd: () => setDragging(null) }}
                  materialHref={(kind) => pipelineHref(filters, { lead: entry.lead_id, material: kind })}
                  opened={opened[entry.lead_id]}
                />
              ))}
            </Column>
          );
        })}
      </div>
      {lost && <LostDialog key={lost.id} leadId={lost.lead_id} leadName={lost.lead.name} from={lost.stage} onClose={() => setLost(null)} onStale={(text) => show({ tone: 'warning', text })} />}
      {restore && <RestoreDialog key={restore.entry.id} leadId={restore.entry.lead_id} leadName={restore.entry.lead.name} to={restore.to} toLabel={LABEL[restore.to]} onClose={() => setRestore(null)} />}
    </ResponsibleContext.Provider>
  );
}
