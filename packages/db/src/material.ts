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

/** Material saiu (WhatsApp ou email): grava o envio nos links e move a Comercial para Material enviado. */
export async function markMaterialSent(
  db: Db,
  leadId: string,
  linkIds: string[],
  ref: { messageId?: string; emailId?: string },
  by: string | null,
): Promise<void> {
  if (linkIds.length) {
    const { error } = await db
      .from('material_links')
      .update({ sent_at: new Date().toISOString(), message_id: ref.messageId ?? null, email_id: ref.emailId ?? null })
      .in('id', linkIds)
      .eq('lead_id', leadId);
    if (error) throw new Error(error.message);
  }
  await advanceEntry(db, leadId, 'material_enviado', by);
}
