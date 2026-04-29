import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";

import type { Image, IngestEvent, IngestSession } from "@shared/contract";

import type { DB } from "./db";
import type { Library } from "./library";
import type { Sidecar } from "./sidecar";

interface AnalyzeResponse {
  imageHash: string;
  description: string;
  displayName: string | null;
  concepts: import("@shared/contract").Concept[];
  embeddingId: string | null;
}

export type IngestEventEmitter = (event: IngestEvent) => void;

export class IngestController {
  constructor(
    private readonly library: Library,
    private readonly db: DB,
    private readonly sidecar: Sidecar,
    private readonly emit: IngestEventEmitter,
  ) {}

  /** Resolves once the ingest session is queued (started); the rest streams via events. */
  async start(paths: string[], projectId: string): Promise<IngestSession> {
    const candidates = await this.expandToImageFiles(paths);
    const sessionId = randomUUID();

    this.emit({ type: "started", sessionId, totalCount: candidates.length });

    void this.run(sessionId, candidates, projectId);
    return { sessionId, totalCount: candidates.length };
  }

  private async expandToImageFiles(paths: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const p of paths) {
      try {
        const stat = await fs.stat(p);
        if (stat.isDirectory()) {
          const found = await this.library.listImagesIn(p);
          out.push(...found);
        } else if (stat.isFile()) {
          out.push(p);
        }
      } catch {
        // skip unreadable paths
      }
    }
    return out;
  }

  private async run(sessionId: string, paths: string[], projectId: string): Promise<void> {
    let completed = 0;
    let errored = 0;

    for (let i = 0; i < paths.length; i++) {
      const sourcePath = paths[i];
      this.emit({
        type: "progress",
        sessionId,
        index: i,
        total: paths.length,
        path: sourcePath,
      });

      try {
        const meta = await this.library.ingest(sourcePath);

        let analyze: AnalyzeResponse | null = null;
        try {
          analyze = await this.sidecar.fetchJson<AnalyzeResponse>("/ingest/analyze", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              imageHash: meta.hash,
              imagePath: meta.imagePath,
              projectId,
            }),
          });
        } catch (err) {
          console.warn(`[ingest] analyze failed for ${meta.hash}: ${String(err)}`);
        }

        const persisted: Image = this.db.upsertImage({
          hash: meta.hash,
          projectId,
          path: meta.imagePath,
          ext: meta.ext,
          width: meta.width,
          height: meta.height,
          bytes: meta.bytes,
          source: "ingested",
          exif: meta.exif,
          description: analyze?.description ?? null,
          displayName: analyze?.displayName ?? null,
          concepts: analyze?.concepts ?? null,
        });

        this.emit({ type: "image-complete", sessionId, image: persisted });
        completed++;
      } catch (err) {
        errored++;
        this.emit({
          type: "error",
          sessionId,
          path: sourcePath,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.emit({
      type: "complete",
      sessionId,
      completedCount: completed,
      errorCount: errored,
    });
  }
}
