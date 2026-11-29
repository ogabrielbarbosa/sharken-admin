'use server';

import { addContactToLead, addManualLead, deleteBatch, getBatch } from '@lps/db';
import { manualLead, toMobileE164 } from '@lps/domain';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { authedDb, getSession } from '@/lib/auth';

const BUCKET = 'lead-assets';
type Result = { error?: string };

const refresh = () => revalidatePath('/painel', 'layout');

// ── Batch ───────────────────────────────────────────────────────────────

/** Apaga o batch e os leads dele que não chegaram ao CRM, e volta para a lista. */
export async function deleteBatchAction(batchId: string): Promise<Result> {
  const db = await authedDb();
  try {
    const { storagePaths } = await deleteBatch(db, batchId);
    if (storagePaths.length) await db.storage.from(BUCKET).remove(storagePaths);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Não foi possível apagar o batch.' };
  }
  refresh();
  redirect('/painel/batches');
}

/** Batch manual: cadastra um lead e manda para a análise. `notice` quando o negócio já era conhecido. */
export async function addManualLeadAction(batchId: string, form: FormData): Promise<Result & { notice?: string }> {
  const db = await authedDb();
  const batch = await getBatch(db, batchId);
  if (batch?.source !== 'manual') return { error: 'Só batches manuais aceitam leads cadastrados à mão.' };
  const field = (k: string) => String(form.get(k) ?? '');
  const parsed = manualLead({
    name: field('name'), businessType: field('businessType'), phone: field('phone'), email: field('email'), instagram: field('instagram'),
    website: field('website'), city: field('city'), address: field('address'), description: field('description'),
  }, batch);
  if ('error' in parsed) return parsed;
  let known: boolean;
  try {
    ({ known } = await addManualLead(db, parsed.lead));
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Não foi possível adicionar o lead.' };
  }
  refresh();
  return known ? { notice: 'Esse negócio já existia. Ele aparece neste batch na etapa em que já estava, com os dados que faltavam.' } : {};
}

// ── Contatos do lead ────────────────────────────────────────────────────

/** Mais um número do mesmo negócio: vira outra conversa no CRM, ligada a este lead. */
export async function addLeadContactAction(leadId: string, name: string, phone: string): Promise<{ ok: true; contactId: string } | { ok: false; error: string }> {
  const db = await authedDb();
  const cleanName = name.trim();
  if (!cleanName) return { ok: false, error: 'Informe o nome.' };
  const mobile = toMobileE164(phone);
  if (!mobile) return { ok: false, error: 'Informe um celular válido, com DDD.' };
  try {
    const contact = await addContactToLead(db, leadId, { name: cleanName, phone_e164: mobile }, (await getSession()).user.id);
    refresh();
    return { ok: true, contactId: contact.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Não foi possível adicionar o número.' };
  }
}
