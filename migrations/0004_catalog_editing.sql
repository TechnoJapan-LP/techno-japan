CREATE TABLE catalog_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source TEXT NOT NULL CHECK (source IN ('airtable', 'cms')),
    changed_at TEXT,
    changed_by TEXT
);
INSERT INTO catalog_state (id, source) VALUES (1, 'airtable');

ALTER TABLE catalog_festivals ADD COLUMN memo TEXT;
ALTER TABLE catalog_editions ADD COLUMN memo TEXT;

CREATE TRIGGER catalog_import_requires_airtable
BEFORE INSERT ON sync_runs
WHEN NEW.run_id = 'catalog-import' AND
     (SELECT source FROM catalog_state WHERE id = 1) IS NOT 'airtable'
BEGIN
    SELECT RAISE(ABORT, 'catalog_is_cms_managed');
END;
