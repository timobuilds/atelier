import { randomUUID } from "node:crypto";

import type {
  GenerateOptions,
  GenerationEvent,
  GenerationSession,
  Image,
} from "@shared/contract";
import { DEFAULT_GENERATION_MODEL } from "@shared/contract";

import type { DB } from "./db";
import type { Library } from "./library";
import type { Sidecar } from "./sidecar";

interface SidecarAnalyzeResponse {
  imageHash: string;
  description: string;
  displayName: string | null;
  concepts: import("@shared/contract").Concept[];
  embeddingId: string | null;
  usedRealModels: boolean;
}

interface SidecarStepEvent {
  type: "started" | "step" | "image-complete" | "complete" | "error";
  requestId: string;
  currentStep: number;
  totalSteps: number;
  imageBase64: string | null;
  message: string | null;
  elapsedMs: number;
}

export type GenerationEmitter = (event: GenerationEvent) => void;

export class GenerationController {
  constructor(
    private readonly library: Library,
    private readonly db: DB,
    private readonly sidecar: Sidecar,
    private readonly emit: GenerationEmitter,
  ) {}

  async start(
    promptId: string,
    projectId: string,
    options: GenerateOptions,
  ): Promise<GenerationSession> {
    const prompt = this.db.getPrompt(promptId);
    if (!prompt) throw new Error(`prompt ${promptId} not found`);
    if (!prompt.text.trim()) throw new Error("prompt text is empty");

    const requestId = randomUUID();
    void this.run(requestId, prompt.id, prompt.text, projectId, options);
    return { requestId, promptId };
  }

  async cancel(requestId: string): Promise<void> {
    try {
      await this.sidecar.fetchJson(`/cancel/${requestId}`, { method: "POST" });
    } catch {
      // sidecar may have already completed; ignore
    }
  }

  private async run(
    requestId: string,
    promptId: string,
    promptText: string,
    projectId: string,
    options: GenerateOptions,
  ): Promise<void> {
    const seed = options.seed ?? randomSeed();
    const model = options.model ?? DEFAULT_GENERATION_MODEL;
    const height = options.height ?? 1024;
    const width = options.width ?? 1024;
    // Steps left undefined → sidecar uses the engine's per-model default.
    const body: Record<string, unknown> = {
      requestId,
      prompt: promptText,
      model,
      seed,
      height,
      width,
    };
    if (options.steps !== undefined) body.steps = options.steps;

    let outputImageId: string | null = null;

    try {
      for await (const ev of this.sidecar.fetchSse<SidecarStepEvent>("/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })) {
        if (ev.type === "started") {
          this.emit({
            type: "started",
            requestId,
            promptId,
            totalSteps: ev.totalSteps,
          });
        } else if (ev.type === "step") {
          this.emit({
            type: "step",
            requestId,
            promptId,
            currentStep: ev.currentStep,
            totalSteps: ev.totalSteps,
            elapsedMs: ev.elapsedMs,
          });
        } else if (ev.type === "image-complete") {
          if (!ev.imageBase64) continue;
          const image = await this.persistGenerated(
            ev.imageBase64,
            promptId,
            projectId,
          );
          outputImageId = image.id;
          this.emit({
            type: "image-complete",
            requestId,
            promptId,
            image,
            elapsedMs: ev.elapsedMs,
          });
        } else if (ev.type === "complete") {
          this.db.touchPromptUsed(promptId);
          // Persist the run only if we got an image — error paths don't get
          // a row, since you can't re-run or rate a failure.
          if (outputImageId) {
            try {
              this.db.insertGenRun({
                promptId,
                model,
                seed,
                params: {
                  steps: typeof options.steps === "number" ? options.steps : undefined,
                  height,
                  width,
                },
                outputImageId,
                costUsd: MODEL_COST_USD[model] ?? 0,
              });
            } catch (err) {
              console.warn(`[generate] insertGenRun failed: ${String(err)}`);
            }
          }
          this.emit({
            type: "complete",
            requestId,
            promptId,
            elapsedMs: ev.elapsedMs,
          });
        } else if (ev.type === "error") {
          this.emit({
            type: "error",
            requestId,
            promptId,
            message: ev.message ?? "generation failed",
          });
        }
      }
    } catch (err) {
      this.emit({
        type: "error",
        requestId,
        promptId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async persistGenerated(
    base64: string,
    promptId: string,
    projectId: string,
  ): Promise<Image> {
    const buffer = Buffer.from(base64, "base64");
    const meta = await this.library.ingestBuffer(buffer, ".png");

    // Run analysis on the generated image too — same pipeline as ingest, so
    // the new image gets a description, concepts, and an embedding.
    let analysis: SidecarAnalyzeResponse | null = null;
    try {
      analysis = await this.sidecar.fetchJson<SidecarAnalyzeResponse>(
        "/ingest/analyze",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            imageHash: meta.hash,
            imagePath: meta.imagePath,
            projectId,
          }),
        },
      );
    } catch (err) {
      console.warn(`[generate] analyze failed for ${meta.hash}: ${String(err)}`);
    }

    const image = this.db.upsertImage({
      hash: meta.hash,
      projectId,
      path: meta.imagePath,
      ext: meta.ext,
      width: meta.width,
      height: meta.height,
      bytes: meta.bytes,
      source: "generated",
      exif: meta.exif,
      description: analysis?.description ?? null,
      displayName: analysis?.displayName ?? null,
      concepts: analysis?.concepts ?? null,
      generatedFromPromptId: promptId,
    });
    return image;
  }
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

// Mirrors sidecar/atelier_sidecar/usage.py FLAT_PER_IMAGE_USD. Keep in sync.
const MODEL_COST_USD: Record<string, number> = {
  "fal-flux-schnell": 0.003,
  "fal-flux-dev": 0.025,
  "fal-flux-pro": 0.055,
  "openai-gpt-image-2": 0.040,
};
