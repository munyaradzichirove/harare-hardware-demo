-- Admin users with roles (replaces the ADMIN_EMAILS setting) and an audit log.
-- Cloudflare Access still decides who may sign in; this table decides what
-- each signed-in person may do. Permissions per role: src/lib/permissions.js

CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY,
  -- Stored lower-case and trimmed so lookups by the Access email always match
  email      TEXT    NOT NULL UNIQUE
                     CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  name       TEXT    NOT NULL DEFAULT '',
  role       TEXT    NOT NULL CHECK (role IN ('super_admin', 'owner', 'editor', 'viewer')),
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
  created_by TEXT    -- email of the admin who added this user
);

-- The database itself refuses to leave the site with no active super_admin,
-- even if two requests race or someone edits the table by hand.
CREATE TRIGGER IF NOT EXISTS users_keep_last_super_admin_update
BEFORE UPDATE OF role, is_active ON users
WHEN OLD.role = 'super_admin' AND OLD.is_active = 1
  AND (NEW.role <> 'super_admin' OR NEW.is_active <> 1)
  AND (SELECT COUNT(*) FROM users WHERE role = 'super_admin' AND is_active = 1) <= 1
BEGIN
  SELECT RAISE(ABORT, 'last_active_super_admin');
END;

CREATE TRIGGER IF NOT EXISTS users_keep_last_super_admin_delete
BEFORE DELETE ON users
WHEN OLD.role = 'super_admin' AND OLD.is_active = 1
  AND (SELECT COUNT(*) FROM users WHERE role = 'super_admin' AND is_active = 1) <= 1
BEGIN
  SELECT RAISE(ABORT, 'last_active_super_admin');
END;

-- One row per admin change: who, what, which record, and a short JSON of the change
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY,
  actor_email TEXT NOT NULL,
  action      TEXT NOT NULL,          -- e.g. product.update, user.create
  target      TEXT,                   -- e.g. product:7, user:3, image:products/<key>
  details     TEXT CHECK (details IS NULL OR json_valid(details)),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log (created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_target ON audit_log (target);

-- First super_admins (the two emails that were in ADMIN_EMAILS)
INSERT INTO users (email, name, role, created_by) VALUES
  ('chirovemunyaradzi@gmail.com',            'Munyaradzi Chirove', 'super_admin', 'migration 0005'),
  ('munyaradzi.chirove@dandemutande.africa', 'Munyaradzi Chirove', 'super_admin', 'migration 0005');
