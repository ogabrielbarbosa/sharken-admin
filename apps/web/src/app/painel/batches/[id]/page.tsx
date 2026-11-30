import { commercialStagesOf, LEADS_PAGE, listAllLeads, listBatches, listLeads, listStrategies, NO_BATCH, type LeadListRow } from '@lps/db';
import { applyReviewFilter, countByOption, isFiltering, parseReviewFilter, serializeReviewFilter, type Lead } from '@lps/domain';
import { ChevronLeft, ChevronRight, ExternalLink, Loader2, Phone, Plus, Star, Users } from 'lucide-react';
import { redirect } from 'next/navigation';
import { AddLeadButton } from '@/components/batches/add-lead-button';
import { BatchMenu } from '@/components/batches/batch-menu';
import { ActiveFilters, ReviewFilters } from '@/components/batches/review-filters';
import { LeadsTable } from '@/components/leads/leads-table';
import { Topbar } from '@/components/layout/topbar';
import { Card, EmptyState, LinkButton } from '@/components/ui';
import { AutoRefresh } from '@/components/ui/auto-refresh';
import { batchLabel, loadBatchContext } from '@/lib/batch-context';
import { leadMeta } from '@/lib/lead-labels';

const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
const fullUrl = (url: string) => (/^https?:/i.test(url) ? url : `https://${url}`);

/** Negócios que já chegaram da busca e ainda não foram analisados. */
function Arriving({ leads, searching, quantity, phase }: { leads: Lead[]; searching: boolean; quantity: number | null; phase: string }) {
  const title = searching ? `${phase} · ${leads.length}${quantity === null ? '' : ` de ${quantity}`} encontrados` : `Analisando · ${leads.length} na fila`;
  return (
    <Card className="mb-6">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-medium">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
        {title}
      </div>
      {leads.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">Os negócios aparecem aqui conforme o Apify encontra.</p>
      ) : (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto">
          {leads.map((lead) => {
            const link = lead.website_url ?? lead.instagram_url;
            return (
              <li key={lead.id} className="flex flex-col gap-1 px-4 py-2.5 text-sm lg:flex-row lg:items-center lg:gap-4">
                <span className="min-w-0 font-medium lg:w-64 lg:truncate">{lead.name}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{lead.address ?? leadMeta(lead)}</span>
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {lead.rating != null && <span className="inline-flex items-center gap-1"><Star className="size-3" />{lead.rating} ({lead.reviews_count})</span>}
                  {lead.phone_raw && <span className="inline-flex items-center gap-1"><Phone className="size-3" />{lead.phone_raw}</span>}
                  {link
                    ? <a href={fullUrl(link)} target="_blank" rel="noreferrer" className="inline-flex max-w-56 items-center gap-1 truncate hover:text-foreground">{shortUrl(link)}<ExternalLink className="size-3 shrink-0" /></a>
                    : <span>Sem site</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/**
 * Batch em tabela: os leads que ele encontrou, com a etapa de cada um na Comercial, e a seleção para descartar.
 * O filtro de triagem vale só para os leads em Novo lead na Comercial: com ele ligado, a tabela mostra os que passam, na ordem do filtro.
 */
export default async function BatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const query = await searchParams;
  // Link antigo do quadro do batch (`?lead=`): o lead abre na ficha.
  if (query.lead) redirect(`/painel/leads/${encodeURIComponent(query.lead)}`);
  const filter = parseReviewFilter(query);
  const page = Math.max(1, Math.floor(Number(query.pagina)) || 1);
  const { db, batch } = await loadBatchContext(id);
  const loose = id === NO_BATCH;
  const running = !loose && (batch.status === 'buscando' || batch.status === 'analisando');

  const [all, batches, strategies] = await Promise.all([listLeads(db, id), listBatches(db), listStrategies(db, { onlyActive: true })]);
  const now = new Date();
  const commercial = await commercialStagesOf(db, all.map((l) => l.id));
  const toReview = all.filter((l) => commercial.get(l.id) === 'novo_lead');
  const analyzing = all.filter((l) => l.stage === 'analisando');
  const reviewed = applyReviewFilter(toReview, filter, now);
  const filtering = isFiltering(filter);

  let rows: LeadListRow[];
  let total: number;
  if (filtering) {
    // O filtro e a ordem são do domínio (em memória); só a página vem do banco, já no formato da tabela.
    const pageIds = reviewed.slice((page - 1) * LEADS_PAGE, page * LEADS_PAGE).map((l) => l.id);
    const order = new Map(pageIds.map((leadId, i) => [leadId, i]));
    rows = (await listAllLeads(db, { ids: pageIds, page: 1 })).leads.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    total = reviewed.length;
  } else {
    ({ leads: rows, total } = await listAllLeads(db, loose ? { noBatch: true, page } : { batchIds: [id], page }));
  }
  const pages = Math.max(1, Math.ceil(total / LEADS_PAGE));
  const filterQs = serializeReviewFilter(filter);
  const pageHref = (n: number) => {
    const qs = new URLSearchParams(filterQs);
    if (n > 1) qs.set('pagina', String(n));
    return `/painel/batches/${id}${qs.size ? `?${qs}` : ''}`;
  };

  const phase = batch.profiles_run_id ? 'Lendo os perfis do Instagram' : batch.source === 'instagram_profile' ? `Listando os perfis de @${batch.source_profile}` : batch.google_run_id ? 'Buscando perfis do Instagram no Google' : 'Buscando no Google Maps';
  const manual = batch.source === 'manual';
  const otherSources = running || manual || batch.source === 'instagram_profile' ? [] : (['instagram', 'maps'] as const).filter((s) => s !== batch.source);

  return (
    <>
      <Topbar
        crumbs={[{ label: 'Leads', href: '/painel/leads' }, { label: 'Batches', href: '/painel/batches' }, { label: batchLabel(batch) }]}
        menu={loose ? undefined : <BatchMenu batchId={id} label={batchLabel(batch)} sources={[...otherSources]} />}
        actions={
          <>
            {toReview.length > 0 && <ReviewFilters batchId={id} filter={filter} counts={countByOption(toReview, now)} shown={reviewed.length} total={toReview.length} />}
            {loose && <LinkButton href="/painel/leads?novo=1"><Plus /><span className="max-sm:sr-only">Novo lead</span></LinkButton>}
            {manual && !loose && <AddLeadButton batchId={id} businessType={batch.business_type} />}
          </>
        }
      />
      <main className="p-4 lg:p-6">
        {(running || (loose && analyzing.length > 0)) && <AutoRefresh />}
        {running && <Arriving leads={analyzing} searching={batch.status === 'buscando'} quantity={batch.source === 'instagram_profile' ? null : batch.quantity} phase={phase} />}
        <ActiveFilters batchId={id} filter={filter} shown={reviewed.length} total={toReview.length} />
        {rows.length > 0 ? (
          <LeadsTable leads={rows} batchesById={Object.fromEntries(batches.map((b) => [b.id, b]))} selectable strategies={strategies.map((s) => ({ id: s.id, name: s.name }))} />
        ) : !running && (
          <EmptyState
            icon={<Users />}
            title="Nenhum lead por aqui"
            description={filtering ? 'Nenhum lead em Novo lead com esses filtros.' : page > 1 ? 'Esta página está vazia.' : 'Este batch ainda não tem leads.'}
            actions={filtering ? <LinkButton href={`/painel/batches/${id}`}>Limpar filtros</LinkButton> : page > 1 ? <LinkButton href={pageHref(1)}>Primeira página</LinkButton> : undefined}
          />
        )}
        {(pages > 1 || page > 1) && (
          <div className="mt-4 flex items-center justify-end gap-2 text-sm">
            <span className="text-muted-foreground">Página {page} de {pages}</span>
            {page > 1 && <LinkButton variant="outline" href={pageHref(Math.min(page - 1, pages))}><ChevronLeft />Anterior</LinkButton>}
            {page < pages && <LinkButton variant="outline" href={pageHref(page + 1)}>Próxima<ChevronRight /></LinkButton>}
          </div>
        )}
      </main>
    </>
  );
}
