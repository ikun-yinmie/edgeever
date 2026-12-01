ALTER TABLE memo_shares
  ADD COLUMN independent INTEGER NOT NULL DEFAULT 1 CHECK (independent IN (0, 1));

CREATE TABLE memo_share_dependencies (
  source_share_id TEXT NOT NULL,
  linked_share_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (source_share_id, linked_share_id),
  CHECK (source_share_id <> linked_share_id),
  FOREIGN KEY (source_share_id) REFERENCES memo_shares(id)
    ON UPDATE CASCADE
    ON DELETE CASCADE,
  FOREIGN KEY (linked_share_id) REFERENCES memo_shares(id)
    ON UPDATE CASCADE
    ON DELETE CASCADE
);

CREATE INDEX idx_memo_share_dependencies_linked
  ON memo_share_dependencies(linked_share_id, source_share_id);

ALTER TABLE instance_settings
  ADD COLUMN share_linked_missing_message TEXT;
