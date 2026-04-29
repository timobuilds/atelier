import { useEffect, useState, type CSSProperties } from "react";

import type { Project, UsageResponse } from "@shared/contract";
import { useAtelier, type ViewName } from "../state/store";

const dragRegion: CSSProperties = { WebkitAppRegion: "drag" } as CSSProperties;
const noDragRegion: CSSProperties = { WebkitAppRegion: "no-drag" } as CSSProperties;

interface NavItem {
  id: ViewName;
  label: string;
  shortcut: string;
}

const HOME: NavItem = { id: "projects", label: "Projects", shortcut: "⌘0" };
const PROJECT_NAV: NavItem[] = [
  { id: "gallery", label: "Gallery", shortcut: "⌘1" },
  { id: "graph", label: "Graph", shortcut: "⌘2" },
  { id: "prompts", label: "Prompts", shortcut: "⌘3" },
  { id: "project-settings", label: "Settings", shortcut: "" },
];
const APP_NAV: NavItem = { id: "settings", label: "Settings", shortcut: "⌘," };

export function Sidebar() {
  const view = useAtelier((s) => s.view);
  const setView = useAtelier((s) => s.setView);
  const ingest = useAtelier((s) => s.ingest);
  const projects = useAtelier((s) => s.projects);
  const activeProjectId = useAtelier((s) => s.activeProjectId);
  const switchProject = useAtelier((s) => s.switchProject);
  const createProject = useAtelier((s) => s.createProject);
  const renameProject = useAtelier((s) => s.renameProject);
  const deleteProject = useAtelier((s) => s.deleteProject);
  const pushToast = useAtelier((s) => s.pushToast);
  const setGraphScope = useAtelier((s) => s.setGraphScope);
  const graphScope = useAtelier((s) => s.graphScope);

  const [creating, setCreating] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);

  async function onCreateProject(name: string) {
    setCreating(false);
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await createProject(trimmed);
      // createProject already switches to the new project; land in Settings
      // so the user fills in the project's vision before dropping references.
      setView("project-settings");
    } catch (err) {
      pushToast("error", `Couldn't create project: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function onRename(id: string, name: string) {
    setRenamingId(null);
    const trimmed = name.trim();
    const existing = projects.find((p) => p.id === id);
    if (!trimmed || !existing || trimmed === existing.name) return;
    try { await renameProject(id, trimmed); }
    catch (err) { pushToast("error", `Rename failed: ${err instanceof Error ? err.message : String(err)}`); }
  }

  async function onDelete(p: Project) {
    if (!confirm(`Delete '${p.name}'? Images, prompts, and embeddings for this project will be removed.`)) return;
    try { await deleteProject(p.id); }
    catch (err) { pushToast("error", `Delete failed: ${err instanceof Error ? err.message : String(err)}`); }
  }

  return (
    <aside
      className="w-[220px] shrink-0 flex flex-col text-fg-secondary"
      style={dragRegion}
    >
      {/* top reserve for traffic lights */}
      <div className="h-10 shrink-0" />

      <nav className="flex-1 px-2 space-y-1.5 overflow-y-auto" style={noDragRegion}>
        <NavRow item={HOME} active={view === HOME.id} onClick={() => setView(HOME.id)} />
        <NavRow
          item={{ id: "graph", label: "Global graph", shortcut: "⌘⇧G" }}
          active={view === "graph" && graphScope === "all"}
          onClick={() => {
            void setGraphScope("all");
            setView("graph");
          }}
        />

        <div className="space-y-0.5">
          {projects.map((p) => (
            <ProjectTreeNode
              key={p.id}
              project={p}
              active={p.id === activeProjectId}
              view={view}
              graphScope={graphScope}
              onSelectProject={async () => {
                if (p.id !== activeProjectId) await switchProject(p.id);
                setView("gallery");
              }}
              onSelectChild={async (childId) => {
                if (p.id !== activeProjectId) await switchProject(p.id);
                if (childId === "graph") void setGraphScope("project");
                setView(childId);
              }}
              renaming={renamingId === p.id}
              onStartRename={() => setRenamingId(p.id)}
              onCommitRename={(name) => void onRename(p.id, name)}
              onCancelRename={() => setRenamingId(null)}
              onDelete={() => void onDelete(p)}
            />
          ))}

          {creating ? (
            <ProjectNameInput
              placeholder="Project name…"
              onCommit={(name) => void onCreateProject(name)}
              onCancel={() => setCreating(false)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="w-full flex items-center gap-1.5 px-2 py-1 rounded text-xs
                         text-fg-tertiary hover:text-fg hover:bg-surface-hover transition"
            >
              <span className="w-3 inline-block text-center">+</span>
              <span>New project</span>
            </button>
          )}
        </div>
      </nav>

      <div className="px-2 pb-2" style={noDragRegion}>
        <NavRow item={APP_NAV} active={view === APP_NAV.id} onClick={() => setView(APP_NAV.id)} />
      </div>

      <div className="px-3 py-3 border-t border-border" style={noDragRegion}>
        <EngineStatusFooter />
        {ingest?.active && <IngestProgressFooter />}
      </div>
    </aside>
  );
}

function ProjectTreeNode({
  project,
  active,
  view,
  graphScope,
  onSelectProject,
  onSelectChild,
  renaming,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onDelete,
}: {
  project: Project;
  active: boolean;
  view: ViewName;
  graphScope: "project" | "all";
  onSelectProject: () => void | Promise<void>;
  onSelectChild: (childId: ViewName) => void | Promise<void>;
  renaming: boolean;
  onStartRename: () => void;
  onCommitRename: (name: string) => void;
  onCancelRename: () => void;
  onDelete: () => void;
}) {
  const [hovering, setHovering] = useState(false);

  return (
    <div
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
    >
      {renaming ? (
        <ProjectNameInput
          initial={project.name}
          onCommit={onCommitRename}
          onCancel={onCancelRename}
        />
      ) : (
        // Use a relative wrapper so the row's <button> and the action
        // <button>s sit as siblings (avoids the React DOM-nesting warning
        // about nested buttons, which also breaks accessibility).
        <div className="relative">
          <button
            type="button"
            onClick={() => void onSelectProject()}
            className={[
              "w-full flex items-center gap-1 px-2 py-1 rounded text-xs transition",
              // Reserve room on the right so the action chips don't overlap
              // long project names when hovered.
              hovering ? "pr-12" : "",
              active
                ? "text-fg"
                : "text-fg-secondary hover:text-fg hover:bg-surface-hover",
            ].join(" ")}
            title={project.name}
          >
            <span
              className={[
                "shrink-0 transition",
                active ? "text-fg-tertiary" : "text-fg-tertiary opacity-60",
              ].join(" ")}
              aria-hidden
            >
              {active ? "▾" : "▸"}
            </span>
            <span className="flex-1 truncate text-left">{project.name}</span>
          </button>

          {hovering && (
            <span className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
              <IconButton
                title="Rename"
                ariaLabel={`Rename project ${project.name}`}
                onClick={onStartRename}
                label="Aa"
              />
              <IconButton
                title="Delete"
                ariaLabel={`Delete project ${project.name}`}
                onClick={onDelete}
                label="×"
                danger
              />
            </span>
          )}
        </div>
      )}

      {active && (
        <div className="relative pl-3 ml-2 my-0.5 border-l border-border space-y-0.5">
          {PROJECT_NAV.map((item) => {
            // The project's Graph row is "active" only when the user is on the
            // graph view scoped to a project — global graph is its own entry.
            const isActive =
              view === item.id &&
              (item.id !== "graph" || graphScope === "project");
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => void onSelectChild(item.id)}
                className={[
                  "w-full flex items-center justify-between px-2 py-1 rounded text-xs transition",
                  isActive
                    ? "bg-surface-active text-fg"
                    : "text-fg-secondary hover:bg-surface-hover hover:text-fg",
                ].join(" ")}
              >
                <span>{item.label}</span>
                {item.shortcut && (
                  <span className="text-fg-tertiary text-[10px] font-mono">
                    {item.shortcut}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProjectNameInput({
  initial = "",
  placeholder,
  onCommit,
  onCancel,
}: {
  initial?: string;
  placeholder?: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <input
      autoFocus
      type="text"
      value={value}
      placeholder={placeholder}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { onCommit(value); }
        else if (e.key === "Escape") { onCancel(); }
      }}
      onBlur={() => onCommit(value)}
      className="selectable w-full text-xs bg-bg-elevated text-fg
                 border border-border rounded px-2 py-1
                 focus:border-border-strong focus:outline-none"
    />
  );
}

function IconButton({
  title,
  ariaLabel,
  onClick,
  label,
  danger,
}: {
  title: string;
  ariaLabel: string;
  onClick: () => void;
  label: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel}
      onClick={onClick}
      className={[
        "shrink-0 w-4 h-4 inline-flex items-center justify-center rounded text-[10px] leading-none transition",
        danger
          ? "text-fg-tertiary hover:text-red-400"
          : "text-fg-tertiary hover:text-fg",
      ].join(" ")}
    >
      {label}
    </button>
  );
}

function NavRow({
  item,
  active,
  onClick,
}: {
  item: NavItem;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "w-full flex items-center justify-between px-2 py-1 rounded text-xs",
        "transition",
        active
          ? "bg-surface-active text-fg"
          : "text-fg-secondary hover:bg-surface-hover hover:text-fg",
      ].join(" ")}
    >
      <span>{item.label}</span>
      <span className="text-fg-tertiary text-[10px] font-mono">{item.shortcut}</span>
    </button>
  );
}

function EngineStatusFooter() {
  // Replaces v1's "Analysis ready / Generation ready" engine status with a
  // running tally of cloud-API spend. Polls every 15s during a session, plus
  // immediately after an ingest run completes (which is the most likely time
  // for the number to have moved).
  const setView = useAtelier((s) => s.setView);
  const ingest = useAtelier((s) => s.ingest);
  const [usage, setUsage] = useState<UsageResponse | null>(null);

  async function refresh() {
    try {
      const next = await window.atelier.system.usage();
      setUsage(next);
    } catch {
      // Sidecar may be transitioning; silent failure is fine here.
    }
  }

  useEffect(() => {
    void refresh();
    const id = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Refresh once an ingest session lands.
  useEffect(() => {
    if (ingest && !ingest.active) void refresh();
  }, [ingest]);

  const today = usage?.today.totalUsd ?? 0;
  const total = usage?.allTime.totalUsd ?? 0;

  return (
    <button
      type="button"
      onClick={() => setView("settings")}
      title="View detailed usage in Settings"
      aria-label="Cloud API usage"
      className="w-full text-left space-y-1 hover:opacity-90 transition"
    >
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-fg-tertiary">Today</span>
        <span className="text-fg-secondary tabular-nums">{formatUsd(today)}</span>
      </div>
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-fg-tertiary">All time</span>
        <span className="text-fg-tertiary tabular-nums">{formatUsd(total)}</span>
      </div>
    </button>
  );
}

function formatUsd(n: number): string {
  if (n === 0) return "$0.00";
  if (n < 0.01) return `< $0.01`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function IngestProgressFooter() {
  const ingest = useAtelier((s) => s.ingest);
  if (!ingest) return null;
  const pct = ingest.totalCount > 0
    ? Math.round((ingest.completedCount / ingest.totalCount) * 100)
    : 0;
  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-fg-secondary">Analyzing</span>
        <span className="text-fg-tertiary font-mono">
          {ingest.completedCount}/{ingest.totalCount}
        </span>
      </div>
      <div className="h-0.5 bg-border rounded overflow-hidden">
        <div
          className="h-full bg-accent transition-all duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
