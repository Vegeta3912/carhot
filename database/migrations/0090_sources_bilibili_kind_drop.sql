-- Video sources step 1: release the old kind list so the new constraint can replace it.
ALTER TABLE sources DROP CONSTRAINT IF EXISTS sources_kind_check;
