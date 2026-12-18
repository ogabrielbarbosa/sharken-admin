-- Agente de IA externo (OpenBot) respondendo pelo MCP (enviar_mensagem): a mensagem sai pelo mesmo caminho do
-- painel (sent_from = 'painel', conta nas regras de follow-up) e leva a marca de que foi a IA.
alter table messages add column sent_by_agent boolean not null default false;

-- Limite do agente: 1 por conversa a cada 20 s e 30 por hora no workspace.
create index messages_agent_at_idx on messages (workspace_id, at) where sent_by_agent;

-- Igual à 0031, mais o sent_by_agent.
create or replace function crm_insert_message(p jsonb) returns setof messages language plpgsql as $$
declare
  m messages;
  conn_phone text;
  conn_name text;
begin
  -- Histórico importado pode ter saído por outro número: fica sem conexão.
  if p->>'direction' = 'saida' and not coalesce((p->>'history')::boolean, false) then
    select w.phone, w.profile_name into conn_phone, conn_name
    from contacts c join whatsapp_connection w on w.workspace_id = c.workspace_id
    where c.id = (p->>'contact_id')::uuid;
  end if;
  insert into messages (
    contact_id, direction, sent_from, kind, body, media_path, media_mime, status, error,
    external_id, client_message_id, is_first_contact, is_follow_up, at, quoted_external_id, quoted_preview, meta,
    sent_by, sent_by_email, connection_phone, connection_name, sent_by_agent
  ) values (
    (p->>'contact_id')::uuid, p->>'direction', p->>'sent_from', coalesce(p->>'kind', 'texto'), p->>'body',
    p->>'media_path', p->>'media_mime', coalesce(p->>'status', 'recebida'), p->>'error',
    p->>'external_id', p->>'client_message_id',
    coalesce((p->>'is_first_contact')::boolean, false), coalesce((p->>'is_follow_up')::boolean, false),
    coalesce((p->>'at')::timestamptz, now()), p->>'quoted_external_id', p->>'quoted_preview',
    coalesce(p->'meta', '{}'::jsonb),
    (p->>'sent_by')::uuid, p->>'sent_by_email', conn_phone, conn_name,
    coalesce((p->>'sent_by_agent')::boolean, false)
  ) on conflict do nothing returning * into m;
  if m.id is null then return; end if;
  -- Enviar pelo painel não muda o estado (intervenção pontual). O histórico importado também não.
  perform crm_touch_contact(m.contact_id, m.at, p->>'preview', m.direction,
    not coalesce((p->>'history')::boolean, false) and m.sent_from is distinct from 'painel');
  return next m;
end $$;
