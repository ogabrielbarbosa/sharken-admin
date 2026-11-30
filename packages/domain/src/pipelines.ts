import type { LeadStage } from './stages';
import type { ContactStatus } from './contacts';

export type PipelineKey = 'comercial';

export type CommercialStage =
  | 'novo_lead' | 'tentando_contato' | 'em_conversa' | 'qualificado'
  | 'material_enviado' | 'negociacao' | 'ganho' | 'perdido';

export const COMMERCIAL_STAGES: { key: CommercialStage; label: string }[] = [
  { key: 'novo_lead', label: 'Novo lead' },
  { key: 'tentando_contato', label: 'Tentando contato' },
  { key: 'em_conversa', label: 'Em conversa' },
  { key: 'qualificado', label: 'Qualificado' },
  { key: 'material_enviado', label: 'Material enviado' },
  { key: 'negociacao', label: 'Negociação' },
  { key: 'ganho', label: 'Ganho' },
  { key: 'perdido', label: 'Perdido' },
];

/** Rótulo da etapa; chave desconhecida volta como veio. */
export function commercialStageLabel(key: string | null | undefined): string {
  return COMMERCIAL_STAGES.find((s) => s.key === key)?.label ?? key ?? '—';
}

export type PipelineEntry = {
  id: string;
  workspace_id: string;
  pipeline: PipelineKey;
  lead_id: string;
  stage: CommercialStage;
  stage_changed_at: string;
  responsible_id: string | null;
  lost_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type AutoTrigger = 'primeiro_envio' | 'resposta' | 'material_enviado' | 'fechou' | 'parou';

export const DISCARD_REASON = 'Descartado';
// Motivo da perda quando o lead é bloqueado no painel (Não contatar).
export const BLOCK_REASON = 'Não contatar';
// Motivo da perda quando a própria pessoa pediu para parar: a restauração pelo painel nunca traz de volta.
export const OPT_OUT_LOST_REASON = 'Pediu para parar';

// Nova etapa depois de um gatilho automático, ou null se não muda.
export function stageAfter(current: CommercialStage, trigger: AutoTrigger): CommercialStage | null {
  switch (trigger) {
    case 'primeiro_envio':
      return current === 'novo_lead' ? 'tentando_contato' : null;
    case 'resposta':
      return current === 'novo_lead' || current === 'tentando_contato' || current === 'perdido' ? 'em_conversa' : null;
    case 'material_enviado':
      return current === 'novo_lead' || current === 'tentando_contato' || current === 'em_conversa' || current === 'qualificado'
        ? 'material_enviado' : null;
    case 'fechou':
      return current === 'ganho' ? null : 'ganho';
    case 'parou':
      return current === 'ganho' || current === 'perdido' ? null : 'perdido';
  }
}

/**
 * Descartar (tabela de Leads e do batch): lead na Comercial que não foi ganho nem perdido. Lead em revisar ainda sem
 * entrada também (ficou sem na janela do deploy ou num ensureEntry que falhou); o descarte cria a entrada.
 */
export function canDiscard(leadStage: LeadStage, entryStage: CommercialStage | null | undefined): boolean {
  if (leadStage === 'analisando' || leadStage === 'descartado' || leadStage === 'nao_contatar') return false;
  if (!entryStage) return leadStage === 'revisar';
  return entryStage !== 'ganho' && entryStage !== 'perdido';
}

const QUALIFIED_OR_LATER: CommercialStage[] = ['qualificado', 'material_enviado', 'negociacao', 'ganho'];

/** Entrada que já passou por Qualificado (o worker já devia ter as imagens do Instagram). */
export function isQualifiedOrLater(stage: CommercialStage | null | undefined): boolean {
  return !!stage && QUALIFIED_OR_LATER.includes(stage);
}

/** Etapa seguinte no quadro (o botão Avançar). Ganho e Perdido não avançam; Negociação vai para Ganho. */
export function nextCommercialStage(stage: CommercialStage): CommercialStage | null {
  if (stage === 'ganho' || stage === 'perdido') return null;
  return COMMERCIAL_STAGES[COMMERCIAL_STAGES.findIndex((s) => s.key === stage) + 1]?.key ?? null;
}

export function canMoveManually(from: CommercialStage, to: CommercialStage): boolean {
  return from !== to;
}

// Etapa na pipeline a partir do estado antigo (mesma regra da migração).
export function legacyStage(leadStage: LeadStage, contactStatuses: ContactStatus[]): CommercialStage | null {
  switch (leadStage) {
    case 'crm':
      return contactStatuses.includes('fechado') ? 'ganho' : 'novo_lead';
    case 'revisar': case 'completar': case 'pagina': case 'video':
      return 'novo_lead';
    case 'vendido':
      return 'ganho';
    case 'sem_interesse':
      return 'perdido';
    default:
      return null;
  }
}
