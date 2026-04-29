import { existsSync, promises as fs } from "node:fs";
import { join } from "node:path";

export interface SessionState {
  activeProjectId: string;
  view:
    | "projects"
    | "graph"
    | "gallery"
    | "prompts"
    | "project-settings"
    | "settings";
  selectedImageId: string | null;
}

const DEFAULTS: SessionState = {
  activeProjectId: "default",
  view: "projects",
  selectedImageId: null,
};

const FILENAME = "session.json";

/** Tiny JSON-on-disk persistence for ephemeral UI state — last view, last
 *  project, last selection. Loaded synchronously at startup, written on update.
 */
export class Session {
  private state: SessionState;
  private readonly path: string;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(path: string, state: SessionState) {
    this.path = path;
    this.state = state;
  }

  static async open(userDataDir: string): Promise<Session> {
    const path = join(userDataDir, FILENAME);
    if (!existsSync(path)) {
      const session = new Session(path, { ...DEFAULTS });
      await session.flush();
      return session;
    }
    try {
      const raw = await fs.readFile(path, "utf-8");
      const parsed = JSON.parse(raw) as Partial<SessionState>;
      return new Session(path, { ...DEFAULTS, ...parsed });
    } catch {
      return new Session(path, { ...DEFAULTS });
    }
  }

  get(): SessionState {
    return { ...this.state };
  }

  set(patch: Partial<SessionState>): SessionState {
    this.state = { ...this.state, ...patch };
    this.writeQueue = this.writeQueue.then(() => this.flush()).catch(() => {});
    return { ...this.state };
  }

  private async flush(): Promise<void> {
    const tmp = `${this.path}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.state, null, 2));
    await fs.rename(tmp, this.path);
  }
}
