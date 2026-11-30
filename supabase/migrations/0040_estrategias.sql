-- Estratégias de prospecção (Configurações › Estratégias): uma cadência com fases e steps (D0 WhatsApp, D2 Ligação…).
-- Cada lead pode seguir uma estratégia (strategy_runs); os steps feitos são marcados à mão (strategy_marks) e
-- as métricas saem daí, da Comercial (events pipeline_etapa) e dos links de material.
-- Só acrescenta. A 0039 (pendente) passa a ser 0041 quando for promovida.

create table strategies (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  description text,
  -- Tamanho do lote para avaliar ("Rule of 100": não mexe na cadência antes de rodar o lote).
  batch_size int not null default 100 check (batch_size > 0),
  -- Metas em %: respondeu (dos que entraram), pode_mandar (dos que responderam), assistiu (dos que receberam), call (dos que assistiram), fechou (dos que toparam call).
  targets jsonb not null default '{}',
  objections text[] not null default '{}',
  deal_value_cents int check (deal_value_cents is null or deal_value_cents >= 0),
  position int not null default 0,
  active boolean not null default true
);
create index strategies_workspace_idx on strategies (workspace_id, position);

create table strategy_steps (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  strategy_id uuid not null references strategies (id) on delete cascade,
  phase text not null default '',
  -- Quando fazer, como texto ("D0", "24h sem assistir", "D+2") e, se for um dia da cadência, o número (D0 = 0).
  when_label text not null default '',
  day_offset int check (day_offset is null or day_offset >= 0),
  channel text not null check (channel in ('whatsapp', 'email', 'ligacao', 'audio', 'outro')),
  title text not null check (length(trim(title)) > 0),
  body text not null default '',
  tip text not null default '',
  position int not null default 0
);
create index strategy_steps_strategy_idx on strategy_steps (strategy_id, position);

create table strategy_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  lead_id uuid not null references leads (id) on delete cascade,
  strategy_id uuid not null references strategies (id) on delete cascade,
  started_at timestamptz not null default now(),
  started_by uuid,
  ended_at timestamptz,
  -- Último step marcado.
  current_step_id uuid references strategy_steps (id) on delete set null,
  replied_at timestamptz,
  reply_channel text check (reply_channel is null or reply_channel in ('whatsapp', 'email', 'ligacao', 'outro')),
  -- Step em que estava quando respondeu (o último marcado até a resposta).
  reply_step_id uuid references strategy_steps (id) on delete set null,
  objection text
);
-- Um lead segue no máximo uma estratégia por vez.
create unique index strategy_runs_active_key on strategy_runs (lead_id) where ended_at is null;
create index strategy_runs_strategy_idx on strategy_runs (strategy_id, started_at);

create table strategy_marks (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  run_id uuid not null references strategy_runs (id) on delete cascade,
  step_id uuid not null references strategy_steps (id) on delete cascade,
  lead_id uuid not null references leads (id) on delete cascade,
  by_id uuid,
  note text,
  unique (run_id, step_id)
);
create index strategy_marks_run_idx on strategy_marks (run_id);

-- Estratégia e steps: o servidor grava com service_role (só o dono edita); membros só leem.
alter table strategies enable row level security;
alter table strategy_steps enable row level security;
grant select on strategies, strategy_steps to authenticated;
grant all on strategies, strategy_steps to service_role;
create policy strategies_member_read on strategies for select to authenticated using (is_workspace_member(workspace_id));
create policy strategy_steps_member_read on strategy_steps for select to authenticated using (is_workspace_member(workspace_id));

-- Runs e marcações: qualquer membro grava, como pipeline_entries (0038).
do $$
declare t text;
begin
  foreach t in array array['strategy_runs', 'strategy_marks'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant all on %I to service_role', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('create policy %I on %I for all to authenticated using (is_workspace_member(workspace_id)) with check (is_workspace_member(workspace_id))', t || '_member', t);
    execute format('create policy %I on public.%I as restrictive for insert to authenticated with check (not is_oauth_session())', t || '_no_oauth_write_ins', t);
    execute format('create policy %I on public.%I as restrictive for update to authenticated using (not is_oauth_session())', t || '_no_oauth_write_upd', t);
    execute format('create policy %I on public.%I as restrictive for delete to authenticated using (not is_oauth_session())', t || '_no_oauth_write_del', t);
  end loop;
end $$;
