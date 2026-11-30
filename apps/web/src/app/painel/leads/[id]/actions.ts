'use server';

import { getEnv } from '@lps/config';
import { addToDoNotContact, getEmail, getLead, insertCall, markMaterialSent, moveLead, OPT_OUT_REASON, logEvent, prepareMaterial, recordStrategyReply, setNextAction, syncEntryWithLead } from '@lps/db';
import { isCallOutcome, nextActionInDays, OPT_OUT_LOST_REASON, parseDuration, parseLocalDateTime, unfilledFields, type Lead } from '@lps/domain';
import { sendLeadEmail } from '@lps/integrations';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { openConversationAction } from '@/app/painel/pipeline/actions';
import { authedDb, getSession } from '@/lib/auth';
import { materialIdsIn } from '@/lib/crm';

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const leadHref = (id: string) => `/painel/leads/${id}`;
/** Para onde voltar depois de salvar: a ficha, ou o drawer da Pipeline de onde o formulário foi aberto. */
const backTo = (form: FormData, id: string) => {
  const back = text(form, 'back');
  return back.startsWith('/painel/') && !back.startsWith('//') ? back : leadHref(id);
};
const refreshAll = () => revalidatePath('/painel', 'layout');

/** "nao" | "1" | "3" | "7" (dias, às 9h) | "data" (campo quando). Null: sem retorno. */
function nextActionFrom(form: FormData): Date | null | 'invalida' {
  const choice = text(form, 'retorno');
  if (!choice || choice === 'nao') return null;
  if (choice === 'data') return parseLocalDateTime(text(form, 'retorno_quando')) ?? 'invalida';
  const days = Number(choice);
  return Number.isInteger(days) && days > 0 && days <= 60 ? nextActionInDays(days) : 'invalida';
}

/** Pediu para parar (por email ou ligação): bloqueia o negócio todo, como no WhatsApp. Desfazer fica travado (OPT_OUT_REASON). */
async function optOut(db: Awaited<ReturnType<typeof authedDb>>, lead: Lead, event: string, by: string, email?: string | null) {
  await addToDoNotContact(db, { phone_e164: lead.phone_e164, place_id: lead.place_id, instagram_url: lead.instagram_url, email: email ?? lead.email, reason: OPT_OUT_REASON });
  await logEvent(db, lead.id, event, { por: by });
  const entry = { by, lostReason: OPT_OUT_LOST_REASON };
  if (lead.stage !== 'nao_contatar') {
    await moveLead(db, lead, 'nao_contatar', { exit_reason: 'Pediu para parar', next_action_at: null, next_action_note: null }, {}, entry);
    return;
  }
  // Já bloqueado no painel: a entrada da Comercial passa a dizer que a pessoa pediu para parar.
  try {
    await syncEntryWithLead(db, lead, 'nao_contatar', { ...entry, automatico: true });
  } catch (err) {
    console.error('lead: motivo do pedido para parar na pipeline falhou', err);
  }
}

export async function sendEmailAction(form: FormData): Promise<{ error?: string }> {
  const { user, workspace } = await getSession();
  const db = await authedDb();
  const lead = await getLead(db, text(form, 'leadId'));
  if (!lead) return { error: 'Lead não encontrado.' };
  const subject = text(form, 'subject');
  const body = String(form.get('body') ?? '');
  const missing = unfilledFields(`${subject}\n${body}`);
  if (missing.length) return { error: `Complete antes de enviar: ${missing.join(', ')}.` };
  const next = nextActionFrom(form);
  if (next === 'invalida') return { error: 'Escolha uma data válida para o retorno.' };
  const replyId = text(form, 'replyTo');
  const replyTo = replyId ? await getEmail(db, replyId) : null;
  if (replyTo && replyTo.lead_id !== lead.id) return { error: 'Email de outro lead.' };

  const out = await sendLeadEmail(db, workspace.id, {
    lead, to: text(form, 'to'), subject, body, track: form.get('track') === 'on', replyTo, by: user.id,
  });
  if (out.error) {
    refreshAll();
    return { error: out.error };
  }
  // Material no email: grava o envio nos links que seguem no texto e move para Material enviado. O email já saiu.
  const materialIds = materialIdsIn(body, text(form, 'materialLinkIds').split(',').filter(Boolean));
  if (materialIds.length && out.id) {
    try {
      await markMaterialSent(db, lead.id, materialIds, { emailId: out.id }, user.id);
    } catch (err) {
      console.error('lead: registro do material no email falhou', err);
    }
  }
  if (next) await setNextAction(db, lead.id, next, text(form, 'retorno_nota') || 'Follow-up do email', user.id);
  refreshAll();
  redirect(backTo(form, lead.id));
}

/**
 * Ficha › Enviar material pelo WhatsApp: abre (ou cria) a conversa e leva a mensagem do material, com links rastreados novos,
 * para o campo. Nada sai sem o clique em Enviar. Avisa quando o número já é contato de outro lead.
 */
export async function materialOnWhatsAppAction(leadId: string): Promise<{ ok: true; href: string; warning?: string } | { ok: false; error: string }> {
  const open = await openConversationAction(leadId);
  if (!open.ok) return open;
  try {
    const out = await prepareMaterial(await authedDb(), leadId, getEnv().APP_URL);
    if ('error' in out) return { ok: false, error: out.error };
    return { ...open, href: `${open.href}&${new URLSearchParams({ texto: out.text, material: out.linkIds.join(',') })}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Não foi possível montar o material.' };
  }
}

export async function logCallAction(form: FormData): Promise<{ error?: string }> {
  const { user } = await getSession();
  const db = await authedDb();
  const lead = await getLead(db, text(form, 'leadId'));
  if (!lead) return { error: 'Lead não encontrado.' };
  const outcome = text(form, 'outcome');
  if (!isCallOutcome(outcome)) return { error: 'Escolha como foi a ligação.' };
  const durationRaw = text(form, 'duration');
  const duration = parseDuration(durationRaw);
  if (durationRaw && duration === null) return { error: 'Duração inválida. Use minutos (ex.: 4) ou minutos:segundos (ex.: 3:30).' };
  const next = outcome === 'pediu_para_parar' ? null : nextActionFrom(form);
  if (next === 'invalida') return { error: 'Escolha uma data válida para o retorno.' };

  await insertCall(db, {
    lead_id: lead.id, direction: text(form, 'direction') === 'entrada' ? 'entrada' : 'saida', phone: text(form, 'phone') || lead.phone_e164,
    outcome, duration_seconds: duration, note: text(form, 'note') || null, by_id: user.id,
  });
  // Ligação atendida conta como resposta na estratégia do lead (se ainda não tinha).
  if (outcome === 'atendeu') await recordStrategyReply(db, lead.id, 'ligacao').catch((err) => console.error('lead: resposta na estratégia falhou', err));
  if (outcome === 'pediu_para_parar') await optOut(db, lead, 'ligacao_pediu_para_parar', user.id);
  else if (next) await setNextAction(db, lead.id, next, text(form, 'retorno_nota') || null, user.id);
  else if (lead.next_action_at && form.get('concluir') === 'on') await setNextAction(db, lead.id, null, null, user.id);
  refreshAll();
  redirect(backTo(form, lead.id));
}

export async function setNextActionAction(form: FormData): Promise<{ error?: string }> {
  const { user } = await getSession();
  const db = await authedDb();
  const leadId = text(form, 'leadId');
  const next = nextActionFrom(form);
  if (next === 'invalida') return { error: 'Escolha uma data válida.' };
  if (!next) return { error: 'Escolha quando retornar.' };
  await setNextAction(db, leadId, next, text(form, 'retorno_nota') || null, user.id);
  refreshAll();
  redirect(backTo(form, leadId));
}

export async function clearNextActionAction(form: FormData) {
  const { user } = await getSession();
  const db = await authedDb();
  const leadId = text(form, 'leadId');
  await setNextAction(db, leadId, null, null, user.id);
  revalidatePath('/painel', 'layout');
}

/** Resposta por email pedindo para parar: a pessoa confirma no painel. */
export async function emailOptOutAction(form: FormData) {
  const { user } = await getSession();
  const db = await authedDb();
  const email = await getEmail(db, text(form, 'emailId'));
  if (!email) return;
  const lead = await getLead(db, email.lead_id);
  if (!lead) return;
  await optOut(db, lead, 'email_pediu_para_parar', user.id, email.direction === 'entrada' ? email.from_address : email.to_addresses[0]);
  revalidatePath('/painel', 'layout');
}
