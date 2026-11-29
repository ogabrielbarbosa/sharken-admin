-- Limpeza das etapas antigas de leads.stage (Pipeline Comercial, spec 2026-11-29-pipeline-comercial-design.md).
-- Aplicar só depois que o código da Pipeline Comercial estiver publicado; depois mover para supabase/migrations/.
-- leads.stage passa a guardar só a triagem (analisando, revisar, descartado, nao_contatar); o resto do funil
-- está em pipeline_entries (0038). Nada é apagado: as etapas antigas viram revisar.

-- Antes de reescrever as etapas: entrada para quem ficou sem (lead que o worker antigo levou a revisar, ou criado no web
-- antigo, na janela entre a 0038 e o deploy; ou ensureEntry que falhou). Mesma regra da 0038; quem já tem entrada fica.
-- A entrada nasce com o stage_changed_at do lead, para o card não dizer "na etapa desde hoje".
insert into pipeline_entries (workspace_id, pipeline, lead_id, stage, responsible_id, stage_changed_at)
select l.workspace_id, 'comercial', l.id,
  case
    when l.stage = 'crm' and exists (select 1 from contacts c where c.lead_id = l.id and c.status = 'fechado') then 'ganho'
    when l.stage in ('revisar', 'completar', 'pagina', 'video', 'crm') then 'novo_lead'
    when l.stage = 'vendido' then 'ganho'
    when l.stage = 'sem_interesse' then 'perdido'
  end,
  l.responsible_id, l.stage_changed_at
from leads l
where l.stage in ('revisar', 'completar', 'pagina', 'video', 'crm', 'vendido', 'sem_interesse')
  and not exists (select 1 from pipeline_entries e where e.lead_id = l.id and e.pipeline = 'comercial');

alter table leads drop constraint leads_stage_check;

-- Sem o gatilho, para stage_changed_at continuar com a data de quando o lead entrou na etapa (a ordem da lista e a idade
-- do lead dependem dela), e não a hora desta migração.
alter table leads disable trigger leads_stage_changed_at;
update leads set stage = 'revisar' where stage in ('completar', 'pagina', 'video', 'crm', 'vendido', 'sem_interesse');
alter table leads enable trigger leads_stage_changed_at;

alter table leads add constraint leads_stage_check check (stage in ('analisando', 'revisar', 'descartado', 'nao_contatar'));

-- close_deal da 0031 sem o "crm -> vendido" em leads.stage (e sem o evento etapa_vendido).
create or replace function close_deal(input jsonb) returns uuid language plpgsql as $$
declare
  v_contact contacts;
  v_lead leads;
  v_client_id uuid;
  v_service_id uuid;
  v_contract_id uuid;
  c jsonb := input->'client';
  s jsonb := input->'service';
  p jsonb := input->'payment';
begin
  if nullif(input->>'request_id', '') is not null then
    -- Dois envios simultâneos com a mesma chave esperam um pelo outro; o segundo acha o contrato do primeiro.
    perform pg_advisory_xact_lock(hashtext(input->>'request_id'));
    select id into v_contract_id from contracts where request_id = input->>'request_id';
    if v_contract_id is not null then return v_contract_id; end if;
  end if;

  select * into v_contact from contacts where id = (input->>'contact_id')::uuid for update;
  if v_contact.id is null then raise exception 'Contato não encontrado.'; end if;
  if nullif(input->>'workspace_id', '') is not null and v_contact.workspace_id <> (input->>'workspace_id')::uuid then
    raise exception 'Contato não encontrado.';
  end if;
  if v_contact.status = 'nao_contatar' then raise exception 'Contato marcado como Não contatar: não dá para fechar negócio.'; end if;

  if v_contact.lead_id is not null then
    select * into v_lead from leads where id = v_contact.lead_id for update;
  end if;

  -- Cliente: o do contato; senão o que já nasceu do lead; senão um novo.
  select id into v_client_id from clients where contact_id = v_contact.id;
  if v_client_id is null and v_contact.lead_id is not null then
    select id into v_client_id from clients where lead_id = v_contact.lead_id;
  end if;

  if v_client_id is null then
    insert into clients (workspace_id, contact_id, lead_id, legal_name, document, contact_name, email, phone, address, location)
    values (
      v_contact.workspace_id, v_contact.id, v_contact.lead_id, trim(c->>'legal_name'), upper(regexp_replace(c->>'document', '[^0-9A-Za-z]', '', 'g')),
      nullif(trim(c->>'contact_name'), ''), nullif(trim(c->>'email'), ''), nullif(trim(c->>'phone'), ''),
      nullif(trim(c->>'address'), ''), nullif(trim(c->>'location'), '')
    ) returning id into v_client_id;
  else
    update clients set
      contact_id = v_contact.id,
      lead_id = coalesce(lead_id, v_contact.lead_id),
      legal_name = trim(c->>'legal_name'),
      document = upper(regexp_replace(c->>'document', '[^0-9A-Za-z]', '', 'g')),
      contact_name = nullif(trim(c->>'contact_name'), ''),
      email = nullif(trim(c->>'email'), ''),
      phone = nullif(trim(c->>'phone'), ''),
      address = nullif(trim(c->>'address'), ''),
      location = coalesce(nullif(trim(c->>'location'), ''), location)
    where id = v_client_id;
  end if;

  insert into services (workspace_id, client_id, name, kind, amount_cents, start_date, notes, payment_method, first_due_date, cycle)
  values (
    v_contact.workspace_id, v_client_id, trim(s->>'name'), s->>'kind', (s->>'amount_cents')::int, (s->>'start_date')::date,
    nullif(trim(s->>'notes'), ''), p->>'method', (p->>'first_due_date')::date,
    case when s->>'kind' = 'recorrente' then nullif(p->>'cycle', '') end
  ) returning id into v_service_id;

  insert into contracts (workspace_id, service_id, request_id)
  values (v_contact.workspace_id, v_service_id, nullif(input->>'request_id', '')) returning id into v_contract_id;

  update contacts set status = 'fechado', status_at = now(), follow_up_at = null, changed_by = nullif(input->>'changed_by', '')::uuid where id = v_contact.id;

  if v_lead.id is not null then
    insert into events (workspace_id, lead_id, type, data) values
      (v_contact.workspace_id, v_lead.id, 'contato_fechado', jsonb_build_object('contact_id', v_contact.id, 'client_id', v_client_id)),
      (v_contact.workspace_id, v_lead.id, 'contrato_criado', jsonb_build_object('contact_id', v_contact.id, 'contract_id', v_contract_id, 'service_id', v_service_id));
    -- A etapa do negócio fica na Pipeline Comercial: o servidor leva a entrada para ganho depois do rpc.
  end if;

  return v_contract_id;
end $$;
