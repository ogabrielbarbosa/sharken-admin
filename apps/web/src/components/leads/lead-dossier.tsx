import {
  batchIdsOfLead, clientsByLead, getActiveRun, listStrategies, pastRuns, countPanelEmailsSince, createAdminClient, getContactByLead, getEmail, getEntry, getLead, INSTAGRAM_MEDIA_JOB, lastLeadJob, listBatches, listEvents, listLeadCalls,
  listLeadEmails, listLeadWhatsApp, listSentMaterial, messagePreview, REFRESH_LEAD_JOB, workspaceEmailAddress,
} from '@lps/db';
import { availableActions, CALL_OUTCOMES, commercialStageLabel, describeEvent, formatDuration, formatPhone, instagramHandle } from '@lps/domain';
import { workspaceHasApify } from '@lps/integrations';
import { AlarmClock, AtSign, Briefcase, Building2, Check, FileText, FolderSearch, Globe, LayoutDashboard, Loader2, Mail, MapPin, Maximize2, MessageCircle, MessagesSquare, PanelTop, Phone, Smartphone, Star, Store, Trash2, Video, X } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Avatar } from '@/components/crm/avatar';
import { CallDrawer, NextActionDrawer } from '@/components/leads/call-drawer';
import { AdvanceStageButton, EntryStageSelect, MaterialUrlField, SendMaterialButton } from '@/components/leads/commercial';
import { EmailComposer } from '@/components/leads/email-composer';
import { EnrichmentInfo } from '@/components/leads/enrichment-info';
import { LeadTimeline, type TimelineItem } from '@/components/leads/lead-timeline';
import { BlockLeadButton, InlineEdit, LeadBatchField, LinkSquare } from '@/components/leads/editable';
import { InstagramCard } from '@/components/leads/instagram-card';
import { NoteField } from '@/components/leads/note-field';
import { StrategyPanel } from '@/components/leads/strategy-panel';
import { DossierTabs } from '@/components/leads/dossier-tabs';
import { InstagramIcon, instagramUrl, mapsUrl, siteUrl, withProtocol } from '@/components/leads/lead-links';
import { Badge, Button, Card, LinkButton } from '@/components/ui';
import { AutoRefresh } from '@/components/ui/auto-refresh';
import { authedDb, getSession, workspaceProfile } from '@/lib/auth';
import { batchLabel } from '@/lib/batch-context';
import { discardLeadAction } from '@/lib/common-lead-actions';
import { STAGE_TONE, STATUS_LABEL } from '@/lib/crm';
import { startOfTodayBrazil } from '@/lib/dates';
import { flowLabel, formatDateTime, instagramLabel, siteLabel } from '@/lib/lead-labels';
import { listMembers } from '@/lib/members';
import { clearNextActionAction } from '@/app/painel/leads/[id]/actions';

const STAGES_WITH_REASON = ['revisar', 'completar', 'pagina', 'video', 'crm'];
/** Lead sem entrada na Comercial: a triagem (antes dela). Revisar sem entrada aparece como Novo lead (a Pipeline cria a entrada). */
const TRIAGE_LABEL: Partial<Record<string, string>> = { analisando: 'Analisando', descartado: 'Descartado', nao_contatar: 'Não contatar' };
const phoneText = (e164: string) => (e164.startsWith('55') ? formatPhone(e164) : `+${e164}`);

/** `here` com mais parâmetros (a ficha não tem `?`; o drawer da Pipeline já tem). */
export const withQuery = (here: string, params: Record<string, string>) => `${here}${here.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;

function Datum({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-1.5 text-sm">
      <dt className="flex min-h-6 w-24 shrink-0 items-center gap-2 text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">{icon}{label}</dt>
      <dd className="flex min-h-6 min-w-0 flex-1 items-center [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: string | null }) {
  return (
    <Card className="min-w-0 p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-lg font-semibold tracking-tight tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
    </Card>
  );
}

/** Descartar e Não contatar: na barra do topo da ficha, no cabeçalho do drawer. */
export function LeadDangerActions({ lead }: { lead: Parameters<typeof availableActions>[0] & { id: string } }) {
  const actions = availableActions(lead);
  return (
    <>
      {actions.includes('descartar') && (
        <form action={discardLeadAction}>
          <input type="hidden" name="leadId" value={lead.id} />
          <Button type="submit" variant="danger"><Trash2 />Descartar</Button>
        </form>
      )}
      {actions.includes('nao_contatar') && <BlockLeadButton leadId={lead.id} />}
    </>
  );
}

export type DossierProps = {
  id: string;
  /** Endereço onde a ficha está aberta: `/painel/leads/<id>` ou a Pipeline com `?lead=<id>`. Ligação, email e retorno abrem por cima dele. */
  here: string;
  /** `page`: a ficha em tela cheia, em duas colunas. `drawer`: a mesma ficha numa coluna, aberta pelo card da Pipeline. */
  variant: 'page' | 'drawer';
  acao?: string;
  responder?: string;
  aviso?: string;
  /** Só no drawer: a lista de conversas do lead (vários números ou nenhum). Com um número, o botão vai direto ao CRM. */
  conversationsHref?: string;
};

/** Ficha do lead: identificação e atalhos no topo, análise e imagens, dados e histórico. */
export async function LeadDossier({ id, here, variant, acao, responder, aviso, conversationsHref }: DossierProps) {
  const db = await authedDb();
  const lead = await getLead(db, id);
  if (!lead) notFound();
  const { workspace } = await getSession();
  const [batches, batchIds, events, clients, contact, job, refreshJob, apify, members, emails, calls, whatsapp, mailbox, entry, sentMaterial] = await Promise.all([
    listBatches(db),
    batchIdsOfLead(db, id),
    listEvents(db, id),
    clientsByLead(db, [id]),
    getContactByLead(db, id),
    lastLeadJob(db, INSTAGRAM_MEDIA_JOB, id),
    lastLeadJob(db, REFRESH_LEAD_JOB, id),
    workspaceHasApify(workspace.id),
    listMembers(workspace.id),
    listLeadEmails(db, id),
    listLeadCalls(db, id),
    listLeadWhatsApp(db, id),
    workspaceEmailAddress(createAdminClient(), workspace.id),
    getEntry(db, id),
    listSentMaterial(db, id),
  ]);
  const [activeRun, strategies, past] = await Promise.all([getActiveRun(db, id), listStrategies(db, { onlyActive: true }), pastRuns(db, id)]);
  const drawer = variant === 'drawer';
  const option = (b: (typeof batches)[number]) => ({ value: b.id, label: batchLabel(b) });
  const reading = lead.stage === 'analisando' || refreshJob?.status === 'pendente' || refreshJob?.status === 'executando';
  const memberName = (userId: string | null | undefined) => (userId ? members.find((m) => m.id === userId)?.name ?? null : null);
  // `por` nos eventos do lead; `by` nos da Comercial (pipeline_etapa).
  const author = (data: unknown) => memberName((data as { por?: string; by?: string } | null)?.por ?? (data as { by?: string } | null)?.by);
  const timeline: TimelineItem[] = [
    ...events.map((e): TimelineItem => ({ kind: 'event', id: e.id, at: e.created_at, text: describeEvent(e), by: author(e.data) })),
    ...calls.map((c): TimelineItem => ({ kind: 'call', id: c.id, at: c.at, direction: c.direction, outcome: CALL_OUTCOMES[c.outcome], duration: formatDuration(c.duration_seconds), note: c.note, by: memberName(c.by_id) })),
    ...emails.map((e): TimelineItem => ({
      kind: 'email', id: e.id, at: e.at, direction: e.direction, status: e.status, subject: e.subject, summary: e.summary, from: e.from_address, to: e.to_addresses,
      html: e.body_html, error: e.error, via: e.sent_from === 'zoho' ? 'pelo Zoho' : null, by: memberName(e.sent_by), stopHint: e.stop_hint,
      tracked: e.tracked, clicks: e.click_count, firstClickAt: e.first_clicked_at, canReply: !!mailbox && e.direction === 'entrada' && !!e.external_id,
    })),
    ...whatsapp.map((m): TimelineItem => ({ kind: 'whatsapp', id: m.id, at: m.at, direction: m.direction, text: messagePreview(m as Parameters<typeof messagePreview>[0]) || '(mensagem)', by: memberName(m.sent_by), href: `/painel/crm?contato=${m.contact_id}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const replyTo = acao === 'email' && responder ? await getEmail(db, responder) : null;
  const sentToday = acao === 'email' ? await countPanelEmailsSince(db, startOfTodayBrazil()) : 0;
  const nextAt = lead.next_action_at ? new Date(lead.next_action_at) : null;
  const overdue = !!nextAt && nextAt.getTime() < Date.now();
  const clientId = clients.get(id);
  const flow = flowLabel(lead);
  const site = siteLabel(lead);
  const siteHref = siteUrl(lead);
  const handle = instagramHandle(lead.instagram_url);
  const ig = instagramLabel(lead, lead.score_reasons?.find((r) => r.label.startsWith('Instagram'))?.met);
  const crmHref = contact ? `/painel/crm?contato=${contact.id}` : null;
  const media = lead.instagram_media ?? [];
  const profilePic = media.find((m) => m.kind === 'perfil')?.url ?? null;
  const phone = lead.phone_raw ?? (lead.phone_e164 ? phoneText(lead.phone_e164) : null);
  const mapsHref = lead.maps_url ?? (lead.place_id ? mapsUrl(lead) : null);
  const made = [
    { label: 'Página', href: lead.page_url, icon: <PanelTop /> },
    { label: 'Vídeo', href: lead.loom_url, icon: <Video /> },
  ].filter((m): m is typeof m & { href: string } => !!m.href);
  const entryInfo = entry ? { leadId: id, leadName: lead.name, leadStage: lead.stage, stage: entry.stage, lost_reason: entry.lost_reason } : null;

  const linkSquares = (
    <span className="flex gap-1.5">
      {made.map((m) => <a key={m.label} href={withProtocol(m.href)} target="_blank" rel="noreferrer" aria-label={m.label} data-tip={m.label} className="flex size-9 items-center justify-center rounded-md border border-border bg-blue-500/15 text-blue-400 hover:bg-blue-500/25 [&_svg]:size-4">{m.icon}</a>)}
      <LinkSquare leadId={id} field="instagram_url" label="Instagram" href={instagramUrl(lead)} text={handle ? `@${handle}` : lead.instagram_url} icon={<InstagramIcon />} placeholder="@perfil ou link" hint="Só fica guardado. Para ler o perfil, use Analisar Instagram." />
      <LinkSquare leadId={id} field="maps_url" label="Google Meu Negócio" href={mapsHref} text={lead.maps_url ?? null} icon={<MapPin />} placeholder="https://maps.app.goo.gl/…" hint="Ao salvar, o sistema puxa os dados do Google." />
      <LinkSquare leadId={id} field="website_url" label="Site" href={siteHref} text={lead.website_url} icon={<Globe />} placeholder="clinica.com.br" hint="Ao salvar, o sistema lê o site de novo." />
    </span>
  );
  const actionsAllowed = availableActions(lead);

  /** Drawer: identificação, faixa da etapa (mudar, avançar, descartar) e faixa de ações (conversa, ligação, email e links). */
  const drawerHeader = (
    <header className="space-y-4">
      <div className="flex items-center gap-3 pr-20">
        <Avatar name={lead.name} src={profilePic} seed={lead.id} size={48} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight"><InlineEdit leadId={id} field="name" value={lead.name} label="Nome" /></h1>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {!entry && <Badge tone="brand">{TRIAGE_LABEL[lead.stage] ?? 'Novo lead'}</Badge>}
            {lead.flow && <Badge tone={flow.tone}>{flow.label}</Badge>}
            {lead.business_type && <Badge><Briefcase />{lead.business_type}</Badge>}
            {lead.city && <Badge><MapPin />{lead.city}</Badge>}
          </div>
        </div>
      </div>
      <Link href={`/painel/leads/${id}`} aria-label="Abrir em tela cheia" data-tip="Abrir em tela cheia" className="absolute -top-2 right-7 grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-white/5 hover:text-foreground"><Maximize2 className="size-4" /></Link>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-white/[0.02] p-2">
        {entryInfo ? (
          <>
            <EntryStageSelect entry={entryInfo} />
            <AdvanceStageButton entry={entryInfo} className="h-8" />
            {entry?.stage === 'perdido' && entry.lost_reason && <span className="truncate text-xs text-muted-foreground">Motivo: {entry.lost_reason}</span>}
          </>
        ) : <span className="px-1 text-sm text-muted-foreground">Fora da Pipeline Comercial</span>}
        <span className="ml-auto flex items-center gap-0.5">
          {actionsAllowed.includes('descartar') && (
            <form action={discardLeadAction}>
              <input type="hidden" name="leadId" value={id} />
              <button type="submit" aria-label="Descartar" data-tip="Descartar" className="press grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-destructive-subtle hover:text-destructive"><Trash2 className="size-4" /></button>
            </form>
          )}
          {actionsAllowed.includes('nao_contatar') && <BlockLeadButton leadId={id} />}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="grid flex-1 grid-cols-3 gap-2">
          {conversationsHref
            ? <LinkButton href={conversationsHref} scroll={false} variant="outline" className="h-9"><MessagesSquare />Conversas</LinkButton>
            : crmHref
              ? <LinkButton href={crmHref} variant="outline" className="h-9"><MessageCircle />Conversa</LinkButton>
              : <span />}
          <LinkButton href={withQuery(here, { acao: 'ligacao' })} scroll={false} variant="outline" className="h-9"><Phone />Ligação</LinkButton>
          <LinkButton href={withQuery(here, { acao: 'email' })} scroll={false} variant="outline" className="h-9"><Mail />Email</LinkButton>
        </div>
        {linkSquares}
      </div>
    </header>
  );

  const header = (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 flex-1 basis-80 items-center gap-4">
        <Avatar name={lead.name} src={profilePic} seed={lead.id} size={64} />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl"><InlineEdit leadId={id} field="name" value={lead.name} label="Nome" /></h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {entry
              ? <span className="inline-flex" data-tip={entry.stage === 'perdido' && entry.lost_reason ? `Motivo: ${entry.lost_reason}` : undefined}><Badge tone={STAGE_TONE[entry.stage]}>{commercialStageLabel(entry.stage)}</Badge></span>
              : <Badge tone="brand">{TRIAGE_LABEL[lead.stage] ?? 'Novo lead'}</Badge>}
            {lead.flow && <Badge tone={flow.tone}>{flow.label}</Badge>}
            {/* Com a Comercial, o status do número não é o funil: fica só a etapa. */}
            {contact && !entry && <Badge tone={STATUS_LABEL[contact.status].tone}>CRM: {STATUS_LABEL[contact.status].label}</Badge>}
            {lead.business_type && <Badge><Briefcase />{lead.business_type}</Badge>}
            {lead.city && <Badge><MapPin />{lead.city}</Badge>}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {entryInfo && <EntryStageSelect entry={entryInfo} />}
        {linkSquares}
        <LinkButton href={withQuery(here, { acao: 'ligacao' })} variant="outline" className="h-9"><Phone />Ligação</LinkButton>
        <LinkButton href={withQuery(here, { acao: 'email' })} variant="outline" className="h-9"><Mail />Email</LinkButton>
        <LinkButton href={`/painel/pipeline?lead=${id}`} variant="outline" className="h-9"><LayoutDashboard />Abrir na Pipeline</LinkButton>
        {crmHref && <LinkButton href={crmHref} className="h-9"><MessageCircle />Abrir no CRM</LinkButton>}
      </div>
    </header>
  );

  const notices = (
    <>
      {aviso === 'existente' && <p role="status" className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">Esse negócio já existia: esta é a ficha dele, com os dados que faltavam.</p>}
      {reading && <p role="status" className="flex items-center gap-2 rounded-md bg-brand-muted px-3 py-2 text-sm text-brand-light"><Loader2 className="size-4 animate-spin" />Puxando e analisando os dados…</p>}
      {!reading && refreshJob?.status === 'erro' && <p className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">A última leitura falhou: {refreshJob.error}</p>}
      {lead.exit_reason && <p className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">Saiu da pipeline: {lead.exit_reason}</p>}
    </>
  );

  const statsWrap = drawer
    ? 'grid grid-cols-4 overflow-hidden rounded-lg border border-border bg-white/[0.02] *:rounded-none *:border-0 *:bg-transparent *:px-4 *:py-3 *:shadow-none *:not-last:border-r *:not-last:border-border'
    : 'grid grid-cols-2 gap-3 lg:grid-cols-4';
  const stats = (
    <div className={statsWrap}>
      <Stat label="Pontuação" value={<>{lead.score ?? '—'}<span className="text-sm font-normal text-muted-foreground"> / 100</span></>} sub={lead.score_reasons ? `${lead.score_reasons.filter((r) => r.met).length} de ${lead.score_reasons.length} critérios` : 'Ainda não analisado'} />
      <Stat label="Google" value={lead.rating !== null ? <span className="inline-flex items-center gap-1.5">{String(lead.rating).replace('.', ',')}<Star className="size-4 fill-warning text-warning" /></span> : '—'} sub={lead.rating !== null ? `${lead.reviews_count} avaliações` : 'Sem nota no Google'} />
      <Stat label="Instagram" value={ig.label.split(' · ')[0]} sub={ig.label.split(' · ')[1] ? `Último post: ${ig.label.split(' · ')[1]}` : null} />
      <Stat label="Site" value={lead.site_status === 'somente_social' ? 'Só rede social' : site.label} sub={lead.website_url?.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')} />
    </div>
  );

  const activities = (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Atividades</h2>
        {!mailbox && <Link href="/painel/configuracoes?aba=email" className="text-xs text-muted-foreground hover:text-foreground">Conectar email para ver os emails aqui</Link>}
      </div>
      <LeadTimeline items={timeline} leadId={id} here={here} />
    </Card>
  );

  const analysis = (
    <Card className="space-y-4 p-5">
      <h2 className="font-medium">Análise</h2>
      <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{lead.summary ?? 'Sem resumo da análise.'}</p>
      {lead.score_reasons && lead.score_reasons.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {lead.score_reasons.map((r) => (
            <li key={r.label} className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
              {r.met ? <Check className="size-4 shrink-0 text-success-foreground" /> : <X className="size-4 shrink-0 text-destructive" />}
              <span className="min-w-0 flex-1">{r.label}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{r.met ? `+${r.points}` : `0 de ${r.points}`}</span>
            </li>
          ))}
        </ul>
      )}
      {lead.site_signals && lead.site_signals.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Sinais do site</p>
          <div className="flex flex-wrap gap-1.5">{lead.site_signals.map((s) => <Badge key={s.key} tone={s.ok ? 'neutral' : 'warning'}>{s.label}</Badge>)}</div>
        </div>
      )}
      {lead.error && <p className="text-xs text-warning">{lead.error}</p>}
      {lead.flow === 'melhorar_site' && STAGES_WITH_REASON.includes(lead.stage) && (
        <NoteField leadId={id} field="reason" initial={lead.reason} label="Motivo · vai na mensagem" placeholder="ex.: não funciona bem no celular" />
      )}
    </Card>
  );

  const instagram = (
    <InstagramCard
      leadId={id}
      handle={handle}
      detail={ig.label}
      apify={apify}
      job={job}
      instagram={media.map((m) => ({ url: m.url, href: m.post_url ?? m.url, caption: m.caption }))}
      maps={lead.photos.map((url) => ({ url, href: url, caption: null }))}
    />
  );

  const nextAction = (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-medium"><AlarmClock className="size-4 text-muted-foreground" />Retorno</h2>
        <Link href={withQuery(here, { acao: 'retorno' })} scroll={false} className="text-xs text-muted-foreground hover:text-foreground">{nextAt ? 'Alterar' : 'Marcar'}</Link>
      </div>
      {nextAt ? (
        <div className="mt-2 flex items-start justify-between gap-3">
          <div className="min-w-0 text-sm">
            <p className={overdue ? 'font-medium text-warning' : 'font-medium'}>{formatDateTime(nextAt.toISOString())}{overdue && ' · atrasado'}</p>
            {lead.next_action_note && <p className="text-muted-foreground">{lead.next_action_note}</p>}
          </div>
          <form action={clearNextActionAction}>
            <input type="hidden" name="leadId" value={id} />
            <Button type="submit" variant="outline" className="h-8 px-2.5 text-xs"><Check />Feito</Button>
          </form>
        </div>
      ) : <p className="mt-2 text-sm text-muted-foreground">Nenhum retorno marcado.</p>}
    </Card>
  );

  const material = (
    <Card className="p-5">
      <h2 className="mb-1 font-medium">Material</h2>
      <div className="divide-y divide-border">
        <MaterialUrlField leadId={id} kind="pagina" url={lead.page_url} />
        <MaterialUrlField leadId={id} kind="video" url={lead.loom_url} />
      </div>
      {(lead.page_url || lead.loom_url) && lead.stage !== 'nao_contatar' && (
        <div className="mt-3 space-y-2">
          <SendMaterialButton leadId={id} />
          <p className="text-xs text-muted-foreground">Por email, use Email › Usar mensagem do material.</p>
        </div>
      )}
      {sentMaterial.length > 0 && (
        <ul className="mt-4 space-y-2 border-t border-border pt-3">
          {sentMaterial.map((m) => (
            <li key={m.id} className="flex items-start justify-between gap-3 text-sm">
              <span className="min-w-0">
                <span className="block">{m.kind === 'pagina' ? 'Página' : 'Vídeo'}{m.via && <span className="text-muted-foreground"> · {m.via === 'email' ? 'email' : 'WhatsApp'}</span>}</span>
                <span className="block text-xs text-muted-foreground">Enviado em {formatDateTime(m.sent_at)}</span>
              </span>
              <span className="shrink-0 text-right text-xs">
                {m.first_clicked_at
                  ? <><span className="block text-success-foreground">{m.clicks} {m.clicks === 1 ? 'abertura' : 'aberturas'}</span><span className="block text-muted-foreground">1ª em {formatDateTime(m.first_clicked_at)}</span></>
                  : <span className="text-muted-foreground">Não aberto</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );

  const data = (
    <Card className="p-5">
      <h2 className="mb-1 font-medium">Dados do negócio</h2>
      <dl className="divide-y divide-border">
        <Datum icon={<Smartphone />} label="Celular"><InlineEdit leadId={id} field="phone" value={phone} label="Celular" /></Datum>
        <Datum icon={<Mail />} label="E-mail"><InlineEdit leadId={id} field="email" value={lead.email} label="E-mail" /></Datum>
        <Datum icon={<Briefcase />} label="Tipo"><InlineEdit leadId={id} field="business_type" value={lead.business_type} label="Tipo de negócio" /></Datum>
        <Datum icon={<Store />} label="Cidade"><InlineEdit leadId={id} field="city" value={lead.city} label="Cidade" /></Datum>
        <Datum icon={<MapPin />} label="Endereço"><InlineEdit leadId={id} field="address" value={lead.address} label="Endereço" multiline /></Datum>
        <Datum icon={<AtSign />} label="Instagram"><InlineEdit leadId={id} field="instagram_url" value={handle ? `@${handle}` : lead.instagram_url} label="Instagram" /></Datum>
        <Datum icon={<Globe />} label="Site"><InlineEdit leadId={id} field="website_url" value={lead.website_url} label="Site" display={lead.website_url?.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')} /></Datum>
        <Datum icon={<FileText />} label="Descrição"><InlineEdit leadId={id} field="description" value={lead.description} label="Descrição" multiline display={lead.description ? <span className="line-clamp-4">{lead.description}</span> : undefined} /></Datum>
        <Datum icon={<FolderSearch />} label="Batch"><LeadBatchField leadId={id} current={lead.batch_id} options={batches.map(option)} others={batches.filter((b) => b.id !== lead.batch_id && batchIds.includes(b.id)).map(option)} /></Datum>
        {clientId && <Datum icon={<Building2 />} label="Cliente"><Link href={`/painel/clientes/${clientId}`} className="text-brand-soft hover:underline">Ver cliente</Link></Datum>}
      </dl>
    </Card>
  );

  const strategy = (
    <StrategyPanel
      leadId={id}
      leadName={lead.name}
      strategies={strategies.map((s) => ({ id: s.id, name: s.name }))}
      active={activeRun}
      past={past.map((p) => ({ id: p.id, strategy_name: p.strategy_name, started_at: p.started_at, ended_at: p.ended_at }))}
      members={Object.fromEntries(members.map((m) => [m.id, m.name]))}
    />
  );

  const comment = <Card className="p-5"><NoteField leadId={id} field="comment" initial={lead.comment} label="Comentário interno" placeholder="Não vai para o lead" /></Card>;

  const enrichment = (
    <Card className="p-5">
      <h2 className="mb-3 font-medium">Contatos e dono</h2>
      {lead.enrichment ? <EnrichmentInfo lead={lead} title={false} /> : <p className="text-sm text-muted-foreground">Ainda não pesquisado.</p>}
    </Card>
  );

  return (
    <>
      {reading && <AutoRefresh ms={4000} />}
      {drawer ? (
        <div className="relative space-y-4">
          {drawerHeader}
          {notices}
          <DossierTabs
            tabs={[
              { key: 'estrategia', label: 'Estratégia', content: <>{strategy}{nextAction}{material}</> },
              { key: 'atividades', label: 'Atividades', badge: timeline.length || null, content: activities },
              { key: 'analise', label: 'Análise', content: <>{stats}{analysis}</> },
              { key: 'instagram', label: 'Instagram', badge: media.length || null, content: instagram },
              { key: 'dados', label: 'Dados', content: <>{data}{enrichment}{comment}</> },
            ]}
          />
        </div>
      ) : (
        <main className="space-y-4 p-4 lg:p-6">
          {header}
          {notices}
          {stats}
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="min-w-0 space-y-4">{activities}{analysis}{instagram}</div>
            <aside className="min-w-0 space-y-4">{strategy}{nextAction}{material}{data}{comment}{enrichment}</aside>
          </div>
        </main>
      )}
      {acao === 'email' && (
        <EmailComposer
          lead={lead}
          closeHref={here}
          from={mailbox}
          signer={workspaceProfile(workspace).signer}
          sentToday={sentToday}
          alreadyEmailed={emails.some((e) => e.direction === 'saida' && e.status === 'enviado')}
          replyTo={replyTo && replyTo.lead_id === id ? { id: replyTo.id, subject: replyTo.subject, from: replyTo.from_address, summary: replyTo.summary } : null}
        />
      )}
      {acao === 'ligacao' && <CallDrawer leadId={id} closeHref={here} phone={lead.phone_e164} phoneLabel={phone} hasNextAction={!!nextAt} />}
      {acao === 'retorno' && <NextActionDrawer leadId={id} closeHref={here} />}
    </>
  );
}
