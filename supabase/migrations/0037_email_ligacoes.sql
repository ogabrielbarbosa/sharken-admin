-- Email e ligações no histórico do lead, e a próxima ação (retorno) de cada um.
--
-- Só o que é de lead entra: o resto da caixa de email não é importado.

-- E-mail do lead em minúsculas, para cruzar com os endereços dos emails.
alter table leads add column email_key text generated always as (nullif(lower(trim(email)), '')) stored;
create index leads_workspace_email_idx on leads (workspace_id, email_key) where email_key is not null;

-- Próxima ação: um retorno por lead, marcado ao registrar ligação, ao enviar email ou na ficha.
alter table leads
  add column next_action_at timestamptz,
  add column next_action_note text;
create index leads_next_action_idx on leads (workspace_id, next_action_at) where next_action_at is not null;

-- Não contatar também por email (global, como o resto da tabela).
alter table do_not_contact add column email text unique;

-- Caixa de email do workspace (Zoho Mail por OAuth). Só o servidor (service_role) lê: guarda o refresh token.
create table workspace_email (
  workspace_id uuid primary key references workspaces (id) on delete cascade,
  updated_at timestamptz not null default now(),
  provider text not null default 'zoho' check (provider in ('zoho')),
  email_address text not null,
  display_name text,
  account_id text not null,
  accounts_server text not null,
  mail_base text not null,
  refresh_token text not null,
  access_token text,
  access_expires_at timestamptz,
  inbox_folder_id text,
  sent_folder_id text,
  -- Último email lido de cada pasta (ms), para a sincronização seguinte começar dali.
  sync_cursor jsonb not null default '{}',
  synced_at timestamptz,
  sync_error text,
  connected_by uuid
);
alter table workspace_email enable row level security;
grant all on workspace_email to service_role;

create table emails (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  lead_id uuid not null references leads (id) on delete cascade,
  direction text not null check (direction in ('entrada', 'saida')),
  -- painel: saiu de um clique no Sharken; zoho: enviado direto pela caixa e lido na sincronização.
  sent_from text check (sent_from in ('painel', 'zoho')),
  status text not null check (status in ('enviando', 'enviado', 'erro', 'devolvido', 'recebido')),
  from_address text,
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  subject text,
  summary text,
  body_html text,
  external_id text,
  folder_id text,
  thread_id text,
  reply_to_id uuid references emails (id) on delete set null,
  sent_by uuid,
  error text,
  -- Texto parecido com pedido para parar: o painel avisa, quem decide é a pessoa.
  stop_hint boolean not null default false,
  tracked boolean not null default false,
  click_count int not null default 0,
  first_clicked_at timestamptz,
  at timestamptz not null default now()
);
create unique index emails_workspace_external_key on emails (workspace_id, external_id);
create index emails_lead_at_idx on emails (lead_id, at desc);
create index emails_workspace_thread_idx on emails (workspace_id, thread_id) where thread_id is not null;
create index emails_workspace_at_idx on emails (workspace_id, at desc);

-- Links rastreados de um email enviado pelo painel: o link do email passa pelo Sharken e conta o clique.
create table email_links (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  email_id uuid not null references emails (id) on delete cascade,
  url text not null,
  clicks int not null default 0,
  first_clicked_at timestamptz,
  last_clicked_at timestamptz
);
create index email_links_email_idx on email_links (email_id);

create table calls (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  lead_id uuid not null references leads (id) on delete cascade,
  direction text not null default 'saida' check (direction in ('saida', 'entrada')),
  phone text,
  outcome text not null check (outcome in ('atendeu', 'nao_atendeu', 'caixa_postal', 'ocupado', 'numero_errado', 'pediu_para_parar')),
  duration_seconds int check (duration_seconds is null or duration_seconds >= 0),
  note text,
  by_id uuid,
  at timestamptz not null default now()
);
create index calls_lead_at_idx on calls (lead_id, at desc);
create index calls_workspace_idx on calls (workspace_id);

do $$
declare t text;
begin
  foreach t in array array['emails', 'email_links', 'calls'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant all on %I to service_role', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('create policy %I on %I for all to authenticated using (is_workspace_member(workspace_id)) with check (is_workspace_member(workspace_id))', t || '_member', t);
    -- Token OAuth (MCP) só lê, como nas outras tabelas (0020).
    execute format('create policy %I on public.%I as restrictive for insert to authenticated with check (not is_oauth_session())', t || '_no_oauth_write_ins', t);
    execute format('create policy %I on public.%I as restrictive for update to authenticated using (not is_oauth_session())', t || '_no_oauth_write_upd', t);
    execute format('create policy %I on public.%I as restrictive for delete to authenticated using (not is_oauth_session())', t || '_no_oauth_write_del', t);
  end loop;
end $$;

-- Clique num link rastreado: chamado sem login (a rota pública só conhece o id do link).
create or replace function email_link_click(p_link uuid, p_count boolean) returns text language plpgsql security definer set search_path = public as $$
declare
  l email_links;
begin
  select * into l from email_links where id = p_link;
  if not found then return null; end if;
  if p_count then
    update email_links set clicks = clicks + 1, first_clicked_at = coalesce(first_clicked_at, now()), last_clicked_at = now() where id = p_link;
    update emails set click_count = click_count + 1, first_clicked_at = coalesce(first_clicked_at, now()) where id = l.email_id;
  end if;
  return l.url;
end $$;
revoke all on function email_link_click(uuid, boolean) from public, anon, authenticated;
grant execute on function email_link_click(uuid, boolean) to service_role;
