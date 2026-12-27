CREATE TABLE native_creator_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  target INTEGER NOT NULL CHECK (target BETWEEN 1 AND 1000000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE native_creator_members (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES native_creator_plans(id),
  owner_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  identity_key TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','wechat')),
  contact TEXT NOT NULL,
  contact_key TEXT NOT NULL,
  source TEXT NOT NULL,
  topic TEXT NOT NULL,
  stage INTEGER NOT NULL DEFAULT 0 CHECK(stage BETWEEN 0 AND 4),
  stopped INTEGER NOT NULL DEFAULT 0,
  follow_up TEXT,
  draft TEXT NOT NULL DEFAULT '',
  partner_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  history TEXT NOT NULL DEFAULT '[]',
  UNIQUE(plan_id,identity_key),
  UNIQUE(plan_id,partner_id)
);
CREATE INDEX native_creator_contact ON native_creator_members(contact_key);
CREATE INDEX native_creator_identity ON native_creator_members(identity_key);
INSERT OR REPLACE INTO runtime_metadata (key,value,updated_at) VALUES ('core_schema_version','0098',CURRENT_TIMESTAMP);
