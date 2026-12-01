-- 20261021121600_add_guidebook_topics created this table, but the later
-- 20261130000000_drop_legacy_features migration omitted it. Drop it here so
-- every environment converges on the auth + design-system schema. Existing
-- migration files remain immutable.
DROP TABLE IF EXISTS "GuidebookTopic";
