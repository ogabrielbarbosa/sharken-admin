import type { ChatState, ContactStatus, Lead, PipelineEntry } from '@lps/domain';
import { CalendarClock, Check, Eye, EyeOff, MessagesSquare, Plus, Route } from 'lucide-react';
import Link, { useLinkStatus } from 'next/link';
import { createContext, useContext, type ReactNode } from 'react';
import { QuickLinks } from '@/components/leads/quick-links';
import type { Member } from '@/lib/members';
import { daysInStage, type CardStrategy, type MaterialOpened } from '@/lib/commercial-board';
import { formatDateTime, leadMeta } from '@/lib/lead-labels';
import { ResponsiblePicker } from './responsible-picker';

export type CardContact = { id: string; status: ContactStatus; chat_state?: ChatState };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export type CardDrag = { onStart: () => void; onEnd: () => void };

/** Membros e troca do responsável, vindos do quadro. */
export const ResponsibleContext = createContext<{ members: Member[]; pending: boolean; assign: (leadId: string, userId: string | null) => void }>({ members: [], pending: false, assign: () => {} });

/** `drag`: o cartão pode ser arrastado para outra coluna. */
function Shell({ lead, active, drag, children }: { lead: Lead; active?: boolean; drag?: CardDrag; children: ReactNode }) {
  return (
    <li
      data-testid={`card-${lead.id}`}
      draggable={!!drag}
      onDragStart={drag && ((e) => { e.dataTransfer.setData('text/plain', lead.id); e.dataTransfer.effectAllowed = 'move'; drag.onStart(); })}
      onDragEnd={drag?.onEnd}
      className={`relative rounded-md border bg-card p-3 pb-3.5 text-sm ${drag ? 'cursor-grab active:cursor-grabbing' : ''} ${active ? 'border-neutral-400' : 'border-border'}`}
    >
      {children}
      {lead.score != null && <ScoreBar score={lead.score} />}
    </li>
  );
}

/** Pontuação em barra, de ponta a ponta na base do cartão. */
function ScoreBar({ score }: { score: number }) {
  const value = Math.min(100, Math.max(0, score));
  const tone = value >= 70 ? 'bg-success' : value >= 50 ? 'bg-warning' : 'bg-destructive';
  return (
    <span role="meter" aria-label={`Pontuação ${score}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} className="pointer-events-none absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-[5px] bg-white/5">
      <span className={`block h-full ${tone}`} style={{ width: `${value}%` }} />
    </span>
  );
}

/** Enquanto o lead clicado carrega, um brilho passa pelo cartão (com atraso, para não piscar nos rápidos). */
function Pending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <span aria-hidden className="pointer-events-none absolute inset-0 rounded-md bg-[linear-gradient(90deg,transparent_30%,#ffffff12_50%,transparent_70%)] bg-[length:200%_100%] [animation:var(--animate-fade-in),var(--animate-shimmer)] [animation-delay:100ms,0ms]" />;
}

// ── Pipeline Comercial ──────────────────────────────────────────────────

const MATERIAL_LABEL = { pagina: 'Página', video: 'Vídeo' } as const;

/** O material em Qualificado: cada um com o link já colado (✓) ou faltando (+). Clicar abre o campo para colar. */
function MaterialToPaste({ lead, materialHref }: { lead: Lead; materialHref: (kind: 'pagina' | 'video') => string }) {
  const has = { pagina: !!lead.page_url, video: !!lead.loom_url };
  const missing = (['pagina', 'video'] as const).filter((k) => !has[k]);
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground">{missing.length ? `Falta ${missing.map((k) => MATERIAL_LABEL[k].toLowerCase()).join(' e ')}` : 'Material pronto'}</span>
      {(['pagina', 'video'] as const).map((k) => (
        <Link
          key={k}
          href={materialHref(k)}
          scroll={false}
          draggable={false}
          data-tip={has[k] ? `Trocar o link ${k === 'pagina' ? 'da página' : 'do vídeo'}` : `Colar o link ${k === 'pagina' ? 'da página' : 'do vídeo'}`}
          className={`pointer-events-auto inline-flex h-6 items-center gap-1 rounded-md border px-1.5 hover:bg-accent ${has[k] ? 'border-border text-muted-foreground' : 'border-dashed border-neutral-500 text-foreground'}`}
        >
          {has[k] ? <Check className="size-3" /> : <Plus className="size-3" />}{MATERIAL_LABEL[k]}
        </Link>
      ))}
    </span>
  );
}

/** Em Material enviado: se a pessoa abriu a página e o vídeo (primeiro clique), ou "Não abriu". */
function Opened({ opened }: { opened: MaterialOpened }) {
  if (!opened.length) return <span className="inline-flex items-center gap-1 text-muted-foreground"><EyeOff className="size-3" />Não abriu</span>;
  return (
    <span className="flex flex-col gap-0.5">
      {opened.map((o) => (
        <span key={o.kind} className="inline-flex items-center gap-1 text-success"><Eye className="size-3" />{o.kind === 'pagina' ? 'Página aberta' : 'Vídeo aberto'} · {formatDateTime(o.at)}</span>
      ))}
    </span>
  );
}

export type EntryCardProps = {
  entry: Pick<PipelineEntry, 'stage' | 'stage_changed_at' | 'responsible_id' | 'lost_reason'>;
  lead: Lead;
  /** Batch de onde o lead veio, ou "Manual". */
  origin: string;
  /** Para onde o clique leva: o drawer com a ficha do lead. */
  href: string;
  active?: boolean;
  contactsCount: number;
  now: Date;
  drag?: CardDrag;
  /** Em Qualificado: endereço do campo para colar a página ou o vídeo. */
  materialHref?: (kind: 'pagina' | 'video') => string;
  /** Em Material enviado: o que foi aberto. Ausente quando o material não saiu por link rastreado. */
  opened?: MaterialOpened;
  /** Estratégia que o lead segue e o próximo step. */
  strategy?: CardStrategy;
};

/** Cartão da Pipeline Comercial: nome, origem, responsável da entrada, dias na etapa, retorno e o que importa na etapa. */
export function EntryCard({ entry, lead, origin, href, active, contactsCount, now, drag, materialHref, opened, strategy }: EntryCardProps) {
  const { members, pending, assign } = useContext(ResponsibleContext);
  return (
    <Shell lead={lead} active={active} drag={drag}>
      <Link href={href} scroll={false} draggable={false} aria-label={lead.name} className="absolute inset-0 rounded-md hover:bg-accent/40">
        <Pending />
      </Link>
      <span className="pointer-events-none relative block">
        <span className="flex items-start gap-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{lead.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{[origin, leadMeta(lead)].filter(Boolean).join(' · ')}</span>
          </span>
          <ResponsiblePicker leadName={lead.name} value={entry.responsible_id} members={members} disabled={pending} onChange={(id) => assign(lead.id, id)} />
        </span>
        <span className="mt-2 flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate text-muted-foreground">{daysInStage(entry.stage_changed_at, now)}</span>
          <span className="flex items-center gap-2">
            <QuickLinks lead={lead} />
          </span>
        </span>
        {strategy && (
          <span className="mt-1.5 flex items-start gap-1 text-xs" data-tip={strategy.name}>
            <Route className="mt-0.5 size-3 shrink-0 text-brand-soft" />
            <span className="min-w-0">
              <span className="block truncate text-muted-foreground">{strategy.name}</span>
              {strategy.next
                ? <span className={`block truncate ${strategy.late ? 'text-warning' : ''}`}>Próximo: {strategy.next}{strategy.due ? ` · ${strategy.due}` : ''}</span>
                : <span className="block text-success">Cadência concluída</span>}
            </span>
          </span>
        )}
        {(lead.next_action_at || contactsCount > 1) && (
          <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {lead.next_action_at && (
              <span className={`inline-flex items-center gap-1 ${new Date(lead.next_action_at) <= now ? 'text-warning' : ''}`} data-tip={lead.next_action_note ?? undefined}>
                <CalendarClock className="size-3" />Retorno · {formatDateTime(lead.next_action_at)}
              </span>
            )}
            {contactsCount > 1 && <span className="inline-flex items-center gap-1"><MessagesSquare className="size-3" />{plural(contactsCount, 'conversa', 'conversas')}</span>}
          </span>
        )}
        {entry.stage === 'qualificado' && materialHref && <span className="mt-1.5 block text-xs"><MaterialToPaste lead={lead} materialHref={materialHref} /></span>}
        {entry.stage === 'material_enviado' && opened && <span className="mt-1.5 block text-xs"><Opened opened={opened} /></span>}
        {entry.stage === 'perdido' && entry.lost_reason && <span className="mt-1.5 block truncate text-xs text-muted-foreground">{entry.lost_reason}</span>}
      </span>
    </Shell>
  );
}
