-- フェスのブランド情報。持ち主は掲載元、tier は公開範囲。
CREATE TABLE festivals (
    festival_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    name_ja TEXT,
    aliases TEXT NOT NULL DEFAULT '[]',
    country TEXT, region TEXT, city TEXT, timezone TEXT,
    type TEXT, genres TEXT NOT NULL DEFAULT '[]',
    genre_groups TEXT NOT NULL DEFAULT '[]', size_band TEXT, setting TEXT,
    founded_year INTEGER, brand_status TEXT,
    official_url TEXT, instagram TEXT, ra_promoter_id TEXT,
    coverage_tier TEXT NOT NULL, merged_into TEXT,
    owner TEXT NOT NULL CHECK (owner IN ('airtable', 'lp')),
    source_record_id TEXT, last_verified_at TEXT, updated_at TEXT NOT NULL
);

-- 開催回の日程・会場・販売状況。国が空なら API でブランドの国を継承する。
CREATE TABLE editions (
    edition_id TEXT PRIMARY KEY NOT NULL,
    festival_id TEXT NOT NULL REFERENCES festivals(festival_id),
    edition_no INTEGER, date_start TEXT, date_end TEXT,
    date_precision TEXT CHECK (date_precision IN ('day', 'month', 'season', 'year')),
    event_status TEXT NOT NULL CHECK (event_status IN ('scheduled', 'held', 'postponed', 'cancelled', 'unknown')),
    ticket_status TEXT CHECK (ticket_status IN ('announced', 'on-sale', 'soldout')),
    country TEXT, city TEXT, location TEXT, location_ja TEXT,
    lat REAL, lng REAL, ticket_url TEXT, source_url TEXT,
    owner TEXT NOT NULL CHECK (owner IN ('airtable', 'lp')),
    updated_at TEXT NOT NULL
);

-- 掲載用ラインナップ。seq は開催回ごとの SORT 順。
CREATE TABLE lineups (
    edition_id TEXT NOT NULL REFERENCES editions(edition_id),
    seq INTEGER NOT NULL,
    artist_id TEXT, act_label TEXT, set_type TEXT, stage TEXT, day TEXT,
    "start" TEXT, "end" TEXT, program_id TEXT, sort INTEGER,
    PRIMARY KEY (edition_id, seq)
);

-- 記事とフェスの関連。開催回の指定は任意。
CREATE TABLE articles_links (
    article_id TEXT NOT NULL,
    festival_id TEXT NOT NULL REFERENCES festivals(festival_id),
    edition_id TEXT REFERENCES editions(edition_id),
    PRIMARY KEY (article_id, festival_id)
);

-- 同期の履歴。入力数、変更数、エラーは JSON。
CREATE TABLE sync_runs (
    run_id TEXT PRIMARY KEY NOT NULL,
    started_at TEXT, finished_at TEXT, source TEXT,
    rows_in TEXT, rows_upserted TEXT, errors TEXT
);

-- 今回の入力キー。同期中だけ使用する。
CREATE TABLE sync_seen (
    kind TEXT NOT NULL,
    row_key TEXT NOT NULL,
    PRIMARY KEY (kind, row_key)
) WITHOUT ROWID;

-- ブランド名・別名・都市・国を3文字単位で検索する。
CREATE VIRTUAL TABLE festivals_fts USING fts5 (
    festival_id UNINDEXED, name, name_ja, aliases, city, country, tokenize='trigram'
);

CREATE INDEX lineups_artist_id ON lineups(artist_id);
CREATE INDEX editions_festival_id ON editions(festival_id);
CREATE INDEX editions_date_start ON editions(date_start);
CREATE INDEX editions_country ON editions(country);
CREATE INDEX festivals_tier_country ON festivals(coverage_tier, country);
