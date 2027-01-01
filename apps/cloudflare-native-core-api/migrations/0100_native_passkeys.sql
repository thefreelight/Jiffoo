CREATE TABLE native_passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES native_users(id) ON DELETE CASCADE,
  surface TEXT NOT NULL CHECK(surface IN ('admin','shop')),
  origin TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX native_passkeys_owner ON native_passkeys(user_id,surface,origin);
CREATE TABLE native_passkey_challenges (
  binding TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX native_passkey_expiry ON native_passkey_challenges(expires_at);
CREATE TRIGGER native_passkey_account_reset AFTER UPDATE OF password_hash, is_active, role, email ON native_users
WHEN OLD.password_hash IS NOT NEW.password_hash OR OLD.email IS NOT NEW.email
  OR OLD.role IS NOT NEW.role OR NEW.is_active = 0
BEGIN
  DELETE FROM native_passkeys WHERE user_id=OLD.id;
END;
CREATE TRIGGER native_passkey_staff_revoked AFTER DELETE ON native_admin_memberships
BEGIN
  DELETE FROM native_passkeys WHERE user_id=OLD.user_id AND surface='admin';
END;
CREATE TRIGGER native_passkey_staff_changed AFTER UPDATE OF status,role ON native_admin_memberships
WHEN NEW.status <> 'ACTIVE' OR NEW.role IS NOT OLD.role
BEGIN
  DELETE FROM native_passkeys WHERE user_id=OLD.user_id AND surface='admin';
END;
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at) VALUES('core_schema_version','0100',CURRENT_TIMESTAMP);
