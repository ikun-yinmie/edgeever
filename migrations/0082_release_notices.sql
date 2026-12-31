-- A new deployment announces itself for three hours. Each account sees the
-- notice once per release; anonymous share-page visitors use device storage.
CREATE TABLE IF NOT EXISTS release_notices (
  release_key TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  build TEXT NOT NULL,
  first_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS release_notice_views (
  user_id TEXT NOT NULL,
  release_key TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (user_id, release_key)
);
