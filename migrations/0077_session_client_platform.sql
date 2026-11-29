-- Keep existing sessions live; unknown platforms are inferred from legacy UAs.
ALTER TABLE sessions ADD COLUMN client_platform TEXT NOT NULL DEFAULT 'unknown'
  CHECK (client_platform IN ('windows', 'macos', 'linux', 'android', 'ios', 'unknown'));

CREATE INDEX sessions_user_live_platform_idx
  ON sessions (user_id, revoked_at, expires_at);
