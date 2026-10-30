-- Video sources step 2: allow Bilibili as a source kind, not yet enforced. The car pack reads
-- Bilibili's car section, whose uploads arrive as material like any article, with the platform's
-- description and reactions as the body.
ALTER TABLE sources
  ADD CONSTRAINT sources_kind_check
  CHECK (kind = ANY (ARRAY['rss', 'web_list', 'json_list', 'x_search', 'mp_account', 'external', 'bilibili'])) NOT VALID;
