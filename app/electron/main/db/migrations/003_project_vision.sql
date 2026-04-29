-- Project-level creative direction text. Threaded into the cluster→prompt
-- synthesis call so suggestions stay aligned with what the user is trying to
-- build. Free-form text — no schema enforcement on shape.
ALTER TABLE projects ADD COLUMN vision TEXT;
