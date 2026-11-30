'use client';

import { CALL_OUTCOMES } from '@lps/domain';
import { Loader2, Phone } from 'lucide-react';
import { useState, useTransition } from 'react';
import { logCallAction, setNextActionAction } from '@/app/painel/leads/[id]/actions';
import { Button, Drawer, ErrorNote, Field, Input, Select, Textarea } from '@/components/ui';
import { NextActionFields } from './next-action-fields';

const OUTCOMES = Object.entries(CALL_OUTCOMES).map(([value, label]) => ({ value, label }));

/** Registro de uma ligação feita (ou recebida) pelo celular: resultado, duração, nota e o próximo retorno. */
export function CallDrawer({ leadId, closeHref, phone, phoneLabel, hasNextAction }: { leadId: string; closeHref: string; phone: string | null; phoneLabel: string | null; hasNextAction: boolean }) {
  const [outcome, setOutcome] = useState('atendeu');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Drawer title="Registrar ligação" subtitle={phoneLabel ?? 'Lead sem telefone na ficha'} closeHref={closeHref}>
      <form
        className="flex flex-1 flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setError(null);
          start(async () => { const out = await logCallAction(form); if (out?.error) setError(out.error); });
        }}
      >
        <input type="hidden" name="leadId" value={leadId} />
        <input type="hidden" name="back" value={closeHref} />
        {phone && <a href={`tel:+${phone}`} className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-border text-sm hover:bg-accent"><Phone className="size-4" />Ligar para {phoneLabel}</a>}
        <Field label="Quem ligou">
          <Select name="direction" defaultValue="saida" options={[{ value: 'saida', label: 'Eu liguei' }, { value: 'entrada', label: 'O lead ligou' }]} />
        </Field>
        <Field label="Resultado"><Select name="outcome" value={outcome} onValueChange={setOutcome} options={OUTCOMES} /></Field>
        <Field label="Duração" hint="Minutos (4) ou minutos:segundos (3:30). Opcional."><Input name="duration" inputMode="numeric" placeholder="3:30" /></Field>
        <Field label="Nota"><Textarea name="note" rows={4} placeholder="O que foi conversado, objeções, quem atendeu…" /></Field>
        {outcome === 'pediu_para_parar' ? (
          <p className="rounded-md bg-warning-subtle px-3 py-2 text-sm text-warning">O lead vai para Não contatar em todos os canais (WhatsApp, email e ligação), e o retorno marcado é apagado.</p>
        ) : (
          <>
            <NextActionFields defaultChoice={outcome === 'atendeu' ? 'nao' : '1'} />
            {hasNextAction && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="concluir" defaultChecked className="accent-brand-bright" />Concluir o retorno que estava marcado
              </label>
            )}
          </>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="mt-auto pt-2"><Button type="submit" className="w-full" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Registrar</Button></div>
      </form>
    </Drawer>
  );
}

/** Marca ou troca o retorno do lead pela ficha. */
export function NextActionDrawer({ leadId, closeHref }: { leadId: string; closeHref: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Drawer title="Marcar retorno" subtitle="Aparece na Overview no dia" closeHref={closeHref}>
      <form
        className="flex flex-1 flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setError(null);
          start(async () => { const out = await setNextActionAction(form); if (out?.error) setError(out.error); });
        }}
      >
        <input type="hidden" name="leadId" value={leadId} />
        <input type="hidden" name="back" value={closeHref} />
        <NextActionFields defaultChoice="1" allowNone={false} />
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="mt-auto pt-2"><Button type="submit" className="w-full" disabled={pending}>{pending && <Loader2 className="animate-spin" />}Salvar</Button></div>
      </form>
    </Drawer>
  );
}
