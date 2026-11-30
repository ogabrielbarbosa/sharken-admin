'use client';

import { CLOSE_REASONS } from '@lps/domain';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '@/components/pipeline/modal';
import { Button, cx, Field, Input, Textarea } from '@/components/ui';

const OTHER = 'outros';
const MEMORY_KEY = 'crm:motivo-fechamento';

/** A última opção usada (inclusive nenhuma); na primeira vez, a primeira da lista. */
function lastChoice(): string {
  try {
    const saved = window.localStorage.getItem(MEMORY_KEY);
    if (saved !== null && (saved === '' || saved === OTHER || (CLOSE_REASONS as readonly string[]).includes(saved))) return saved;
  } catch { /* sem localStorage */ }
  return CLOSE_REASONS[0];
}

/** Motivo de fechamento do atendimento: uma opção fixa ou "Outros" (com texto), e observação. Nada é obrigatório. */
export function CloseChatDialog({ contactName, onClose, onConfirm }: { contactName: string; onClose: () => void; onConfirm: (close: { reason?: string; note?: string }) => Promise<boolean> }) {
  const [choice, setChoice] = useState(lastChoice);
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);

  async function confirm() {
    if (pending) return;
    setPending(true);
    try { window.localStorage.setItem(MEMORY_KEY, choice); } catch { /* sem localStorage */ }
    const reason = choice === OTHER ? (other.trim() ? `Outros: ${other.trim()}` : 'Outros') : choice || undefined;
    const ok = await onConfirm({ reason, note: note.trim() || undefined });
    setPending(false);
    if (ok) onClose();
  }

  const option = (value: string, label: string) => (
    <label key={value} className={cx('flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm transition-colors', choice === value ? 'border-brand bg-brand-muted/40' : 'border-border hover:bg-secondary')}>
      <input type="checkbox" className="size-4 accent-brand-bright" checked={choice === value} onChange={() => setChoice(choice === value ? '' : value)} />
      {label}
    </label>
  );

  return (
    <Modal
      title="Fechar atendimento"
      subtitle={contactName}
      onClose={onClose}
      footer={
        <>
          <span />
          <div className="flex items-center gap-1">
            <Button variant="ghost" disabled={pending} onClick={onClose}>Cancelar</Button>
            <Button disabled={pending} onClick={() => void confirm()}>{pending ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}Fechar</Button>
          </div>
        </>
      }
    >
      <form className="space-y-4 p-6" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
        <Field label="Motivo" hint="Opcional. Fica no log da conversa.">
          <div className="space-y-1.5">
            {CLOSE_REASONS.map((r) => option(r, r))}
            {option(OTHER, 'Outros')}
            {choice === OTHER && <Input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Qual o motivo?" maxLength={180} autoFocus />}
          </div>
        </Field>
        <Field label="Observação" hint="Opcional.">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Ex.: pediu para chamar em janeiro" />
        </Field>
      </form>
    </Modal>
  );
}
