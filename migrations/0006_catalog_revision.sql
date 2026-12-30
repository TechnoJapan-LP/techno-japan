-- Revision for consistent paginated catalog reads and source switches.
CREATE TABLE catalog_revision (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL
);
INSERT INTO catalog_revision VALUES (1, 0);

CREATE TRIGGER catalog_revision_festivals_insert AFTER INSERT ON catalog_festivals
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_festivals_update AFTER UPDATE ON catalog_festivals
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_festivals_delete AFTER DELETE ON catalog_festivals
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_editions_insert AFTER INSERT ON catalog_editions
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_editions_update AFTER UPDATE ON catalog_editions
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_editions_delete AFTER DELETE ON catalog_editions
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_changes_insert AFTER INSERT ON catalog_changes
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_changes_update AFTER UPDATE ON catalog_changes
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_changes_delete AFTER DELETE ON catalog_changes
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_proposals_insert AFTER INSERT ON catalog_proposals
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_proposals_update AFTER UPDATE ON catalog_proposals
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_proposals_delete AFTER DELETE ON catalog_proposals
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_state_insert AFTER INSERT ON catalog_state
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_state_update AFTER UPDATE ON catalog_state
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;

CREATE TRIGGER catalog_revision_state_delete AFTER DELETE ON catalog_state
BEGIN
    UPDATE catalog_revision SET revision = revision + 1 WHERE id = 1;
END;
