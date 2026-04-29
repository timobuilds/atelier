import { createHash } from "node:crypto";
import {
  existsSync,
  promises as fs,
  mkdirSync,
} from "node:fs";
import { extname, join } from "node:path";

import exifr from "exifr";
import sharp from "sharp";

const SUPPORTED_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".tiff", ".tif", ".avif",
]);

const THUMB_SIZE = 512;
const THUMB_QUALITY = 82;

export interface IngestedImageMeta {
  hash: string;
  ext: string;            // ".jpg", ".png", etc., lowercase
  width: number;
  height: number;
  bytes: number;
  exif: Record<string, unknown> | null;
  imagePath: string;      // abs path under <root>/images/
  thumbnailPath: string;  // abs path under <root>/thumbnails/
  alreadyExisted: boolean;
}

export class Library {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    mkdirSync(this.imagesDir(), { recursive: true });
    mkdirSync(this.thumbnailsDir(), { recursive: true });
  }

  imagesDir(): string {
    return join(this.root, "images");
  }

  thumbnailsDir(): string {
    return join(this.root, "thumbnails");
  }

  imagePath(hash: string, ext: string): string {
    const normalizedExt = ext.startsWith(".") ? ext : `.${ext}`;
    return join(this.imagesDir(), hash.slice(0, 2), `${hash}${normalizedExt}`);
  }

  thumbnailPath(hash: string): string {
    return join(this.thumbnailsDir(), hash.slice(0, 2), `${hash}_${THUMB_SIZE}.jpg`);
  }

  /** Recursively walk a folder; return absolute paths to supported image files. */
  async listImagesIn(folderPath: string): Promise<string[]> {
    const result: string[] = [];
    await this.walk(folderPath, result);
    return result;
  }

  private async walk(dir: string, acc: string[]): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await this.walk(full, acc);
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (SUPPORTED_EXTS.has(ext)) {
          acc.push(full);
        }
      }
    }
  }

  /** Same as ingest() but takes raw bytes — used for generated images. */
  async ingestBuffer(buffer: Buffer, ext = ".png"): Promise<IngestedImageMeta> {
    return this.ingestFromBuffer(buffer, ext);
  }

  /** Copy + hash + thumbnail + EXIF read. Idempotent: rerunning on the same source is cheap. */
  async ingest(sourcePath: string): Promise<IngestedImageMeta> {
    const buffer = await fs.readFile(sourcePath);
    const ext = extname(sourcePath).toLowerCase() || ".jpg";
    return this.ingestFromBuffer(buffer, ext);
  }

  private async ingestFromBuffer(buffer: Buffer, ext: string): Promise<IngestedImageMeta> {
    const hash = createHash("sha256").update(buffer).digest("hex");
    const normalizedExt = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;

    const destImage = this.imagePath(hash, normalizedExt);
    const destThumb = this.thumbnailPath(hash);

    const imageExisted = existsSync(destImage);
    const thumbExisted = existsSync(destThumb);

    if (!imageExisted) {
      await fs.mkdir(join(this.imagesDir(), hash.slice(0, 2)), { recursive: true });
      await fs.writeFile(destImage, buffer);
    }

    let width = 0;
    let height = 0;

    const pipeline = sharp(buffer, { failOn: "none" }).rotate();
    try {
      const meta = await pipeline.metadata();
      width = meta.width ?? 0;
      height = meta.height ?? 0;
    } catch {
      // ignore — width/height stay 0
    }

    if (!thumbExisted) {
      await fs.mkdir(join(this.thumbnailsDir(), hash.slice(0, 2)), { recursive: true });
      await pipeline
        .resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: THUMB_QUALITY, mozjpeg: true })
        .toFile(destThumb);
    }

    const exif = await readExif(buffer);

    return {
      hash,
      ext: normalizedExt,
      width,
      height,
      bytes: buffer.length,
      exif,
      imagePath: destImage,
      thumbnailPath: destThumb,
      alreadyExisted: imageExisted && thumbExisted,
    };
  }
}

/** Best-effort EXIF read — return a plain object suitable for JSON storage,
 *  or null if there's nothing or parsing fails. */
async function readExif(buffer: Buffer): Promise<Record<string, unknown> | null> {
  try {
    const data = await exifr.parse(buffer);
    if (!data || typeof data !== "object") return null;
    // Strip non-serializable values (Date stays as ISO string)
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v instanceof Date) out[k] = v.toISOString();
      else if (v == null) continue;
      else if (typeof v === "object") out[k] = JSON.parse(JSON.stringify(v));
      else out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}
