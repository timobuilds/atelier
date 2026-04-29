import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export interface SidecarOptions {
  /** "dev" runs `uv run python -m atelier_sidecar` from sidecar/ in the repo.
   *  "bundled" runs the frozen Python venv shipped inside Resources/sidecar/. */
  mode: "dev" | "bundled";
  /** Repo path for dev mode, or Resources/sidecar/ root for bundled mode. */
  cwd: string;
  /** Bundled mode only: path to the frozen `bin/python`. */
  pythonPath?: string;
  modelsDir: string;
  qdrantDir: string;
  dbPath: string;
  /** Additional env vars merged into the spawn (e.g., API keys from the
   *  macOS keychain — read in main, never crosses into the renderer). */
  extraEnv?: Record<string, string>;
  startupTimeoutMs?: number;
  shutdownGraceMs?: number;
  healthPollIntervalMs?: number;
}

export class Sidecar {
  private proc: ChildProcess | null = null;
  private port: number | null = null;
  private exited = false;

  private readonly mode: "dev" | "bundled";
  private readonly cwd: string;
  private readonly pythonPath: string | null;
  private readonly modelsDir: string;
  private readonly qdrantDir: string;
  private readonly dbPath: string;
  private readonly extraEnv: Record<string, string>;
  private readonly startupTimeoutMs: number;
  private readonly shutdownGraceMs: number;
  private readonly healthPollIntervalMs: number;

  constructor(opts: SidecarOptions) {
    this.mode = opts.mode;
    this.cwd = opts.cwd;
    this.pythonPath = opts.pythonPath ?? null;
    this.modelsDir = opts.modelsDir;
    this.qdrantDir = opts.qdrantDir;
    this.dbPath = opts.dbPath;
    this.extraEnv = opts.extraEnv ?? {};
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 30_000;
    this.shutdownGraceMs = opts.shutdownGraceMs ?? 5_000;
    this.healthPollIntervalMs = opts.healthPollIntervalMs ?? 200;

    if (this.mode === "bundled" && !this.pythonPath) {
      throw new Error("Sidecar bundled mode requires pythonPath");
    }
  }

  async start(): Promise<void> {
    const portFileDir = mkdtempSync(join(tmpdir(), "atelier-"));
    const portFile = join(portFileDir, "sidecar.port");

    const sharedArgs = [
      "-m", "atelier_sidecar",
      "--port-file", portFile,
      "--models-dir", this.modelsDir,
      "--qdrant-dir", this.qdrantDir,
      "--db-path", this.dbPath,
    ];

    let cmd: string;
    let argv: string[];
    if (this.mode === "dev") {
      cmd = "uv";
      argv = ["run", "python", ...sharedArgs];
    } else {
      cmd = this.pythonPath as string;
      argv = sharedArgs;
    }

    const proc = spawn(cmd, argv, {
      cwd: this.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONUNBUFFERED: "1", ...this.extraEnv },
    });
    this.proc = proc;
    this.exited = false;

    proc.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(`[sidecar] ${chunk.toString()}`);
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`[sidecar] ${chunk.toString()}`);
    });
    proc.on("exit", (code, signal) => {
      console.log(`[sidecar] exited code=${code} signal=${signal ?? "none"}`);
      this.exited = true;
      this.proc = null;
      this.port = null;
    });
    proc.on("error", (err) => {
      console.error("[sidecar] spawn error:", err);
    });

    this.port = await this.waitForPortFile(portFile, this.startupTimeoutMs);
    await this.waitForHealth(this.startupTimeoutMs);

    try {
      if (existsSync(portFile)) unlinkSync(portFile);
    } catch {
      // best effort
    }

    console.log(`[sidecar] ready on port ${this.port}`);
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    const port = this.port;
    if (!proc || this.exited) return;

    try {
      if (port) {
        await fetch(`http://127.0.0.1:${port}/shutdown`, { method: "POST" });
      }
    } catch {
      // sidecar may already be exiting; ignore
    }

    if (await this.waitForExit(this.shutdownGraceMs)) {
      this.proc = null;
      this.port = null;
      return;
    }
    proc.kill("SIGTERM");
    if (await this.waitForExit(this.shutdownGraceMs)) {
      this.proc = null;
      this.port = null;
      return;
    }
    proc.kill("SIGKILL");
    this.proc = null;
    this.port = null;
  }

  async fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    if (this.port == null) throw new Error("sidecar not running");
    const res = await fetch(`http://127.0.0.1:${this.port}${path}`, init);
    if (!res.ok) {
      throw new Error(`sidecar ${path} returned ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  }

  /** Stream a Server-Sent Events response. Each yielded item is the parsed
   *  JSON of one event's `data:` block. */
  async *fetchSse<T>(path: string, init?: RequestInit): AsyncGenerator<T, void, unknown> {
    if (this.port == null) throw new Error("sidecar not running");
    const res = await fetch(`http://127.0.0.1:${this.port}${path}`, init);
    if (!res.ok) {
      throw new Error(`sidecar ${path} returned ${res.status} ${res.statusText}`);
    }
    if (!res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const dataLine = block
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        const json = dataLine.slice(5).trim();
        if (!json) continue;
        yield JSON.parse(json) as T;
      }
    }
  }

  isRunning(): boolean {
    return this.proc !== null && !this.exited && this.port !== null;
  }

  private async waitForPortFile(portFile: string, timeoutMs: number): Promise<number> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.exited) {
        throw new Error("sidecar exited before binding a port");
      }
      if (existsSync(portFile)) {
        const content = readFileSync(portFile, "utf-8").trim();
        const port = parseInt(content, 10);
        if (!Number.isNaN(port) && port > 0) return port;
      }
      await wait(this.healthPollIntervalMs);
    }
    throw new Error(`sidecar port file did not appear within ${timeoutMs}ms`);
  }

  private async waitForHealth(timeoutMs: number): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.exited) {
        throw new Error("sidecar exited before /health became ready");
      }
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/health`);
        if (res.ok) return;
      } catch {
        // not ready yet
      }
      await wait(this.healthPollIntervalMs);
    }
    throw new Error(`sidecar /health did not respond within ${timeoutMs}ms`);
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.exited) return true;
      await wait(50);
    }
    return this.exited;
  }
}
