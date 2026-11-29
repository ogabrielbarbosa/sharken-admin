-- Limpeza das etapas antigas de leads.stage (Pipeline Comercial, spec 2026-11-29-pipeline-comercial-design.md).
-- Aplicar só depois que o código da Pipeline Comercial estiver publicado; depois mover para supabase/migrations/.
-- leads.stage passa a guardar só a triagem (analisando, revisar, descartado, nao_contatar); o resto do funil
-- está em pipeline_entries (0038). Nada é apagado: as etapas antigas viram revisar.

alter table leads drop constraint leads_stage_check;

update leads set stage = 'revisar' where stage in ('completar', 'pagina', 'video', 'crm', 'vendido', 'sem_interesse');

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
