-- Per-call API usage log. The sidecar appends rows after each cloud call;
-- the renderer aggregates via /system/usage. We persist (instead of keeping
-- usage in-memory) so totals survive sidecar restarts and the user can see
-- "spent today" across sessions.
CREATE TABLE IF NOT EXISTS api_usage (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ts              TEXT NOT NULL,             -- ISO-8601 timestamp
  provider        TEXT NOT NULL,             -- 'gemini' | 'fal' | 'openai'
  model           TEXT NOT NULL,             -- 'gemini-2.5-flash' | 'gemini-embedding-001' | …
  operation       TEXT NOT NULL,             -- 'vision' | 'embed' | 'generate'
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  image_count     INTEGER NOT NULL DEFAULT 0,
  cost_usd        REAL NOT NULL DEFAULT 0,
  project_id      TEXT,                      -- nullable for non-project ops (e.g. text search)
  request_id      TEXT
);

CREATE INDEX IF NOT EXISTS api_usage_ts_idx ON api_usage(ts);
CREATE INDEX IF NOT EXISTS api_usage_provider_idx ON api_usage(provider);
