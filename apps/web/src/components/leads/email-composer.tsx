'use client';

import { EMAIL_TEMPLATES, fillEmailTemplate, replySubject, type EmailTemplateKey, type Lead } from '@lps/domain';
import { Loader2, PanelTop, Send } from 'lucide-react';
import { useState, useTransition } from 'react';
import { prepareMaterialAction } from '@/app/painel/crm/actions';
import { sendEmailAction } from '@/app/painel/leads/[id]/actions';
import { Button, Drawer, ErrorNote, Field, Input, Select, Textarea } from '@/components/ui';
import { NextActionFields } from './next-action-fields';

/** Daqui para cima o painel avisa: o Zoho limita os envios conforme a reputação da caixa. */
const DAILY_WARNING = 40;

type LeadFields = Pick<Lead, 'id' | 'name' | 'city' | 'business_type' | 'page_url' | 'loom_url' | 'email'>;
export type ReplyTarget = { id: string; subject: string | null; from: string | null; summary: string | null };

export function EmailComposer({ lead, closeHref, from, signer, sentToday, replyTo, alreadyEmailed }: {
  lead: LeadFields; closeHref: string; from: string | null; signer: string | null; sentToday: number; replyTo: ReplyTarget | null; alreadyEmailed: boolean;
}) {
  const initialKey: EmailTemplateKey = replyTo ? 'em_branco' : alreadyEmailed ? 'follow_up' : 'primeiro_contato';
  const fill = (key: EmailTemplateKey) => ({
    subject: replyTo ? replySubject(replyTo.subject) : fillEmailTemplate(EMAIL_TEMPLATES[key].subject, lead, signer),
    body: fillEmailTemplate(EMAIL_TEMPLATES[key].body, lead, signer),
  });
  const [template, setTemplate] = useState<EmailTemplateKey>(initialKey);
  const [draft, setDraft] = useState(() => fill(initialKey));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  /** Links rastreados do material que estão na mensagem: o servidor só conta os que seguem no texto. */
  const [material, setMaterial] = useState<string[]>([]);
  const [preparing, startPreparing] = useTransition();
  const hasMaterial = !!(lead.page_url || lead.loom_url);
  const loadMaterial = () => startPreparing(async () => {
    setError(null);
    const out = await prepareMaterialAction(lead.id);
    if (!out.ok) { setError(out.error); return; }
    setDraft((d) => ({ ...d, body: out.text }));
    setMaterial(out.linkIds);
  });

  if (!from) {
    return (
      <Drawer title="Enviar email" closeHref={closeHref}>
        <p className="text-sm text-muted-foreground">Conecte a caixa do Zoho Mail em <a href="/painel/configuracoes?aba=email" className="text-brand-soft underline">Configurações › Email</a> para enviar e acompanhar emails daqui.</p>
      </Drawer>
    );
  }

  return (
    <Drawer title={replyTo ? 'Responder email' : 'Enviar email'} subtitle={`De ${from}`} closeHref={closeHref} wide>
      <form
        className="flex flex-1 flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setError(null);
          start(async () => { const out = await sendEmailAction(form); if (out?.error) setError(out.error); });
        }}
      >
        <input type="hidden" name="leadId" value={lead.id} />
        <input type="hidden" name="back" value={closeHref} />
        <input type="hidden" name="materialLinkIds" value={material.join(',')} />
        {replyTo && <input type="hidden" name="replyTo" value={replyTo.id} />}
        {replyTo && (
          <blockquote className="rounded-md border-l-2 border-border-strong bg-white/[0.02] px-3 py-2 text-xs text-muted-foreground">
            <span className="block font-medium text-foreground">{replyTo.from}</span>
            <span className="line-clamp-3">{replyTo.summary}</span>
          </blockquote>
        )}
        <Field label="Para"><Input name="to" type="email" defaultValue={replyTo?.from ?? lead.email ?? ''} required placeholder="contato@negocio.com.br" /></Field>
        {!replyTo && (
          <Field label="Modelo">
            <Select
              value={template}
              onValueChange={(v) => { const key = v as EmailTemplateKey; setTemplate(key); setDraft(fill(key)); }}
              options={Object.entries(EMAIL_TEMPLATES).map(([value, t]) => ({ value, label: t.label }))}
            />
          </Field>
        )}
        <Field label="Assunto"><Input name="subject" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} required /></Field>
        <Field label="Mensagem" hint="Campos entre colchetes, como [link], precisam ser trocados antes de enviar.">
          <Textarea name="body" rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} required />
        </Field>
        {hasMaterial && (
          <div>
            <Button type="button" variant="outline" disabled={preparing} onClick={loadMaterial} data-tip="Troca a mensagem pela do material, com os links rastreados da página e do vídeo">
              {preparing ? <Loader2 className="animate-spin" /> : <PanelTop />}Usar mensagem do material
            </Button>
          </div>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="track" defaultChecked className="mt-0.5 accent-brand-bright" />
          <span>Contar cliques nos links<span className="block text-xs text-muted-foreground">O link passa pelo Sharken antes de abrir. Desmarque se preferir o link direto.</span></span>
        </label>
        <NextActionFields defaultChoice={replyTo ? 'nao' : '3'} notePlaceholder="ex.: ver se respondeu o email" />
        {sentToday >= DAILY_WARNING && (
          <p className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">Você já enviou {sentToday} emails hoje por aqui. O Zoho segura envios acima do normal da caixa e pode bloquear o envio por algumas horas.</p>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="mt-auto pt-2">
          <Button type="submit" className="w-full" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Send />}Enviar</Button>
        </div>
      </form>
    </Drawer>
  );
}
