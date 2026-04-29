-- Phase 2 initial schema. Mirrors the data model in PRODUCT_SPEC.md.
--
-- Convention notes:
-- * IDs are TEXT. Image IDs are the sha256 content hash; everything else is uuid.
-- * Timestamps are ISO 8601 strings (TEXT). SQLite has no native datetime; lex sort works.
-- * JSON-shaped fields (concepts, tags, exif, dominant_concepts, image_ids) are TEXT
--   holding a JSON document. SQLite's JSON1 functions are available if needed later.

CREATE TABLE projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE images (
  id                          TEXT PRIMARY KEY,
  project_id                  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path                        TEXT NOT NULL,
  hash                        TEXT NOT NULL,
  ext                         TEXT NOT NULL,
  width                       INTEGER NOT NULL DEFAULT 0,
  height                      INTEGER NOT NULL DEFAULT 0,
  bytes                       INTEGER NOT NULL DEFAULT 0,
  source                      TEXT NOT NULL CHECK (source IN ('ingested', 'generated')),
  exif                        TEXT,                                        -- JSON
  description                 TEXT,
  concepts                    TEXT,                                        -- JSON: {term, kind}[]
  generated_from_prompt_id    TEXT,
  user_rating                 INTEGER CHECK (user_rating BETWEEN 1 AND 5),
  user_notes                  TEXT,
  user_tags                   TEXT NOT NULL DEFAULT '[]',                  -- JSON: string[]
  created_at                  TEXT NOT NULL,
  updated_at                  TEXT NOT NULL
);

CREATE INDEX idx_images_project_created ON images(project_id, created_at DESC);
CREATE INDEX idx_images_hash            ON images(hash);

CREATE TABLE prompts (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  text                TEXT NOT NULL,
  source_cluster_id   TEXT,
  tags                TEXT NOT NULL DEFAULT '[]',                          -- JSON: string[]
  user_notes          TEXT,
  created_at          TEXT NOT NULL,
  last_used_at        TEXT
);

CREATE INDEX idx_prompts_project_created ON prompts(project_id, created_at DESC);

CREATE TABLE clusters (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  dominant_concepts   TEXT NOT NULL DEFAULT '[]',                          -- JSON: {term, kind}[]
  image_ids           TEXT NOT NULL DEFAULT '[]',                          -- JSON: string[]
  centroid_embedding  TEXT,                                                -- JSON: number[] (deferred)
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE INDEX idx_clusters_project ON clusters(project_id);

-- Seed the default project so the app has a live project on first run.
INSERT INTO projects (id, name, created_at)
VALUES ('default', 'Default project', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
