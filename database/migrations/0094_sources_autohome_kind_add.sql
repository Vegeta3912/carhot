ALTER TABLE sources
  ADD CONSTRAINT sources_kind_check
  CHECK (kind = ANY (ARRAY['rss', 'web_list', 'json_list', 'x_search', 'mp_account', 'external', 'bilibili', 'autohome'])) NOT VALID;
