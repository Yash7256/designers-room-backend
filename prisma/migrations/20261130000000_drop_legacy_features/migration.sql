-- Reduce the schema to Google OAuth login/refresh/logout, user profiles and
-- audit log cleanup. These tables may not exist in every environment, hence
-- IF EXISTS so the migration remains safe on older databases.
DROP TABLE IF EXISTS "TopicDocument";
DROP TABLE IF EXISTS "TopicProgress";
DROP TABLE IF EXISTS "Topic";
DROP TABLE IF EXISTS "Checkpoint";
DROP TABLE IF EXISTS "Stage";
DROP TABLE IF EXISTS "Roadmap";
DROP TABLE IF EXISTS "WaitlistEntry";
DROP TABLE IF EXISTS "Grade";
DROP TABLE IF EXISTS "XpLedger";
DROP TABLE IF EXISTS "WeeklyScore";
DROP TABLE IF EXISTS "Attempt";
DROP TABLE IF EXISTS "Challenge";
DROP TABLE IF EXISTS "Rubric";
DROP TABLE IF EXISTS "Week";
DROP TABLE IF EXISTS "UserBadge";
DROP TABLE IF EXISTS "Badge";
DROP TABLE IF EXISTS "UserStreak";

DROP TYPE IF EXISTS "WeekStatus";
DROP TYPE IF EXISTS "ChallengeType";
DROP TYPE IF EXISTS "ChallengeStatus";
DROP TYPE IF EXISTS "AttemptStatus";
DROP TYPE IF EXISTS "GradeMethod";

-- Keep "Role": it is used by User and the admin pinning guard.
