-- Follow-up consent is scoped to one conversation. Message IDs, not timestamps,
-- distinguish a delayed acknowledgment from a newer reply.
ALTER TABLE native_support_hub_conversations ADD COLUMN notify_email TEXT;
ALTER TABLE native_support_hub_conversations ADD COLUMN notify_until TEXT;
ALTER TABLE native_support_hub_conversations ADD COLUMN notify_locale TEXT;
ALTER TABLE native_support_hub_conversations ADD COLUMN last_agent_id TEXT;
ALTER TABLE native_support_hub_conversations ADD COLUMN visitor_read_id TEXT;
ALTER TABLE native_support_hub_conversations ADD COLUMN visitor_seen_at TEXT;
CREATE INDEX IF NOT EXISTS idx_support_mail_recipient ON native_email_outbox(recipient,created_at)
 WHERE message_type='SUPPORT_REPLY';

CREATE TRIGGER support_agent_reply AFTER INSERT ON native_support_hub_messages
WHEN NEW.sender='agent'
BEGIN
 UPDATE native_support_hub_conversations SET status='agent',last_agent_id=NEW.id
 WHERE id=NEW.conversation_id;
END;

-- Reschedule the burst on each new reply. Revocation and read receipts
-- cancel pending sends (including retries) in the same transaction.
CREATE TRIGGER support_notify AFTER UPDATE OF last_agent_id,notify_email,visitor_read_id
ON native_support_hub_conversations
BEGIN
 UPDATE native_email_outbox SET status='CANCELLED', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE dedupe_key='support:'||OLD.last_agent_id AND status IN ('PENDING','RETRY');

 INSERT INTO native_email_outbox
 (id,dedupe_key,message_type,recipient,subject,text_body,html_body,status,attempt_count,next_attempt_at,created_at,updated_at)
 SELECT 'support_'||lower(hex(randomblob(16))),'support:'||NEW.last_agent_id,'SUPPORT_REPLY',NEW.notify_email,
 CASE WHEN NEW.notify_locale LIKE 'zh%' THEN '客服有新回复' ELSE 'New support reply' END,
 CASE WHEN NEW.notify_locale LIKE 'zh%' THEN '客服已回复你的咨询。请在原设备浏览器打开网站的客服窗口查看。请勿通过邮件发送密码或激活码。'
 ELSE 'Support replied. Open the chat on the website in your original browser to read it. Never email passwords or activation codes.' END,
 CASE WHEN NEW.notify_locale LIKE 'zh%' THEN '<p>客服已回复你的咨询。请在原设备浏览器打开网站的客服窗口查看。</p><p>请勿通过邮件发送密码或激活码。</p>'
 ELSE '<p>Support replied. Open the chat on the website in your original browser to read it.</p><p>Never email passwords or activation codes.</p>' END,
 'PENDING',0,strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 minutes'),strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE NEW.notify_email IS NOT NULL AND julianday(NEW.notify_until)>julianday('now')
 AND NEW.last_agent_id IS NOT NULL AND NEW.last_agent_id IS NOT NEW.visitor_read_id
 AND EXISTS (SELECT 1 FROM native_support_hub_messages WHERE id=NEW.last_agent_id AND julianday(created_at)>julianday('now','-1 day'))
 AND (SELECT COUNT(*) FROM native_email_outbox WHERE message_type='SUPPORT_REPLY'
 AND recipient=NEW.notify_email AND status!='CANCELLED' AND julianday(created_at)>julianday('now','-1 day'))<5
 ON CONFLICT(dedupe_key) DO NOTHING;
END;
INSERT OR REPLACE INTO runtime_metadata(key,value,updated_at) VALUES ('core_schema_version','0096',CURRENT_TIMESTAMP);
