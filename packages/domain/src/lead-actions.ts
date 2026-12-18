import { describeChange, type LeadChange } from './lead-edit';
import { commercialStageLabel } from './pipelines';
import { REPLY_CHANNELS, type ReplyChannel } from './strategies';
import { canTransition, type LeadStage } from './stages';

export type LeadAction = 'descartar' | 'nao_contatar';

export function availableActions(lead: { stage: LeadStage }): LeadAction[] {
  const actions: LeadAction[] = [];
  if (canTransition(lead.stage, 'descartado')) actions.push('descartar');
  if (canTransition(lead.stage, 'nao_contatar')) actions.push('nao_contatar');
  return actions;
}

const LABELS: Record<string, string> = {
  reanalise: 'Voltou para a análise (regras novas de descarte)',
  enriquecido: 'Contatos procurados no site, WHOIS e CNPJ',
  dados_do_agente: 'Dados recebidos do agente de prospecção',
  instagram_do_site: 'Instagram achado no site',
  reencontrado: 'Encontrado de novo em outro batch',
  instagram_atualizado: 'Instagram analisado',
  encontrado: 'Encontrado no batch',
  cadastrado: 'Cadastrado à mão',
  google_lido: 'Dados puxados do Google',
  site_lido: 'Site lido de novo',
  erro_google: 'Não foi possível ler o Google',
  juntado: 'Juntado com um lead duplicado',
  etapa_revisar: 'Análise concluída',
  etapa_gerando_material: 'Avançado na revisão',
  etapa_revisar_material: 'Material pronto para revisão',
  etapa_aguardando: 'Enviado para Aguardar',
  etapa_follow_up_feito: 'Follow-up concluído',
  etapa_conversa: 'Respondeu no WhatsApp',
  etapa_abordar: 'Material aprovado',
  etapa_completar: 'Enviado para Completar',
  etapa_crm: 'Loom anexado, no CRM',
  etapa_pagina: 'Informações completas',
  etapa_video: 'Página anexada',
  etapa_vendido: 'Venda registrada',
  etapa_sem_interesse: 'Sem interesse',
  etapa_descartado: 'Descartado',
  etapa_nao_contatar: 'Marcado como não contatar',
  pagina_gerada: 'Página de exemplo gerada',
  video_renderizado: 'Vídeo renderizado',
  conversa_aberta: 'Aberto no WhatsApp',
  contato_enviado: 'Envio confirmado por você',
  follow_up_enviado: 'Follow-up confirmado por você',
  abertura: 'O lead abriu a página',
  numero_invalido: 'Número inválido',
  pediu_para_parar: 'Pediu para parar',
  modelo_removido: 'Modelo removido',
  erro_analise: 'Erro na análise',
  erro_pagina: 'Erro ao gerar a página',
  erro_video: 'Erro ao renderizar o vídeo',
  retorno_marcado: 'Retorno marcado',
  retorno_concluido: 'Retorno concluído',
  email_devolvido: 'Email devolvido',
  email_pediu_para_parar: 'Pediu por email para parar',
  ligacao_pediu_para_parar: 'Pediu na ligação para parar',
};

export function describeEvent(event: { type: string; data?: unknown }): string {
  if (event.type === 'dados_editados') return describeChange(event.data as LeadChange);
  if (event.type === 'pipeline_etapa') {
    const d = (event.data ?? {}) as { from?: string | null; to?: string; automatico?: boolean };
    const move = d.from ? `${commercialStageLabel(d.from)} → ${commercialStageLabel(d.to)}` : `entrou em ${commercialStageLabel(d.to)}`;
    return `Pipeline: ${move}${d.automatico ? ' (automático)' : ''}`;
  }
  if (event.type.startsWith('estrategia_')) {
    const d = (event.data ?? {}) as { estrategia?: string; step?: string; canal?: string | null; objecao?: string | null };
    const name = d.estrategia ?? 'estratégia';
    switch (event.type) {
      case 'estrategia_entrou': return `Entrou na estratégia ${name}`;
      case 'estrategia_saiu': return `Saiu da estratégia ${name}`;
      case 'estrategia_step': return `${name}: ${d.step ?? 'step'} feito`;
      case 'estrategia_step_desfeito': return `${name}: desmarcou ${d.step ?? 'step'}`;
      case 'estrategia_resposta': return d.canal ? `${name}: respondeu por ${REPLY_CHANNELS[d.canal as ReplyChannel] ?? d.canal}` : `${name}: resposta desmarcada`;
      case 'estrategia_objecao': return d.objecao ? `${name}: objeção "${d.objecao}"` : `${name}: objeção removida`;
    }
  }
  if (event.type === 'material_aberto') return (event.data as { kind?: string } | null)?.kind === 'video' ? 'Abriu o vídeo' : 'Abriu a página';
  if ((event.data as { restaurado?: boolean } | null | undefined)?.restaurado) return 'Voltou dos Descartados';
  return LABELS[event.type] ?? event.type.replace(/_/g, ' ');
}
