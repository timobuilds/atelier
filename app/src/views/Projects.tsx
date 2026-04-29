import { useEffect, useState } from "react";

import type { ProjectSummary } from "@shared/contract";
import { useAtelier } from "../state/store";

export function Projects() {
  const projects = useAtelier((s) => s.projects);
  const switchProject = useAtelier((s) => s.switchProject);
  const setView = useAtelier((s) => s.setView);
  const createProject = useAtelier((s) => s.createProject);
  const deleteProject = useAtelier((s) => s.deleteProject);
  const pushToast = useAtelier((s) => s.pushToast);

  const [summaries, setSummaries] = useState<ProjectSummary[] | null>(null);

  // Refetch when the project list changes (after create / rename / delete).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await window.atelier.project.listSummaries();
        if (!cancelled) setSummaries(list);
      } catch (err) {
        pushToast("error", `Couldn't load projects: ${err instanceof Error ? err.message : String(err)}`);
      }
    })();
    return () => { cancelled = true; };
  }, [projects.length, projects.map((p) => p.name).join("|"), pushToast]);

  async function onOpen(id: string) {
    await switchProject(id);
    setView("gallery");
  }

  async function onNew() {
    const name = window.prompt("New project name:", "Untitled");
    if (!name?.trim()) return;
    try {
      await createProject(name.trim());
      // Land in Settings so the user can fill in the project's vision before
      // dropping in references — the vision biases prompt synthesis.
      setView("project-settings");
    } catch (err) {
      pushToast("error", `Couldn't create project: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (
    <div className="h-full overflow-auto">
      <div className="max-w-5xl mx-auto p-8 space-y-6">
        <header className="flex items-baseline justify-between">
          <div className="space-y-1">
            <h1 className="text-base font-medium tracking-tight">Projects</h1>
            <p className="text-xs text-fg-tertiary">
              Each project has its own image library, embeddings, prompts, and clusters.
            </p>
          </div>
          <button
            type="button"
            onClick={onNew}
            className="text-xs text-bg bg-fg hover:bg-fg-secondary
                       px-3 py-1.5 rounded transition font-medium"
          >
            + New project
          </button>
        </header>


        {summaries === null ? (
          <p className="text-xs text-fg-tertiary">Loading…</p>
        ) : (
          <div
            className="grid gap-4"
            style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}
          >
            {summaries.map((p) => (
              <ProjectCard
                key={p.id}
                summary={p}
                onOpen={() => onOpen(p.id)}
                onSettings={async () => {
                  await switchProject(p.id);
                  setView("project-settings");
                }}
                onDelete={async () => {
                  try { await deleteProject(p.id); }
                  catch (err) { pushToast("error", `Delete failed: ${err instanceof Error ? err.message : String(err)}`); }
                }}
              />
            ))}
            <button
              type="button"
              onClick={onNew}
              className="aspect-[4/3] rounded-lg border border-dashed border-border
                         hover:border-border-strong text-xs text-fg-tertiary hover:text-fg
                         transition flex items-center justify-center"
            >
              + New project
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ProjectCard({
  summary,
  onOpen,
  onSettings,
  onDelete,
}: {
  summary: ProjectSummary;
  onOpen: () => void;
  onSettings: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className="group relative rounded-lg border border-border hover:border-border-strong
                 bg-bg-elevated transition cursor-pointer overflow-hidden"
      onClick={onOpen}
    >
      <CoverStack hashes={summary.coverHashes} />

      <div className="p-3 space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-medium text-fg truncate">{summary.name}</h3>
          <span className="text-[11px] text-fg-tertiary tabular-nums shrink-0">
            {summary.imageCount}
          </span>
        </div>
        <p className="text-[11px] text-fg-tertiary">
          {summary.lastImageAt
            ? `Updated ${formatRelative(summary.lastImageAt)}`
            : "Empty"}
        </p>
      </div>

      <CardActions onSettings={onSettings} onDelete={onDelete} />
    </div>
  );
}

function CoverStack({ hashes }: { hashes: string[] }) {
  if (hashes.length === 0) {
    return (
      <div className="aspect-[4/3] bg-surface-hover flex items-center justify-center">
        <span className="text-xs text-fg-tertiary">No images yet</span>
      </div>
    );
  }
  // Mosaic: 1 image full, 2 images split, 3 images = primary + side stack.
  if (hashes.length === 1) {
    return (
      <div className="aspect-[4/3] bg-surface-hover">
        <img
          src={`atelier://thumbnail/${hashes[0]}`}
          alt=""
          className="w-full h-full object-cover"
          draggable={false}
        />
      </div>
    );
  }
  if (hashes.length === 2) {
    return (
      <div className="aspect-[4/3] grid grid-cols-2 gap-px bg-border">
        {hashes.map((h) => (
          <img
            key={h}
            src={`atelier://thumbnail/${h}`}
            alt=""
            className="w-full h-full object-cover"
            draggable={false}
          />
        ))}
      </div>
    );
  }
  return (
    <div className="aspect-[4/3] grid grid-cols-3 gap-px bg-border">
      <img
        src={`atelier://thumbnail/${hashes[0]}`}
        alt=""
        className="col-span-2 w-full h-full object-cover"
        draggable={false}
      />
      <div className="grid grid-rows-2 gap-px bg-border">
        <img
          src={`atelier://thumbnail/${hashes[1]}`}
          alt=""
          className="w-full h-full object-cover"
          draggable={false}
        />
        <img
          src={`atelier://thumbnail/${hashes[2]}`}
          alt=""
          className="w-full h-full object-cover"
          draggable={false}
        />
      </div>
    </div>
  );
}

function CardActions({ onSettings, onDelete }: { onSettings: () => void; onDelete: () => void }) {
  return (
    <div
      className="absolute top-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100
                 transition pointer-events-auto"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={onSettings}
        title="Project settings"
        className="text-[11px] px-1.5 py-0.5 rounded bg-bg-elevated/90 backdrop-blur
                   border border-border hover:border-border-strong
                   text-fg-secondary hover:text-fg transition"
      >
        Settings
      </button>
      <CardDeleteButton onConfirm={onDelete} />
      </div>
  );
}

function CardDeleteButton({ onConfirm }: { onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const id = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(id);
  }, [armed]);

  return (
    <button
      type="button"
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else {
          setArmed(true);
        }
      }}
      onBlur={() => setArmed(false)}
      title={armed ? "Click again to confirm" : "Delete project"}
      aria-label={armed ? "Confirm delete project" : "Delete project"}
      className={[
        "text-[11px] px-1.5 py-0.5 rounded bg-bg-elevated/90 backdrop-blur transition border",
        armed
          ? "border-red-400/60 text-red-400"
          : "border-border hover:border-red-400/40 text-fg-secondary hover:text-red-400",
      ].join(" ")}
    >
      {armed ? "Click again" : "Delete"}
    </button>
  );
}

function formatRelative(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = Date.now() - t;
  const m = 60 * 1000;
  const h = 60 * m;
  const d = 24 * h;
  if (diff < m) return "just now";
  if (diff < h) return `${Math.round(diff / m)}m ago`;
  if (diff < d) return `${Math.round(diff / h)}h ago`;
  if (diff < 7 * d) return `${Math.round(diff / d)}d ago`;
  return new Date(iso).toLocaleDateString();
}
