-- Webhooks de saída configurados no painel (Configurações › Webhooks), no lugar das variáveis OPENBOT_* do .env.
-- Cada workspace tem os seus: nome, URL, segredo (assina o HMAC) e os eventos que dispara. Hoje só há
-- 'mensagem_recebida' (conversas com lead ou batch). O segredo só o servidor lê: membros não têm acesso, nem pelo Realtime.
create table workspace_webhooks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  url text not null check (url ~ '^https?://'),
  secret text not null,
  events text[] not null default '{mensagem_recebida}',
  active boolean not null default true,
  -- última tentativa de entrega, para a tela mostrar se está funcionando
  last_delivery_at timestamptz,
  last_status int,
  last_error text
);
create index workspace_webhooks_workspace_idx on workspace_webhooks (workspace_id) where active;
alter table workspace_webhooks enable row level security;
grant all on workspace_webhooks to service_role;
