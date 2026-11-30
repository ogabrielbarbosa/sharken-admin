'use client';

import type { LeadListRow } from '@lps/db';
import { BATCH_SOURCE_LABEL, batchName, batchSource, canDiscard, COMMERCIAL_STAGES, formatPhone, type Batch } from '@lps/domain';
import { Route, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { discardAction } from '@/app/painel/pipeline/actions';
import { startStrategyForLeadsAction } from '@/app/painel/leads/[id]/strategy-actions';
import { Notice, useStageAction } from '@/components/pipeline/stage-action';
import { QuickLinks } from '@/components/leads/quick-links';
import { Badge, Button, Card, Select, Table } from '@/components/ui';
import { formatDate } from '@/lib/lead-labels';

const COMMERCIAL_LABEL = Object.fromEntries(COMMERCIAL_STAGES.map((s) => [s.key, s.label]));

/** O que a coluna Comercial mostra: a etapa da entrada, ou Analisando/Descartado, que vêm antes dela. */
export function commercialLabel(lead: Pick<LeadListRow, 'stage' | 'entry'>): string {
  if (lead.stage === 'analisando') return 'Analisando';
  if (lead.stage === 'descartado') return 'Descartado';
  return lead.entry ? COMMERCIAL_LABEL[lead.entry.stage]! : '—';
}

/** Na Comercial e nem ganho nem perdido, ou em revisar ainda sem entrada (o servidor confere de novo e cria a entrada). */
const discardable = (lead: LeadListRow) => canDiscard(lead.stage, lead.entry?.stage);

const checkbox = 'size-4 cursor-pointer accent-[#1f88c0] disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Leads em tabela: nome, links, tipo de negócio, fonte, batches em que apareceram e a etapa na Comercial.
 * Com `selectable`, cada linha tem uma caixa de seleção e os escolhidos podem ser descartados de uma vez.
 */
export function LeadsTable({ leads, batchesById, selectable, strategies = [] }: { leads: LeadListRow[]; batchesById: Record<string, Batch>; selectable?: boolean; strategies?: { id: string; name: string }[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [strategy, setStrategy] = useState(strategies[0]?.id ?? '');
  const [done, setDone] = useState<string | null>(null);
  const { pending, notice, run } = useStageAction();
  const options = leads.filter(discardable);
  // Só conta quem ainda está na página e pode ser descartado (a lista muda depois de descartar).
  const chosen = options.filter((l) => selected.has(l.id)).map((l) => l.id);
  const all = options.length > 0 && chosen.length === options.length;
  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const discard = () => run(() => discardAction(chosen), (r) => { if (r.ok) setSelected(new Set()); });
  // Coloca os escolhidos na estratégia (o lote dela); quem já estava nela fica como está.
  const enroll = () => run(async () => {
    const r = await startStrategyForLeadsAction(chosen, strategy);
    return r.ok ? { ok: true } : r;
  }, (r) => { if (r.ok) { setSelected(new Set()); setDone('Leads colocados na estratégia. O D0 é hoje.'); } });

  const head = [
    'Lead', 'Links', 'Tipo de negócio', <span key="f" className="whitespace-nowrap">Encontrado em</span>, 'Batch', 'Comercial',
  ];
  if (selectable) {
    head.unshift(
      <input
        key="all"
        type="checkbox"
        aria-label="Selecionar todos"
        checked={all}
        disabled={!options.length || pending}
        onChange={() => setSelected(all ? new Set() : new Set(options.map((l) => l.id)))}
        className={checkbox}
      />,
    );
  }

  return (
    <>
      {selectable && chosen.length > 0 && (
        <div className="mb-3 flex animate-fade-in flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm">
          <span className="font-medium">{chosen.length} {chosen.length === 1 ? 'selecionado' : 'selecionados'}</span>
          <Button variant="ghost" disabled={pending} onClick={() => setSelected(new Set())}>Limpar</Button>
          {strategies.length > 0 && (
            <span className="ml-auto flex items-center gap-2">
              <Select aria-label="Estratégia" size="sm" className="w-48" value={strategy} onValueChange={setStrategy} options={strategies.map((x) => ({ value: x.id, label: x.name }))} disabled={pending} />
              <Button variant="outline" disabled={pending || !strategy} onClick={enroll}><Route />Colocar na estratégia</Button>
            </span>
          )}
          <Button variant="danger" disabled={pending} onClick={discard} className={strategies.length ? '' : 'ml-auto'}><Trash2 />Descartar</Button>
        </div>
      )}
      {notice && <div className="mb-3"><Notice notice={notice} /></div>}
      {done && !notice && chosen.length === 0 && <p role="status" className="mb-3 rounded-md bg-success/10 px-3 py-2 text-sm text-success">{done}</p>}
      <Card>
        <Table head={head}>
          {leads.map((lead) => {
            const origin = lead.batch_id ? batchesById[lead.batch_id] : undefined;
            const found = [...new Set([lead.batch_id, ...lead.found.map((f) => f.batch_id)])].flatMap((id) => (id && batchesById[id] ? [batchesById[id]] : []));
            const niches = [...new Set(found.map((b) => b.business_type))];
            return (
              <tr key={lead.id} className="align-top">
                {selectable && (
                  <td className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${lead.name}`}
                      checked={selected.has(lead.id) && discardable(lead)}
                      disabled={!discardable(lead) || pending}
                      onChange={() => toggle(lead.id)}
                      className={checkbox}
                    />
                  </td>
                )}
                <td className="min-w-52 px-4 py-3">
                  <Link href={`/painel/leads/${lead.id}`} className="font-medium transition-colors hover:text-brand-light">{lead.name}</Link>
                  <p className="text-xs text-muted-foreground">{[lead.city, lead.phone_raw ?? (lead.phone_e164 && formatPhone(lead.phone_e164))].filter(Boolean).join(' · ') || '—'}</p>
                  {lead.rating !== null && <p className="text-xs text-subtle-foreground">Nota {String(lead.rating).replace('.', ',')} · {lead.reviews_count} avaliações</p>}
                </td>
                <td className="px-4 py-3"><QuickLinks lead={lead} /></td>
                <td className="px-4 py-3 text-muted-foreground">
                  {niches.length ? <span tabIndex={0} data-tip={`Nicho buscado: ${niches.join(', ')}`} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60">{lead.business_type ?? '—'}</span> : (lead.business_type ?? '—')}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{origin ? BATCH_SOURCE_LABEL[batchSource(origin)] : 'Manual'}</td>
                <td className="min-w-44 px-4 py-3">
                  {found.length ? found.map((b) => <Link key={b.id} href={`/painel/batches/${b.id}`} className="block text-brand-soft hover:underline">{batchName(b)} <span className="text-xs text-muted-foreground">{formatDate(b.created_at)}</span></Link>) : <span className="text-muted-foreground">Sem batch</span>}
                </td>
                <td className="px-4 py-3"><Badge>{commercialLabel(lead)}</Badge></td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
