-- Enable Daily Review routine for all existing bots
-- This migration creates daily-review routines for bots that don't have one yet

-- Insert daily-review routines for all non-archived bots that don't already have one
INSERT INTO "routines" (
    "id",
    "spaceId",
    "userId",
    "botId",
    "name",
    "prompt",
    "crons",
    "timezone",
    "active",
    "builtinKind",
    "createdAt",
    "updatedAt",
    "nextRunAt"
)
SELECT
    'daily-review-' || b.id || '-' || substring(md5(random()::text), 1, 8),
    b."spaceId",
    s."createdByUserId",
    b.id,
    'Daily review',
    '',  -- Prompt will be loaded from BUILTIN_ROUTINES
    ARRAY['0 18 * * *'],  -- Every day at 18:00
    COALESCE(u.timezone, 'UTC'),
    true,
    'daily-review',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP,
    -- Calculate next run at 18:00 today or tomorrow if already past 18:00
    CASE
        WHEN EXTRACT(HOUR FROM (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(u.timezone, 'UTC'))) >= 18
        THEN (CURRENT_DATE + INTERVAL '1 day' + INTERVAL '18 hours') AT TIME ZONE COALESCE(u.timezone, 'UTC')
        ELSE (CURRENT_DATE + INTERVAL '18 hours') AT TIME ZONE COALESCE(u.timezone, 'UTC')
    END
FROM "bots" b
INNER JOIN "spaces" s ON b."spaceId" = s.id
LEFT JOIN "user" u ON s."createdByUserId" = u.id
WHERE b."archivedAt" IS NULL  -- Only for non-archived bots
AND NOT EXISTS (
    -- Check if this bot already has a daily-review routine
    SELECT 1 FROM "routines" r
    WHERE r."botId" = b.id
    AND r."builtinKind" = 'daily-review'
);
