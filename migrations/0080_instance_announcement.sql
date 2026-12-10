ALTER TABLE instance_settings ADD COLUMN announcement_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE instance_settings ADD COLUMN announcement_title TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN announcement_content TEXT NOT NULL DEFAULT '';
ALTER TABLE instance_settings ADD COLUMN announcement_client_version TEXT;
ALTER TABLE instance_settings ADD COLUMN announcement_revision TEXT;
ALTER TABLE instance_settings ADD COLUMN announcement_updated_at TEXT;
