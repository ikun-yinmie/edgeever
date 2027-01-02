-- Administrators control how long the post-refresh "welcome back" toast stays
-- visible, and whether browsers on an older build still see the release notice.
ALTER TABLE instance_settings ADD COLUMN announcement_refresh_toast_seconds INTEGER NOT NULL DEFAULT 10;
ALTER TABLE instance_settings ADD COLUMN release_notice_enabled INTEGER NOT NULL DEFAULT 1;
