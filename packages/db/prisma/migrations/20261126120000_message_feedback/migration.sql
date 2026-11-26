-- Quality verdicts on bot messages, kept apart from emoji reactions: a reaction is a
-- conversation turn, this is audit evidence read long after it. Additive and new, so
-- nothing running reads it yet and the previous release is unaffected.
BEGIN;
CREATE TABLE message_feedback (
  id TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  "threadId" TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  "messageId" TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  "botId" TEXT,
  "userId" TEXT NOT NULL,
  sentiment TEXT NOT NULL,
  reasons TEXT[] NOT NULL DEFAULT '{}',
  note TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  UNIQUE ("messageId", "userId")
);
CREATE INDEX message_feedback_review_idx ON message_feedback("spaceId", sentiment, "createdAt");
CREATE INDEX message_feedback_bot_idx ON message_feedback("botId", "createdAt");
ALTER TABLE message_feedback ENABLE ROW LEVEL SECURITY;
CREATE POLICY message_feedback_tenant ON message_feedback USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '')
  AND "userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY message_feedback_system ON message_feedback USING (current_setting('app.rls_bypass', true) = 'on');
GRANT SELECT, INSERT, UPDATE, DELETE ON message_feedback TO rakazo_app;
COMMIT;
