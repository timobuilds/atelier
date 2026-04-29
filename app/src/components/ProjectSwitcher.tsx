import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";

import type { Project } from "@shared/contract";
import { useAtelier } from "../state/store";

const noDragRegion: CSSProperties = { WebkitAppRegion: "no-drag" } as CSSProperties;

export function ProjectSwitcher() {
  const projects = useAtelier((s) => s.projects);
  const activeProjectId = useAtelier((s) => s.activeProjectId);
  const switchProject = useAtelier((s) => s.switchProject);
  const createProject = useAtelier((s) => s.createProject);
  const renameProject = useAtelier((s) => s.renameProject);

  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);

  const active = projects.find((p) => p.id === activeProjectId) ?? projects[0];

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOpen(false);
        setCreating(false);
        setDraftName("");
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  async function commitCreate() {
    const name = draftName.trim();
    if (!name) {
      setCreating(false);
      return;
    }
    await createProject(name);
    setCreating(false);
    setDraftName("");
    setOpen(false);
  }

  return (
    <div className="relative" style={noDragRegion}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-left
                   text-xs hover:bg-surface-hover transition"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
        <span className="flex-1 text-fg truncate">{active?.name ?? "—"}</span>
        <span className="text-fg-tertiary">⌃P</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="absolute top-full left-0 right-0 mt-1 z-50
                     rounded-md border border-border bg-bg-elevated shadow-lg
                     py-1 max-h-80 overflow-y-auto"
        >
          {projects.map((p) => (
            <ProjectRow
              key={p.id}
              project={p}
              active={p.id === activeProjectId}
              onSelect={async () => {
                await switchProject(p.id);
                setOpen(false);
              }}
              onRename={async (next) => {
                if (next.trim() && next !== p.name) {
                  await renameProject(p.id, next.trim());
                }
              }}
            />
          ))}

          <div className="my-1 border-t border-border" />

          {creating ? (
            <input
              autoFocus
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={commitCreate}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitCreate();
                if (e.key === "Escape") {
                  setCreating(false);
                  setDraftName("");
                }
              }}
              placeholder="Project name"
              className="w-full px-2 py-1 mx-1 text-xs bg-transparent border-none outline-none
                         placeholder:text-fg-tertiary text-fg"
              style={{ width: "calc(100% - 0.5rem)" }}
            />
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="w-full text-left px-2 py-1 text-xs text-fg-secondary
                         hover:bg-surface-hover hover:text-fg transition"
            >
              + New project
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ProjectRow({
  project,
  active,
  onSelect,
  onRename,
}: {
  project: Project;
  active: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(project.name);

  if (editing) {
    return (
      <input
        autoFocus
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          onRename(draft);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            onRename(draft);
            setEditing(false);
          }
          if (e.key === "Escape") {
            setDraft(project.name);
            setEditing(false);
          }
        }}
        className="w-full px-2 py-1 mx-1 text-xs bg-transparent border-none outline-none
                   text-fg"
        style={{ width: "calc(100% - 0.5rem)" }}
      />
    );
  }

  return (
    <div
      className={[
        "group flex items-center gap-1.5 px-2 py-1 text-xs cursor-pointer",
        active ? "text-fg" : "text-fg-secondary hover:text-fg",
        active ? "bg-surface-hover" : "hover:bg-surface-hover",
      ].join(" ")}
      onClick={onSelect}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? "bg-accent" : "bg-fg-tertiary"}`} />
      <span className="flex-1 truncate">{project.name}</span>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setEditing(true); }}
        className="opacity-0 group-hover:opacity-100 text-fg-tertiary hover:text-fg transition text-[10px] px-1"
        title="Rename"
        aria-label={`Rename project ${project.name}`}
      >
        ✎
      </button>
      {/* Delete intentionally absent from the switcher popover. Use the
       * Projects home view's card hover or Project Settings → Danger Zone. */}
    </div>
  );
}
