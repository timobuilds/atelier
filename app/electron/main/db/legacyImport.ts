import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";

import type { Image, Project } from "@shared/contract";

import type { DB } from "./index";

interface LegacyManifestData {
  version: number;
  projects: Record<string, Project>;
  images: Record<string, Image>;
}

/** One-shot Phase 1 → Phase 2 migration: read library/manifest.json, fill SQLite,
 *  rename the manifest aside. Idempotent — if no manifest.json, no-op.
 */
export function importLegacyManifest(db: DB, libraryRoot: string): { imported: number } {
  const path = join(libraryRoot, "manifest.json");
  if (!existsSync(path)) return { imported: 0 };

  let parsed: LegacyManifestData;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err) {
    console.warn(`[db] could not parse legacy manifest, leaving in place: ${String(err)}`);
    return { imported: 0 };
  }

  // Already imported? Skip without renaming again.
  const existingProjects = db.listProjects();
  const haveOnlyDefault =
    existingProjects.length === 1 && existingProjects[0].id === "default";
  if (!haveOnlyDefault && existingProjects.length > 0) {
    // mark legacy as imported by renaming
    safeRename(path);
    return { imported: 0 };
  }

  let imported = 0;
  for (const image of Object.values(parsed.images ?? {})) {
    const ext = extractExt(image.path);
    db.upsertImage({
      hash: image.hash,
      projectId: image.projectId,
      path: image.path,
      ext,
      width: image.width,
      height: image.height,
      bytes: image.bytes,
      source: image.source,
      exif: null,
      description: image.description ?? null,
      concepts: image.concepts ?? null,
      generatedFromPromptId: image.generatedFromPromptId ?? null,
    });
    if (image.userRating != null || image.userNotes != null || image.userTags?.length) {
      db.updateImageMeta(image.id, {
        userRating: image.userRating ?? null,
        userNotes: image.userNotes ?? null,
        userTags: image.userTags ?? [],
      });
    }
    imported++;
  }

  safeRename(path);
  console.log(`[db] imported ${imported} images from legacy manifest`);
  return { imported };
}

function extractExt(p: string): string {
  const m = /\.[a-z0-9]+$/i.exec(p);
  return m ? m[0].toLowerCase() : ".jpg";
}

function safeRename(path: string): void {
  try {
    renameSync(path, `${path}.imported.bak`);
  } catch {
    // already renamed or removed; ignore
  }
}
