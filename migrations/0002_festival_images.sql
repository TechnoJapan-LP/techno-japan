CREATE TABLE festival_images (
  festival_id TEXT PRIMARY KEY NOT NULL,
  sha TEXT NOT NULL,
  image BLOB NOT NULL,
  source_image_url TEXT NOT NULL,
  source_page_url TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0
);
