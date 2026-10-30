-- Video sources step 3: enforce the widened kind list.
ALTER TABLE sources VALIDATE CONSTRAINT sources_kind_check;
