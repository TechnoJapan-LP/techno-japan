ALTER TABLE catalog_proposals ADD COLUMN observed TEXT CHECK (observed IS NULL OR json_valid(observed));
ALTER TABLE catalog_proposals ADD COLUMN festival_id TEXT;
ALTER TABLE catalog_proposals ADD COLUMN warnings TEXT CHECK (warnings IS NULL OR json_valid(warnings));
ALTER TABLE catalog_proposals ADD COLUMN created_name TEXT;

CREATE INDEX catalog_proposals_pending_target
  ON catalog_proposals(entity, entity_id, action) WHERE status = 'pending';
