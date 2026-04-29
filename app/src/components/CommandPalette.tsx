import { useEffect, useMemo, useRef, useState } from "react";

import { useAtelier } from "../state/store";

type Command = {
  id: string;
  label: string;
  group: string;
  hint?: string;
  keywords?: string;
  run: () => void;
};

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const view = useAtelier((s) => s.view);
  const setView = useAtelier((s) => s.setView);
  const projects = useAtelier((s) => s.projects);
  const activeProjectId = useAtelier((s) => s.activeProjectId);
  const switchProject = useAtelier((s) => s.switchProject);
  const createPrompt = useAtelier((s) => s.createPrompt);
  const selectPrompt = useAtelier((s) => s.selectPrompt);
  const refreshGraphLayout = useAtelier((s) => s.refreshGraphLayout);
  const setGraphScope = useAtelier((s) => s.setGraphScope);
  const pickAndIngestFolder = useAtelier((s) => s.pickAndIngestFolder);
  const engines = useAtelier((s) => s.engines);
  const installEngine = useAtelier((s) => s.installEngine);
  const prompts = useAtelier((s) => s.prompts);

  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
      // focus next tick so animation doesn't steal it
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const close = onClose;
    const list: Command[] = [];

    // Views
    list.push(
      {
        id: "view-projects", group: "Views", label: "Projects", hint: "⌘0",
        run: () => { setView("projects"); close(); },
      },
      {
        id: "view-gallery", group: "Views", label: "Gallery", hint: "⌘1",
        run: () => { setView("gallery"); close(); },
      },
      {
        id: "view-graph", group: "Views", label: "Graph (this project)", hint: "⌘2",
        run: () => { void setGraphScope("project"); setView("graph"); close(); },
      },
      {
        id: "view-graph-global", group: "Views", label: "Global graph (all projects)", hint: "⌘⇧G",
        keywords: "all global cross",
        run: () => { void setGraphScope("all"); setView("graph"); close(); },
      },
      {
        id: "view-prompts", group: "Views", label: "Prompts", hint: "⌘3",
        run: () => { setView("prompts"); close(); },
      },
      {
        id: "view-project-settings", group: "Views", label: "Project settings",
        keywords: "vision project config",
        run: () => { setView("project-settings"); close(); },
      },
      {
        id: "view-settings", group: "Views", label: "Settings (app)", hint: "⌘,",
        run: () => { setView("settings"); close(); },
      },
    );

    // Actions
    list.push(
      {
        id: "act-new-prompt", group: "Actions", label: "New prompt", hint: "⌘N",
        run: async () => {
          const p = await createPrompt({ text: "" });
          setView("prompts");
          selectPrompt(p.id);
          close();
        },
      },
      {
        id: "act-open-folder", group: "Actions", label: "Open folder…",
        keywords: "import ingest add images",
        run: () => { void pickAndIngestFolder(); close(); },
      },
      {
        id: "act-recompute-graph", group: "Actions", label: "Recompute graph",
        keywords: "cluster layout refresh",
        run: () => {
          setView("graph");
          void refreshGraphLayout();
          close();
        },
      },
    );

    // Projects
    for (const p of projects) {
      if (p.id === activeProjectId) continue;
      list.push({
        id: `proj-${p.id}`,
        group: "Projects",
        label: `Switch to ${p.name}`,
        keywords: p.name,
        run: () => { void switchProject(p.id); close(); },
      });
    }

    // Engine installs (only if not already installed)
    for (const e of engines) {
      if (e.status === "not_installed" || e.status === "error") {
        list.push({
          id: `eng-${e.id}`,
          group: "Actions",
          label: `Install ${e.name}`,
          keywords: e.id,
          run: () => { void installEngine(e.id); setView("settings"); close(); },
        });
      }
    }

    // Recent prompts
    for (const p of prompts.slice(0, 8)) {
      const text = p.text.trim() || "(empty prompt)";
      list.push({
        id: `prompt-${p.id}`,
        group: "Prompts",
        label: text.length > 80 ? text.slice(0, 80) + "…" : text,
        keywords: p.tags.join(" "),
        run: () => {
          setView("prompts");
          selectPrompt(p.id);
          close();
        },
      });
    }

    return list;
  }, [
    view,
    projects,
    activeProjectId,
    engines,
    prompts,
    setView,
    switchProject,
    createPrompt,
    selectPrompt,
    refreshGraphLayout,
    pickAndIngestFolder,
    installEngine,
    onClose,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => {
      const hay = `${c.label} ${c.group} ${c.keywords ?? ""}`.toLowerCase();
      // simple substring + initials match
      if (hay.includes(q)) return true;
      // match all chars in order (loose fuzzy)
      let i = 0;
      for (const ch of hay) {
        if (ch === q[i]) i++;
        if (i === q.length) return true;
      }
      return false;
    });
  }, [commands, query]);

  useEffect(() => {
    if (cursor >= filtered.length) setCursor(Math.max(0, filtered.length - 1));
  }, [filtered.length, cursor]);

  if (!open) return null;

  function execute(idx: number) {
    const cmd = filtered[idx];
    if (cmd) cmd.run();
  }

  // Group consecutive items with the same group label.
  const items: Array<
    { kind: "header"; group: string } | { kind: "cmd"; cmd: Command; index: number }
  > = [];
  let lastGroup: string | null = null;
  filtered.forEach((cmd, i) => {
    if (cmd.group !== lastGroup) {
      items.push({ kind: "header", group: cmd.group });
      lastGroup = cmd.group;
    }
    items.push({ kind: "cmd", cmd, index: i });
  });

  return (
    <div
      className="fixed inset-0 z-[200] flex items-start justify-center pt-[15vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="absolute inset-0 bg-scrim backdrop-blur-sm" />
      <div
        role="dialog"
        aria-label="Command palette"
        className="relative w-full max-w-xl rounded-lg border border-border
                   bg-bg-elevated shadow-2xl flex flex-col overflow-hidden
                   animate-[toast-in_140ms_ease-out]"
      >
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              setCursor((c) => Math.min(filtered.length - 1, c + 1));
              e.preventDefault();
            } else if (e.key === "ArrowUp") {
              setCursor((c) => Math.max(0, c - 1));
              e.preventDefault();
            } else if (e.key === "Enter") {
              execute(cursor);
              e.preventDefault();
            }
          }}
          placeholder="Type a command…"
          className="selectable w-full bg-transparent border-b border-border
                     px-4 py-3 text-sm text-fg placeholder:text-fg-tertiary
                     focus:outline-none"
        />

        <div className="max-h-[50vh] overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-xs text-fg-tertiary text-center">
              No matches.
            </div>
          ) : (
            items.map((it, i) =>
              it.kind === "header" ? (
                <div
                  key={`h-${i}-${it.group}`}
                  className="px-4 pt-2 pb-1 text-[10px] uppercase tracking-wide text-fg-tertiary"
                >
                  {it.group}
                </div>
              ) : (
                <button
                  key={it.cmd.id}
                  type="button"
                  onMouseEnter={() => setCursor(it.index)}
                  onClick={() => execute(it.index)}
                  className={[
                    "w-full flex items-center gap-3 px-4 py-1.5 text-left text-xs",
                    "transition",
                    cursor === it.index ? "bg-surface-active text-fg" : "text-fg-secondary hover:bg-surface-hover",
                  ].join(" ")}
                >
                  <span className="flex-1 truncate">{it.cmd.label}</span>
                  {it.cmd.hint && (
                    <span className="text-fg-tertiary text-[10px] font-mono shrink-0">
                      {it.cmd.hint}
                    </span>
                  )}
                </button>
              ),
            )
          )}
        </div>
      </div>
    </div>
  );
}
