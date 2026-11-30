'use client';

import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronDown, History, Mail, MousePointerClick, Phone, Reply } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { emailOptOutAction } from '@/app/painel/leads/[id]/actions';
import { Badge, Button, cx } from '@/components/ui';
import { WhatsAppIcon } from '@/components/ui/whatsapp-icon';

export type TimelineItem =
  | { kind: 'whatsapp'; id: string; at: string; direction: 'entrada' | 'saida'; text: string; by: string | null; href: string }
  | {
      kind: 'email'; id: string; at: string; direction: 'entrada' | 'saida'; status: 'enviando' | 'enviado' | 'erro' | 'devolvido' | 'recebido';
      subject: string | null; summary: string | null; from: string | null; to: string[]; html: string | null; error: string | null; via: string | null;
      by: string | null; stopHint: boolean; tracked: boolean; clicks: number; firstClickAt: string | null; canReply: boolean;
    }
  | { kind: 'call'; id: string; at: string; direction: 'entrada' | 'saida'; outcome: string; duration: string | null; note: string | null; by: string | null }
  | { kind: 'event'; id: string; at: string; text: string; by: string | null };

type Filter = 'tudo' | TimelineItem['kind'];
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'tudo', label: 'Tudo' }, { key: 'whatsapp', label: 'WhatsApp' }, { key: 'email', label: 'Email' }, { key: 'call', label: 'Ligações' }, { key: 'event', label: 'Sistema' },
];

const TZ = 'America/Sao_Paulo';
const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: TZ });
const hour = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ });

/** "Hoje", "Ontem" ou "18 de nov." (com o ano quando não é o atual). */
function dayLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  const key = dayKey(d);
  if (key === dayKey(now)) return 'Hoje';
  if (key === dayKey(new Date(now.getTime() - 86_400_000))) return 'Ontem';
  const sameYear = key.slice(0, 4) === dayKey(now).slice(0, 4);
  return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: TZ });
}

const EMAIL_STATUS: Record<string, { label: string; tone: 'neutral' | 'success' | 'danger' | 'warning' | 'brand' }> = {
  enviando: { label: 'Enviando', tone: 'neutral' },
  enviado: { label: 'Enviado', tone: 'neutral' },
  erro: { label: 'Falhou', tone: 'danger' },
  devolvido: { label: 'Devolvido', tone: 'danger' },
  recebido: { label: 'Recebido', tone: 'brand' },
};

function Icon({ item }: { item: TimelineItem }) {
  const base = 'relative z-10 grid size-6 shrink-0 place-items-center rounded-full border bg-card [&_svg]:size-3';
  if (item.kind === 'whatsapp') return <span className={cx(base, 'border-emerald-500/30 text-emerald-400')}><WhatsAppIcon /></span>;
  if (item.kind === 'email') return <span className={cx(base, 'border-sky-500/30 text-sky-400')}><Mail /></span>;
  if (item.kind === 'call') return <span className={cx(base, 'border-violet-500/30 text-violet-400')}><Phone /></span>;
  return <span className={cx(base, 'border-border text-muted-foreground')}><History /></span>;
}

const Direction = ({ d }: { d: 'entrada' | 'saida' }) =>
  d === 'entrada'
    ? <span className="inline-flex items-center gap-0.5 text-xs text-brand-soft"><ArrowDownLeft className="size-3" />Recebido</span>
    : <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground"><ArrowUpRight className="size-3" />Enviado</span>;

/** Um item: ícone na linha do tempo, o conteúdo na altura dele e a hora à direita; autor e detalhes embaixo, só se houver. */
function Row({ item, children, meta }: { item: TimelineItem; children: ReactNode; meta?: ReactNode }) {
  return (
    <li className="group/row relative flex gap-3 pb-4">
      <span aria-hidden className="absolute top-6 bottom-0 left-3 w-px -translate-x-1/2 bg-border group-last/row:hidden" />
      <Icon item={item} />
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 text-sm leading-5 [overflow-wrap:anywhere]">{children}</div>
          <span className="shrink-0 pt-px text-xs leading-5 text-muted-foreground tabular-nums" data-tip={when(item.at)}>{hour(item.at)}</span>
        </div>
        {meta && <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">{meta}</div>}
      </div>
    </li>
  );
}

function EmailItem({ item, here }: { item: Extract<TimelineItem, { kind: 'email' }>; here: string }) {
  const [open, setOpen] = useState(false);
  const status = EMAIL_STATUS[item.status]!;
  return (
    <Row
      item={item}
      meta={
        <>
          <Direction d={item.direction} />
          {item.direction === 'saida' && item.status !== 'enviado' && <Badge tone={status.tone}>{status.label}</Badge>}
          {item.via && <span>{item.via}</span>}
          {item.by && <span>{item.by}</span>}
          {item.tracked && item.direction === 'saida' && (
            <span className={cx('inline-flex items-center gap-1', item.clicks ? 'text-success-foreground' : '')} data-tip={item.firstClickAt ? `Primeiro clique: ${when(item.firstClickAt)}` : 'Os cliques nos links são contados'}>
              <MousePointerClick className="size-3" />{item.clicks ? `${item.clicks} clique${item.clicks > 1 ? 's' : ''}` : 'sem cliques'}
            </span>
          )}
        </>
      }
    >
      <button type="button" onClick={() => setOpen(!open)} className="group/e flex w-full items-start gap-2 text-left">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{item.subject || '(sem assunto)'}</span>
          <span className="block text-xs text-muted-foreground">{item.direction === 'entrada' ? `De ${item.from}` : `Para ${item.to.join(', ')}`}</span>
          {!open && item.summary && <span className="mt-0.5 line-clamp-2 block text-muted-foreground">{item.summary}</span>}
        </span>
        <ChevronDown className={cx('mt-1 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {item.error && <p className="mt-1 text-xs text-destructive">{item.error}</p>}
      {item.stopHint && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-warning-subtle px-3 py-2 text-xs text-warning">
          <AlertTriangle className="size-3.5" /><span className="flex-1">Parece um pedido para parar.</span>
          <form action={emailOptOutAction}><input type="hidden" name="emailId" value={item.id} /><Button type="submit" variant="danger" className="h-7 px-2 text-xs">Marcar não contatar</Button></form>
        </div>
      )}
      {open && (
        <div className="mt-2 space-y-2">
          {/* HTML de fora: num iframe sem scripts, separado do painel. */}
          {item.html ? <iframe title={item.subject ?? 'Email'} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={`<base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;color:#e4e4e7;background:transparent;margin:0;word-break:break-word}a{color:#5fb3e0}img{max-width:100%}</style>${item.html}`} className="h-72 w-full rounded-md border border-border bg-white/[0.02]" /> : <p className="whitespace-pre-wrap text-muted-foreground">{item.summary}</p>}
          {item.canReply && <Link href={`${here}${here.includes('?') ? '&' : '?'}acao=email&responder=${item.id}`} scroll={false} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs hover:bg-accent"><Reply className="size-3.5" />Responder</Link>}
        </div>
      )}
    </Row>
  );
}

function groupByDay(items: TimelineItem[]): { label: string; items: TimelineItem[] }[] {
  const now = new Date();
  const out: { label: string; items: TimelineItem[] }[] = [];
  for (const it of items) {
    const label = dayLabel(it.at, now);
    const last = out[out.length - 1];
    if (last?.label === label) last.items.push(it);
    else out.push({ label, items: [it] });
  }
  return out;
}

/** Tudo o que aconteceu com o lead, de todos os canais, do mais novo ao mais antigo. */
/** `here`: a página onde a linha do tempo está (ficha ou drawer da Pipeline), base do Responder. */
export function LeadTimeline({ items, leadId, here = `/painel/leads/${leadId}` }: { items: TimelineItem[]; leadId: string; here?: string }) {
  const [filter, setFilter] = useState<Filter>('tudo');
  const [limit, setLimit] = useState(40);
  const shown = items.filter((i) => filter === 'tudo' || i.kind === filter);
  const count = (k: Filter) => (k === 'tudo' ? items.length : items.filter((i) => i.kind === k).length);
  return (
    <div className="space-y-4">
      <div className="inline-flex flex-wrap gap-0.5 rounded-lg border border-border bg-white/[0.02] p-0.5" role="tablist" aria-label="Canal">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => { setFilter(f.key); setLimit(40); }}
            className={cx('h-7 cursor-pointer rounded-md px-2.5 text-xs transition-colors', filter === f.key ? 'bg-white/10 font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {f.label} <span className="tabular-nums opacity-70">{count(f.key)}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p className="text-sm text-muted-foreground">Nada por aqui ainda.</p> : (
        <div className="space-y-1">
          {groupByDay(shown.slice(0, limit)).map((g) => (
            <section key={g.label}>
              <h3 className="sticky top-0 z-20 mb-2 bg-card py-1 text-xs font-medium text-muted-foreground">{g.label}</h3>
              <ol>
                {g.items.map((item) => {
            if (item.kind === 'email') return <EmailItem key={`e-${item.id}`} item={item} here={here} />;
            if (item.kind === 'whatsapp') {
              return (
                <Row key={`w-${item.id}`} item={item} meta={<><Direction d={item.direction} />{item.by && <span>{item.by}</span>}</>}>
                  <Link href={item.href} className="line-clamp-3 hover:underline">{item.text}</Link>
                </Row>
              );
            }
            if (item.kind === 'call') {
              return (
                <Row key={`c-${item.id}`} item={item} meta={<><span>{item.direction === 'entrada' ? 'O lead ligou' : 'Ligação feita'}</span>{item.by && <span>{item.by}</span>}</>}>
                  <span className="font-medium">{item.outcome}</span>{item.duration && <span className="text-muted-foreground"> · {item.duration}</span>}
                  {item.note && <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{item.note}</p>}
                </Row>
              );
            }
            return <Row key={`v-${item.id}`} item={item} meta={item.by ? <span>{item.by}</span> : undefined}><span className="text-foreground/80">{item.text}</span></Row>;
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
      {shown.length > limit && <Button variant="ghost" className="w-full" onClick={() => setLimit(limit + 40)}>Mostrar mais ({shown.length - limit})</Button>}
    </div>
  );
}
