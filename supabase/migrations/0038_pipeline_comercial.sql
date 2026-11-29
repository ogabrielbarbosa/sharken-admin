-- Pipeline Comercial: um funil por lead (uma entrada por pipeline), separado do pipeline de preparação (leads.stage).
-- Só acrescenta: leads.stage não muda aqui.

create table pipeline_entries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  pipeline text not null default 'comercial' check (pipeline in ('comercial')),
  lead_id uuid not null references leads (id) on delete cascade,
  stage text not null check (stage in (
    'novo_lead', 'tentando_contato', 'em_conversa', 'qualificado', 'material_enviado', 'negociacao', 'ganho', 'perdido'
  )),
  stage_changed_at timestamptz not null default now(),
  responsible_id uuid,
  lost_reason text,
  unique (pipeline, lead_id)
);
create index pipeline_entries_stage_idx on pipeline_entries (workspace_id, pipeline, stage);

create or replace function set_pipeline_entry_times() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  if new.stage is distinct from old.stage then
    new.stage_changed_at = now();
  end if;
  return new;
end $$;
create trigger pipeline_entries_times before update on pipeline_entries
  for each row execute function set_pipeline_entry_times();

-- Página ou vídeo enviado ao lead: o link passa pelo Sharken para contar a abertura.
create table material_links (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  lead_id uuid not null references leads (id) on delete cascade,
  kind text not null check (kind in ('pagina', 'video')),
  url text not null,
  message_id uuid references messages (id) on delete set null,
  email_id uuid references emails (id) on delete set null,
  sent_at timestamptz,
  clicks int not null default 0,
  first_clicked_at timestamptz,
  last_clicked_at timestamptz
);
create index material_links_lead_idx on material_links (lead_id);

do $$
declare t text;
begin
  foreach t in array array['pipeline_entries', 'material_links'] loop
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

-- Clique num link de material: chamado sem login. O evento só sai no primeiro clique.
create or replace function material_link_click(p_link uuid, p_count boolean) returns text language plpgsql security definer set search_path = public as $$
declare
  l material_links;
begin
  select * into l from material_links where id = p_link for update;
  if not found then return null; end if;
  if p_count then
    update material_links set clicks = clicks + 1, first_clicked_at = coalesce(first_clicked_at, now()), last_clicked_at = now() where id = p_link;
    if l.first_clicked_at is null then
      insert into events (workspace_id, lead_id, type, data)
      values (l.workspace_id, l.lead_id, 'material_aberto', jsonb_build_object('kind', l.kind, 'link_id', l.id));
    end if;
  end if;
  return l.url;
end $$;
revoke all on function material_link_click(uuid, boolean) from public, anon, authenticated;
grant execute on function material_link_click(uuid, boolean) to service_role;

-- Preenchimento: uma entrada por lead, pela regra de legacyStage (packages/domain/src/pipelines.ts).
insert into pipeline_entries (workspace_id, pipeline, lead_id, stage, responsible_id)
select l.workspace_id, 'comercial', l.id,
  case
    when l.stage = 'crm' and exists (select 1 from contacts c where c.lead_id = l.id and c.status = 'fechado') then 'ganho'
    when l.stage in ('revisar', 'completar', 'pagina', 'video', 'crm') then 'novo_lead'
    when l.stage = 'vendido' then 'ganho'
    when l.stage = 'sem_interesse' then 'perdido'
  end,
  l.responsible_id
from leads l
where l.stage in ('revisar', 'completar', 'pagina', 'video', 'crm', 'vendido', 'sem_interesse');
