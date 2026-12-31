-- Record which origin (domain) a session was created from so a login refused
-- by the same-platform guard can offer to sign out that specific session.
ALTER TABLE sessions ADD COLUMN client_origin TEXT;
