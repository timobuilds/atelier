import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import BetterSqlite3, { type Database as Sqlite3Database } from "better-sqlite3";

import type { Concept, GenRun, Image, ImageSource, Project, ProjectSummary, Prompt } from "@shared/contract";

import { runMigrations } from "./migrations";

interface ImageRow {
  id: string;
  project_id: string;
  path: string;
  hash: string;
  ext: string;
  width: number;
  height: number;
  bytes: number;
  source: ImageSource;
  exif: string | null;
  description: string | null;
  display_name: string | null;
  concepts: string | null;
  generated_from_prompt_id: string | null;
  user_rating: number | null;
  user_notes: string | null;
  user_tags: string;
  created_at: string;
  updated_at: string;
}

interface ProjectRow {
  id: string;
  name: string;
  created_at: string;
  vision: string | null;
}

export interface ListImagesOptions {
  sort?: "newest" | "oldest" | "rating-desc";
  source?: ImageSource | "all";
  minRating?: number;
  tag?: string;
}

export interface NewImageRecord {
  hash: string;                   // becomes the row id
  projectId: string;
  path: string;
  ext: string;
  width: number;
  height: number;
  bytes: number;
  source: ImageSource;
  exif?: Record<string, unknown> | null;
  description?: string | null;
  displayName?: string | null;
  concepts?: Concept[] | null;
  generatedFromPromptId?: string | null;
}

export interface ImageMetaPatch {
  userRating?: number | null;
  userNotes?: string | null;
  userTags?: string[];
  description?: string | null;
  displayName?: string | null;
  concepts?: Concept[] | null;
}

export class DB {
  private readonly raw: Sqlite3Database;
  private readonly statements: ReturnType<typeof prepareStatements>;

  static open(dbPath: string): DB {
    const fresh = !existsSync(dbPath);
    const raw = new BetterSqlite3(dbPath);
    raw.pragma("journal_mode = WAL");
    raw.pragma("foreign_keys = ON");

    runMigrations(raw, dbPath, { fresh });

    if (fresh) console.log(`[db] created at ${dbPath}`);
    return new DB(raw);
  }

  private constructor(raw: Sqlite3Database) {
    this.raw = raw;
    this.statements = prepareStatements(raw);
  }

  close(): void {
    this.raw.close();
  }

  // --- projects ---

  listProjects(): Project[] {
    return (this.statements.listProjects.all() as ProjectRow[]).map(rowToProject);
  }

  listProjectSummaries(): ProjectSummary[] {
    type SummaryRow = ProjectRow & { image_count: number; last_image_at: string | null };
    const rows = this.statements.listProjectSummaries.all() as SummaryRow[];
    if (rows.length === 0) return [];

    // One ranked-images query gives us up to 3 most-recent hashes per project.
    const coverRows = this.statements.listProjectCoverHashes.all() as Array<{
      project_id: string;
      hash: string;
    }>;
    const coversByProject = new Map<string, string[]>();
    for (const r of coverRows) {
      const list = coversByProject.get(r.project_id) ?? [];
      if (list.length < 3) list.push(r.hash);
      coversByProject.set(r.project_id, list);
    }

    return rows.map((r) => ({
      ...rowToProject(r),
      imageCount: r.image_count,
      lastImageAt: r.last_image_at,
      coverHashes: coversByProject.get(r.id) ?? [],
    }));
  }

  getProject(id: string): Project | null {
    const row = this.statements.getProject.get(id) as ProjectRow | undefined;
    return row ? rowToProject(row) : null;
  }

  createProject(name: string): Project {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.statements.insertProject.run(id, name, createdAt);
    return { id, name, createdAt };
  }

  renameProject(id: string, name: string): Project | null {
    this.statements.renameProject.run(name, id);
    return this.getProject(id);
  }

  updateProject(id: string, patch: { name?: string; vision?: string | null }): Project | null {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.name !== undefined) {
      sets.push("name = ?");
      params.push(patch.name);
    }
    if (patch.vision !== undefined) {
      sets.push("vision = ?");
      params.push(patch.vision);
    }
    if (sets.length === 0) return this.getProject(id);
    params.push(id);
    this.raw.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    return this.getProject(id);
  }

  deleteProject(id: string): void {
    // Cascade deletes images/prompts/clusters via FK.
    this.statements.deleteProject.run(id);
  }

  // --- images ---

  listImages(projectId: string, opts: ListImagesOptions = {}): Image[] {
    const sort = opts.sort ?? "newest";
    const sourceFilter = opts.source && opts.source !== "all" ? opts.source : null;
    const minRating = opts.minRating ?? null;
    const tag = opts.tag ?? null;

    const orderBy =
      sort === "oldest" ? "created_at ASC" :
      sort === "rating-desc" ? "user_rating DESC NULLS LAST, created_at DESC" :
      "created_at DESC";

    const clauses: string[] = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (sourceFilter) {
      clauses.push("source = ?");
      params.push(sourceFilter);
    }
    if (minRating != null) {
      clauses.push("user_rating IS NOT NULL AND user_rating >= ?");
      params.push(minRating);
    }
    if (tag) {
      // simple JSON-array contains check via LIKE, escaped
      clauses.push("user_tags LIKE ?");
      params.push(`%${JSON.stringify(tag).slice(1, -1)}%`);
    }

    const sql = `SELECT * FROM images WHERE ${clauses.join(" AND ")} ORDER BY ${orderBy}`;
    const rows = this.raw.prepare(sql).all(...params) as ImageRow[];
    return rows.map(rowToImage);
  }

  getImage(id: string): Image | null {
    const row = this.statements.getImage.get(id) as ImageRow | undefined;
    return row ? rowToImage(row) : null;
  }

  /** Insert if new, else refresh refreshable fields and bump updated_at.
   *  User-set fields (rating, notes, tags) are preserved on update. */
  upsertImage(record: NewImageRecord): Image {
    const now = new Date().toISOString();
    const existing = this.statements.getImage.get(record.hash) as ImageRow | undefined;

    if (existing) {
      this.statements.updateImageRefreshable.run(
        record.projectId,
        record.path,
        record.ext,
        record.width || existing.width,
        record.height || existing.height,
        record.bytes || existing.bytes,
        jsonOrNull(record.exif),
        record.description ?? existing.description,
        record.displayName ?? existing.display_name,
        jsonOrNull(record.concepts),
        now,
        record.hash,
      );
    } else {
      this.statements.insertImage.run(
        record.hash,
        record.projectId,
        record.path,
        record.hash,
        record.ext,
        record.width,
        record.height,
        record.bytes,
        record.source,
        jsonOrNull(record.exif),
        record.description ?? null,
        record.displayName ?? null,
        jsonOrNull(record.concepts),
        record.generatedFromPromptId ?? null,
        now,
        now,
      );
    }
    return this.getImage(record.hash)!;
  }

  updateImageMeta(id: string, patch: ImageMetaPatch): Image | null {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.userRating !== undefined) {
      sets.push("user_rating = ?");
      params.push(patch.userRating);
    }
    if (patch.userNotes !== undefined) {
      sets.push("user_notes = ?");
      params.push(patch.userNotes);
    }
    if (patch.userTags !== undefined) {
      sets.push("user_tags = ?");
      params.push(JSON.stringify(patch.userTags));
    }
    if (patch.description !== undefined) {
      sets.push("description = ?");
      params.push(patch.description);
    }
    if (patch.displayName !== undefined) {
      sets.push("display_name = ?");
      params.push(patch.displayName);
    }
    if (patch.concepts !== undefined) {
      sets.push("concepts = ?");
      params.push(jsonOrNull(patch.concepts));
    }
    if (sets.length === 0) return this.getImage(id);

    sets.push("updated_at = ?");
    params.push(new Date().toISOString());
    params.push(id);

    this.raw
      .prepare(`UPDATE images SET ${sets.join(", ")} WHERE id = ?`)
      .run(...params);

    return this.getImage(id);
  }

  deleteImages(ids: string[]): void {
    if (ids.length === 0) return;
    const tx = this.raw.transaction((batch: string[]) => {
      for (const id of batch) this.statements.deleteImage.run(id);
    });
    tx(ids);
  }

  // --- prompts ---

  listPrompts(projectId: string): Prompt[] {
    const rows = this.statements.listPrompts.all(projectId) as PromptRow[];
    return rows.map(rowToPrompt);
  }

  getPrompt(id: string): Prompt | null {
    const row = this.statements.getPrompt.get(id) as PromptRow | undefined;
    return row ? rowToPrompt(row) : null;
  }

  createPrompt(input: NewPromptRecord): Prompt {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.statements.insertPrompt.run(
      id,
      input.projectId,
      input.text,
      input.sourceClusterId ?? null,
      JSON.stringify(input.tags ?? []),
      input.userNotes ?? null,
      now,
    );
    return this.getPrompt(id)!;
  }

  updatePrompt(id: string, patch: PromptPatch): Prompt | null {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.text !== undefined) {
      sets.push("text = ?");
      params.push(patch.text);
    }
    if (patch.tags !== undefined) {
      sets.push("tags = ?");
      params.push(JSON.stringify(patch.tags));
    }
    if (patch.userNotes !== undefined) {
      sets.push("user_notes = ?");
      params.push(patch.userNotes);
    }
    if (patch.sourceClusterId !== undefined) {
      sets.push("source_cluster_id = ?");
      params.push(patch.sourceClusterId);
    }
    if (sets.length === 0) return this.getPrompt(id);
    params.push(id);
    this.raw.prepare(`UPDATE prompts SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    return this.getPrompt(id);
  }

  deletePrompt(id: string): void {
    this.statements.deletePrompt.run(id);
  }

  touchPromptUsed(id: string): void {
    this.statements.touchPromptUsed.run(new Date().toISOString(), id);
  }

  forkPrompt(sourceId: string): Prompt {
    const source = this.getPrompt(sourceId);
    if (!source) throw new Error(`prompt ${sourceId} not found`);
    const id = randomUUID();
    const now = new Date().toISOString();
    this.statements.insertForkedPrompt.run(
      id,
      source.projectId,
      source.text,
      source.sourceClusterId ?? null,
      JSON.stringify(source.tags ?? []),
      source.userNotes ?? null,
      now,
      sourceId,
    );
    return this.getPrompt(id)!;
  }

  // --- generation runs ---

  insertGenRun(run: NewGenRunRecord): GenRun {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.statements.insertGenRun.run(
      id,
      run.promptId,
      run.model,
      run.seed,
      JSON.stringify(run.params ?? {}),
      run.outputImageId ?? null,
      run.costUsd,
      now,
    );
    return this.getGenRun(id)!;
  }

  getGenRun(id: string): GenRun | null {
    const row = this.statements.getGenRun.get(id) as GenRunRow | undefined;
    return row ? rowToGenRun(row) : null;
  }

  listRuns(promptId: string): GenRun[] {
    const rows = this.statements.listRuns.all(promptId) as GenRunRow[];
    return rows.map(rowToGenRun);
  }

  rateRun(runId: string, rating: number | null): void {
    this.statements.rateRun.run(rating, runId);
  }
}

interface GenRunRow {
  id: string;
  prompt_id: string;
  model: string;
  seed: number;
  params_json: string;
  output_image_id: string | null;
  cost_usd: number;
  rating: number | null;
  created_at: string;
}

export interface NewGenRunRecord {
  promptId: string;
  model: string;
  seed: number;
  params?: { steps?: number; height?: number; width?: number };
  outputImageId?: string | null;
  costUsd: number;
}

interface PromptRow {
  id: string;
  project_id: string;
  text: string;
  source_cluster_id: string | null;
  tags: string;
  user_notes: string | null;
  created_at: string;
  last_used_at: string | null;
  forked_from_prompt_id: string | null;
}

export interface NewPromptRecord {
  projectId: string;
  text: string;
  sourceClusterId?: string | null;
  tags?: string[];
  userNotes?: string | null;
}

export interface PromptPatch {
  text?: string;
  tags?: string[];
  userNotes?: string | null;
  sourceClusterId?: string | null;
}

function rowToPrompt(row: PromptRow): Prompt {
  return {
    id: row.id,
    projectId: row.project_id,
    text: row.text,
    sourceClusterId: row.source_cluster_id,
    tags: row.tags ? (JSON.parse(row.tags) as string[]) : [],
    userNotes: row.user_notes,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    forkedFromPromptId: row.forked_from_prompt_id,
  };
}

function rowToGenRun(row: GenRunRow): GenRun {
  let params: { steps?: number; height?: number; width?: number } = {};
  try {
    const parsed = JSON.parse(row.params_json);
    if (parsed && typeof parsed === "object") params = parsed;
  } catch {
    // malformed row — keep defaults
  }
  return {
    id: row.id,
    promptId: row.prompt_id,
    model: row.model,
    seed: row.seed,
    params,
    outputImageId: row.output_image_id,
    costUsd: row.cost_usd,
    rating: row.rating,
    createdAt: row.created_at,
  };
}

function prepareStatements(raw: Sqlite3Database) {
  return {
    listProjects: raw.prepare("SELECT * FROM projects ORDER BY created_at ASC"),
    listProjectSummaries: raw.prepare(`
      SELECT p.id, p.name, p.created_at,
        COUNT(i.id) AS image_count,
        MAX(i.created_at) AS last_image_at
      FROM projects p
      LEFT JOIN images i ON i.project_id = p.id
      GROUP BY p.id, p.name, p.created_at
      ORDER BY p.created_at ASC
    `),
    listProjectCoverHashes: raw.prepare(`
      SELECT project_id, hash
      FROM (
        SELECT project_id, hash, created_at,
          ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at DESC) AS rn
        FROM images
      )
      WHERE rn <= 3
      ORDER BY project_id, rn
    `),
    getProject: raw.prepare("SELECT * FROM projects WHERE id = ?"),
    insertProject: raw.prepare(
      "INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)",
    ),
    renameProject: raw.prepare("UPDATE projects SET name = ? WHERE id = ?"),
    deleteProject: raw.prepare("DELETE FROM projects WHERE id = ?"),

    getImage: raw.prepare("SELECT * FROM images WHERE id = ?"),
    insertImage: raw.prepare(`
      INSERT INTO images (
        id, project_id, path, hash, ext, width, height, bytes, source,
        exif, description, display_name, concepts, generated_from_prompt_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateImageRefreshable: raw.prepare(`
      UPDATE images SET
        project_id = ?,
        path = ?, ext = ?, width = ?, height = ?, bytes = ?,
        exif = COALESCE(?, exif),
        description = ?,
        display_name = ?,
        concepts = COALESCE(?, concepts),
        updated_at = ?
      WHERE id = ?
    `),
    deleteImage: raw.prepare("DELETE FROM images WHERE id = ?"),

    listPrompts: raw.prepare(
      "SELECT * FROM prompts WHERE project_id = ? ORDER BY created_at DESC",
    ),
    getPrompt: raw.prepare("SELECT * FROM prompts WHERE id = ?"),
    insertPrompt: raw.prepare(`
      INSERT INTO prompts (id, project_id, text, source_cluster_id, tags, user_notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    deletePrompt: raw.prepare("DELETE FROM prompts WHERE id = ?"),
    touchPromptUsed: raw.prepare("UPDATE prompts SET last_used_at = ? WHERE id = ?"),
    insertForkedPrompt: raw.prepare(`
      INSERT INTO prompts (
        id, project_id, text, source_cluster_id, tags, user_notes,
        created_at, forked_from_prompt_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),

    insertGenRun: raw.prepare(`
      INSERT INTO gen_runs (
        id, prompt_id, model, seed, params_json, output_image_id, cost_usd, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getGenRun: raw.prepare("SELECT * FROM gen_runs WHERE id = ?"),
    listRuns: raw.prepare(
      "SELECT * FROM gen_runs WHERE prompt_id = ? ORDER BY created_at DESC",
    ),
    rateRun: raw.prepare("UPDATE gen_runs SET rating = ? WHERE id = ?"),
  };
}

function jsonOrNull(v: unknown): string | null {
  if (v == null) return null;
  return JSON.stringify(v);
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    vision: row.vision ?? null,
  };
}

function rowToImage(row: ImageRow): Image {
  return {
    id: row.id,
    projectId: row.project_id,
    path: row.path,
    hash: row.hash,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    source: row.source,
    description: row.description,
    displayName: row.display_name,
    concepts: row.concepts ? (JSON.parse(row.concepts) as Concept[]) : null,
    generatedFromPromptId: row.generated_from_prompt_id,
    userRating: row.user_rating,
    userNotes: row.user_notes,
    userTags: row.user_tags ? (JSON.parse(row.user_tags) as string[]) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
