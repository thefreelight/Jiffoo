CREATE TABLE crosspilot_personal_carriers (
  owner_id TEXT NOT NULL REFERENCES native_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('kuaidi100','yunyang')),
  encrypted_config TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(owner_id,provider)
);
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at) VALUES('core_schema_version','0104',CURRENT_TIMESTAMP);
