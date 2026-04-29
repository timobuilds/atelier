-- One row per generation. Lets a single prompt accumulate a sortable
-- history of runs across models/seeds/params. The output_image_id links
-- to the row in `images` (already created by GenerationController) so
-- thumbnails come straight off the existing atelier:// protocol.
CREATE TABLE IF NOT EXISTS gen_runs (
  id              TEXT PRIMARY KEY,
  prompt_id       TEXT NOT NULL,
  model           TEXT NOT NULL,                 -- e.g. 'fal-flux-schnell'
  seed            INTEGER NOT NULL,
  params_json     TEXT NOT NULL DEFAULT '{}',    -- {steps, height, width, ...}
  output_image_id TEXT,                          -- nullable on error rows
  cost_usd        REAL NOT NULL DEFAULT 0,
  rating          INTEGER,                       -- 0..5, NULL = unrated
  created_at      TEXT NOT NULL,
  FOREIGN KEY (prompt_id)       REFERENCES prompts(id) ON DELETE CASCADE,
  FOREIGN KEY (output_image_id) REFERENCES images(id)  ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS gen_runs_prompt_idx ON gen_runs(prompt_id);
CREATE INDEX IF NOT EXISTS gen_runs_created_idx ON gen_runs(created_at);

-- Lineage between prompts so the Prompt detail can show a 'Forked from →'
-- backlink. NULL = original (not a fork).
ALTER TABLE prompts ADD COLUMN forked_from_prompt_id TEXT REFERENCES prompts(id) ON DELETE SET NULL;
