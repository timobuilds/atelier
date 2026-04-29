-- Adds the VLM-generated short title (3–6 words) used as the primary label in
-- the Gallery's list view. Null until analysis runs; existing rows keep their
-- description and gain a display_name only on re-analysis.
ALTER TABLE images ADD COLUMN display_name TEXT;
