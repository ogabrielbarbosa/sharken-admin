-- Dados que o agente de prospecção manda pelo MCP (criar_leads) e que a leitura do Google e do site não guardava.
alter table leads
  add column instagram_followers integer,
  add column instagram_posts integer,
  add column site_load_ms integer;
