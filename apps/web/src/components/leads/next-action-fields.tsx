'use client';

import { useState } from 'react';
import { Field, Input, Select } from '@/components/ui';

const OPTIONS = [
  { value: 'nao', label: 'Sem retorno' },
  { value: '1', label: 'Amanhã, 9h' },
  { value: '2', label: 'Em 2 dias, 9h' },
  { value: '3', label: 'Em 3 dias, 9h' },
  { value: '7', label: 'Em 1 semana, 9h' },
  { value: 'data', label: 'Escolher data e hora' },
];

/** Quando retornar: some da lista de retornos quando passa a data e alguém registra o contato. */
export function NextActionFields({ defaultChoice = 'nao', notePlaceholder = 'ex.: ligar de novo depois do almoço', allowNone = true }: { defaultChoice?: string; notePlaceholder?: string; allowNone?: boolean }) {
  const [choice, setChoice] = useState(defaultChoice);
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <Field label="Retorno">
        <Select name="retorno" value={choice} onValueChange={setChoice} options={allowNone ? OPTIONS : OPTIONS.slice(1)} />
      </Field>
      {choice === 'data' && <Field label="Quando"><Input name="retorno_quando" type="datetime-local" required /></Field>}
      {choice !== 'nao' && <Field label="O que fazer" hint="Aparece na Overview, em Retornos"><Input name="retorno_nota" placeholder={notePlaceholder} /></Field>}
    </div>
  );
}
