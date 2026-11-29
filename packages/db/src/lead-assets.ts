import type { LeadAsset } from '@lps/domain';
import type { Db } from './client';

export async function getAsset(db: Db, id: string): Promise<LeadAsset | null> {
  const { data } = await db.from('lead_assets').select('*').eq('id', id).maybeSingle();
  return (data as LeadAsset | null) ?? null;
}

export async function updateAsset(db: Db, id: string, patch: Partial<LeadAsset>) {
  const { error } = await db.from('lead_assets').update(patch).eq('id', id);
  if (error) throw new Error(`Falha ao atualizar item: ${error.message}`);
}
