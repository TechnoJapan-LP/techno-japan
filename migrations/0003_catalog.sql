CREATE TABLE catalog_festivals (
    festival_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    name_ja TEXT,
    aliases TEXT NOT NULL DEFAULT '[]',
    country TEXT, region TEXT, city TEXT, timezone TEXT,
    type TEXT, genres TEXT NOT NULL DEFAULT '[]',
    genre_groups TEXT NOT NULL DEFAULT '[]', size_band TEXT, setting TEXT,
    founded_year INTEGER, brand_status TEXT,
    official_url TEXT, instagram TEXT, ra_promoter_id TEXT,
    coverage_tier TEXT NOT NULL CHECK (coverage_tier IN ('directory', 'skip')), merged_into TEXT,
    last_verified_at TEXT, skip_reason TEXT, notes TEXT, last_source_url TEXT,
    airtable_record_id TEXT NOT NULL UNIQUE, version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL, updated_by TEXT, deleted_at TEXT
);

-- 開催回の日程・会場・販売状況。国が空なら API でブランドの国を継承する。
CREATE TABLE catalog_editions (
    edition_id TEXT PRIMARY KEY NOT NULL,
    festival_id TEXT NOT NULL REFERENCES catalog_festivals(festival_id),
    edition_no INTEGER, date_start TEXT, date_end TEXT,
    date_precision TEXT CHECK (date_precision IN ('day', 'month', 'season', 'year')),
    event_status TEXT NOT NULL CHECK (event_status IN ('scheduled', 'held', 'postponed', 'cancelled', 'unknown')),
    ticket_status TEXT CHECK (ticket_status IN ('announced', 'on-sale', 'soldout')),
    country TEXT, city TEXT, location TEXT, location_ja TEXT,
    lat REAL, lng REAL, ticket_url TEXT, source_url TEXT,
    confidence TEXT, notes TEXT, airtable_record_id TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, updated_by TEXT, deleted_at TEXT
);

CREATE INDEX catalog_editions_festival_date ON catalog_editions(festival_id, date_start);

CREATE TABLE catalog_changes (
    change_id TEXT PRIMARY KEY NOT NULL, at TEXT NOT NULL,
    actor_id TEXT, actor_name TEXT,
    entity TEXT NOT NULL CHECK (entity IN ('festival', 'edition')), entity_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'import')),
    base_version INTEGER NOT NULL, "before" TEXT, "after" TEXT,
    source_url TEXT, proposal_id TEXT
);
CREATE INDEX catalog_changes_entity ON catalog_changes(entity, entity_id, at);

CREATE TABLE catalog_proposals (
    proposal_id TEXT PRIMARY KEY NOT NULL, batch_id TEXT, batch_title TEXT,
    entity TEXT NOT NULL CHECK (entity IN ('festival', 'edition')), entity_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')),
    patch TEXT NOT NULL CHECK (json_valid(patch)), base_version INTEGER NOT NULL,
    source_url TEXT, confidence TEXT, note TEXT, created_by TEXT, created_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'conflict')),
    decided_by TEXT, decided_at TEXT
);
CREATE INDEX catalog_proposals_status ON catalog_proposals(status, batch_id);

CREATE VIEW catalog_public_festivals AS
SELECT festival_id, name, name_ja, aliases, country, region, city, timezone,
       type, genres, genre_groups, size_band, setting, founded_year, brand_status,
       official_url, instagram, ra_promoter_id, coverage_tier, merged_into,
       'airtable' AS owner, airtable_record_id AS source_record_id, last_verified_at, updated_at
FROM catalog_festivals
WHERE coverage_tier = 'directory' AND NULLIF(merged_into, '') IS NULL
  AND NULLIF(deleted_at, '') IS NULL;

CREATE VIEW catalog_public_editions AS
SELECT e.edition_id, e.festival_id, e.edition_no, e.date_start, e.date_end, e.date_precision,
       e.event_status, e.ticket_status, e.country, e.city, e.location, e.location_ja,
       e.lat, e.lng, e.ticket_url, e.source_url, 'airtable' AS owner, e.updated_at
FROM catalog_editions e JOIN catalog_public_festivals f USING (festival_id)
WHERE NULLIF(e.deleted_at, '') IS NULL;
