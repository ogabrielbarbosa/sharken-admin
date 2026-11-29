import { materialText, type Lead } from '@lps/domain';
import type { Db } from './client';
import { getLead } from './leads';
import { LEAD_NOT_FOUND } from './pages';
import { advanceEntry } from './pipeline-entries';

export const MATERIAL_MISSING = 'Cole o link da página ou do vídeo antes de enviar o material.';

type MaterialKind = 'pagina' | 'video';

/**
 * Cria um link rastreado por material do lead (página e vídeo) e monta a mensagem.
 * Os links só contam clique depois de `markMaterialSent`; se a mensagem não sair, ficam sem envio e não contam.
 */
export async function prepareMaterial(db: Db, leadId: string, baseUrl: string): Promise<{ text: string; linkIds: string[] } | { error: string }> {
  const lead = await getLead(db, leadId);
  if (!lead) return { error: LEAD_NOT_FOUND };
  const items = ([['pagina', lead.page_url], ['video', lead.loom_url]] as const).filter((i): i is readonly [MaterialKind, string] => !!i[1]);
  if (!items.length) return { error: MATERIAL_MISSING };
  // O tipo Lead não traz workspace_id, mas a linha traz: o cliente sem escopo (worker) também grava no workspace certo.
  const workspaceId = (lead as Lead & { workspace_id: string }).workspace_id;
  const { data, error } = await db
    .from('material_links')
    .insert(items.map(([kind, url]) => ({ workspace_id: workspaceId, lead_id: lead.id, kind, url })))
    .select('id, kind');
  if (error) throw new Error(error.message);
  const rows = data as { id: string; kind: MaterialKind }[];
  const base = baseUrl.replace(/\/+$/, '');
  const urls: Partial<Record<MaterialKind, string>> = {};
  for (const r of rows) urls[r.kind] = `${base}/api/m/${r.id}`;
  return { text: materialText(lead, urls), linkIds: rows.map((r) => r.id) };
}

export type SentMaterial = { id: string; kind: MaterialKind; url: string; sent_at: string; via: 'whatsapp' | 'email' | null; clicks: number; first_clicked_at: string | null; last_clicked_at: string | null };

/** Links de material já enviados, do mais recente para o mais antigo (os preparados e não enviados ficam de fora). */
export async function listSentMaterial(db: Db, leadId: string): Promise<SentMaterial[]> {
  const { data, error } = await db
    .from('material_links')
    .select('id, kind, url, sent_at, message_id, email_id, clicks, first_clicked_at, last_clicked_at')
    .eq('lead_id', leadId)
    .not('sent_at', 'is', null)
    .order('sent_at', { ascending: false });
  if (error) throw new Error(error.message);
  return ((data ?? []) as (Omit<SentMaterial, 'via'> & { message_id: string | null; email_id: string | null })[]).map(({ message_id, email_id, ...l }) => ({
    ...l, via: message_id ? 'whatsapp' : email_id ? 'email' : null,
  }));
}

/** Lead dos links (todos do mesmo lead), ou null. O envio marca o lead do material, não o do número. */
export async function materialLeadOf(db: Db, linkIds: string[]): Promise<string | null> {
  if (!linkIds.length) return null;
  const { data, error } = await db.from('material_links').select('lead_id').in('id', linkIds);
  if (error) throw new Error(error.message);
  const leads = [...new Set(((data ?? []) as { lead_id: string }[]).map((r) => r.lead_id))];
  return leads.length === 1 ? leads[0]! : null;
}

/**
 * Material saiu (WhatsApp ou email): grava o envio nos links e move a Comercial para Material enviado.
 * Só move quando algum link do lead foi gravado (ids de outro lead ou lista vazia não contam).
 */
export async function markMaterialSent(
  db: Db,
  leadId: string,
  linkIds: string[],
  ref: { messageId?: string; emailId?: string },
  by: string | null,
): Promise<void> {
  if (!linkIds.length) return;
  const { data, error } = await db
    .from('material_links')
    .update({ sent_at: new Date().toISOString(), message_id: ref.messageId ?? null, email_id: ref.emailId ?? null })
    .in('id', linkIds)
    .eq('lead_id', leadId)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) return;
  await advanceEntry(db, leadId, 'material_enviado', by);
}

const MATERIAL_LINK = /\/api\/m\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/**
 * Links de material do workspace que aparecem no texto (`/api/m/<id>`) e ainda não foram enviados. Serve ao reenvio de uma
 * mensagem que falhou, que já não tem os ids da preparação: o material continua contando e o card chega a Material enviado.
 * O já enviado fica de fora, para o envio dele não ser reescrito.
 */
export async function unsentMaterialIn(db: Db, body: string): Promise<string[]> {
  const ids = [...new Set([...body.matchAll(MATERIAL_LINK)].map((m) => m[1]!.toLowerCase()))];
  if (!ids.length) return [];
  const { data, error } = await db.from('material_links').select('id').in('id', ids).is('sent_at', null);
  if (error) throw new Error(error.message);
  return ((data ?? []) as { id: string }[]).map((r) => r.id);
}
