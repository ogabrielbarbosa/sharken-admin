import { secretMatches } from '@lps/config';
import { createAdminClient, fetchAll } from '@lps/db';
import { selectExpired, type RetentionRow } from '@lps/domain';

const ASSETS_BUCKET = 'lead-assets';

export async function GET(request: Request) {
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!secretMatches(token, process.env.CRON_SECRET)) return Response.json({ error: 'não autorizado' }, { status: 401 });

  const db = createAdminClient();
  const now = new Date();

  const leads = await fetchAll<RetentionRow>((from, to) =>
    db.from('leads').select('id, created_at, contacted_at, follow_up_at, responded_at, clients(id), contacts:contacts!contacts_lead_id_fkey(id), entries:pipeline_entries(stage)').order('id').range(from, to) as never,
  );
  const { expired, skipped } = selectExpired(leads, now);
  if (skipped.length) console.error(`retention: ${skipped.length} lead(s) sem os dados de cliente, contato ou etapa; nada apagado neles`);
  for (const lead of expired) {
    const { data: assets } = await db.from('lead_assets').select('storage_path').eq('lead_id', lead.id).not('storage_path', 'is', null);
    const paths = (assets ?? []).map((a) => a.storage_path as string);
    if (paths.length) await db.storage.from(ASSETS_BUCKET).remove(paths);
    // Arquivos, eventos e o restante saem junto. A lista de não contatar é outra tabela e permanece.
    await db.from('leads').delete().eq('id', lead.id);
  }
  return Response.json({ removedLeads: expired.length });
}
