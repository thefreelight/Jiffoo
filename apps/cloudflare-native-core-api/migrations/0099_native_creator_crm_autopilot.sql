ALTER TABLE native_creator_plans ADD COLUMN autopilot_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE native_creator_plans ADD COLUMN daily_email_limit INTEGER NOT NULL DEFAULT 20;
ALTER TABLE native_creator_plans ADD COLUMN follow_up_days_1 INTEGER NOT NULL DEFAULT 3;
ALTER TABLE native_creator_plans ADD COLUMN follow_up_days_2 INTEGER NOT NULL DEFAULT 7;
ALTER TABLE native_creator_plans ADD COLUMN youtube_keywords TEXT NOT NULL DEFAULT '';
ALTER TABLE native_creator_plans ADD COLUMN youtube_api_key TEXT NOT NULL DEFAULT '';
ALTER TABLE native_creator_plans ADD COLUMN feishu_webhook_url TEXT NOT NULL DEFAULT '';
ALTER TABLE native_creator_plans ADD COLUMN webhook_token TEXT NOT NULL DEFAULT '';
ALTER TABLE native_creator_plans ADD COLUMN email_template TEXT NOT NULL DEFAULT '';
ALTER TABLE native_creator_plans ADD COLUMN wechat_template TEXT NOT NULL DEFAULT '';
ALTER TABLE native_creator_plans ADD COLUMN last_discovery_at TEXT;

ALTER TABLE native_creator_members ADD COLUMN outreach_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE native_creator_members ADD COLUMN last_outreach_at TEXT;
ALTER TABLE native_creator_members ADD COLUMN feishu_notified_at TEXT;

CREATE INDEX IF NOT EXISTS native_creator_autopilot_queue
  ON native_creator_members(plan_id, channel, stopped, stage, follow_up);
INSERT OR REPLACE INTO runtime_metadata (key,value,updated_at) VALUES ('core_schema_version','0099',CURRENT_TIMESTAMP);
