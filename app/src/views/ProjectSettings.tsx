import { useEffect, useMemo, useRef, useState } from "react";

import type { Project, SearchHit } from "@shared/contract";
import { useAtelier } from "../state/store";
import { ConfirmButton } from "../components/ConfirmButton";
import { Section } from "../components/Section";

export function ProjectSettings() {
  const projects = useAtelier((s) => s.projects);
  const activeProjectId = useAtelier((s) => s.activeProjectId);
  const updateProject = useAtelier((s) => s.updateProject);
  const renameProject = useAtelier((s) => s.renameProject);
  const deleteProject = useAtelier((s) => s.deleteProject);
  const setView = useAtelier((s) => s.setView);
  const pushToast = useAtelier((s) => s.pushToast);

  const project = projects.find((p) => p.id === activeProjectId) ?? null;

  if (!project) {
    return (
      <div className="h-full flex items-center justify-center px-6">
        <p className="text-xs text-fg-tertiary text-center max-w-sm">
          No active project. Pick one from{" "}
          <button
            type="button"
            onClick={() => setView("projects")}
            className="text-fg underline-offset-2 underline decoration-fg-tertiary hover:decoration-fg"
          >
            Projects
          </button>
          .
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="max-w-2xl mx-auto p-8 space-y-8">
        <header className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-fg-tertiary">
            Project settings
          </p>
          <h1 className="text-base font-medium tracking-tight">{project.name}</h1>
          <p className="text-xs text-fg-tertiary">
            Per-project configuration. Changes here affect only this project.
          </p>
        </header>

        <NameEditor
          project={project}
          onSave={async (name) => {
            try { await renameProject(project.id, name); }
            catch (err) {
              pushToast("error", `Rename failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          }}
        />

        <VisionEditor
          project={project}
          onSave={(vision) =>
            updateProject(project.id, { vision }).catch((err) =>
              pushToast(
                "error",
                `Couldn't save vision: ${err instanceof Error ? err.message : String(err)}`,
              ),
            )
          }
        />

        <MostAlignedPanel projectId={project.id} vision={project.vision} />

        <SuggestedPromptsPanel projectId={project.id} vision={project.vision} />

        <DangerZone
          projectName={project.name}
          onDelete={async () => {
            try {
              await deleteProject(project.id);
              setView("projects");
            } catch (err) {
              pushToast("error", `Delete failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          }}
        />
      </div>
    </div>
  );
}

function NameEditor({
  project,
  onSave,
}: {
  project: Project;
  onSave: (name: string) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState(project.name);

  useEffect(() => {
    setDraft(project.name);
  }, [project.id, project.name]);

  function commit() {
    const next = draft.trim();
    if (!next || next === project.name) {
      setDraft(project.name);
      return;
    }
    void onSave(next);
  }

  return (
    <Section
      title="Name"
      hint="Used in the sidebar, projects list, and graph cluster headers."
    >
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            setDraft(project.name);
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="selectable w-full text-sm bg-transparent
                   border border-border rounded px-2 py-1.5 text-fg
                   placeholder:text-fg-tertiary
                   focus:border-border-strong focus:outline-none transition"
      />
    </Section>
  );
}

function VisionEditor({
  project,
  onSave,
}: {
  project: Project;
  onSave: (vision: string | null) => void;
}) {
  const [draft, setDraft] = useState(project.vision ?? "");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(project.vision ?? "");
  }, [project.id, project.vision]);

  // Focus on first mount when the project hasn't yet been given a vision —
  // typical "+ New project" path lands here with the textarea ready to type.
  useEffect(() => {
    if (!project.vision || !project.vision.trim()) {
      textareaRef.current?.focus();
    }
    // Only run for the *first* render of a given project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  function commit() {
    const next = draft.trim() ? draft.trim() : null;
    if (next === (project.vision ?? null)) return;
    onSave(next);
  }

  return (
    <Section
      title="Vision"
      hint="What's this project for? Style, mood, audience, constraints. Threaded into 'Suggest prompts' calls so drafts stay aligned with this direction."
    >
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        rows={5}
        placeholder={"e.g. “editorial fashion, high contrast, low-key lighting; muted colors; the work should feel intimate and not staged”"}
        className="selectable w-full resize-y text-xs bg-transparent
                   border border-border rounded px-2 py-1.5 text-fg leading-relaxed
                   placeholder:text-fg-tertiary
                   focus:border-border-strong focus:outline-none transition"
      />
      <p className="text-[10px] text-fg-tertiary mt-1">⌘↵ to save.</p>
    </Section>
  );
}

// Cosine score below which an "aligned" hit is just the least-bad mismatch
// in a project that doesn't actually have references for this vision.
// Tuned empirically against Gemini Embedding 1536-d retrieval-query vs
// retrieval-document — true semantic matches usually land >= 0.45.
const ALIGNMENT_MIN_SCORE = 0.4;

function MostAlignedPanel({
  projectId,
  vision,
}: {
  projectId: string;
  vision: string | null | undefined;
}) {
  const setView = useAtelier((s) => s.setView);
  const selectImage = useAtelier((s) => s.selectImage);
  const imagesById = useAtelier((s) => s.imagesById);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);

  // Recompute whenever the saved vision text changes — the cache on the
  // sidecar makes a same-text reopen instant.
  useEffect(() => {
    const text = vision?.trim() ?? "";
    if (!text) {
      setHits([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    window.atelier.search
      .byVision(text, 12)
      .then((next) => {
        if (!cancelled) setHits(next);
      })
      .catch(() => {
        if (!cancelled) setHits([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, vision]);

  const strongHits = useMemo(
    () => (hits ?? []).filter((h) => h.score >= ALIGNMENT_MIN_SCORE),
    [hits],
  );
  const empty = !vision || !vision.trim();

  return (
    <Section
      title="Most aligned to your vision"
      hint="The images in this project that best match the vision text above. Updates when you save."
    >
      {empty ? (
        <p className="text-[11px] text-fg-tertiary italic">
          Add a vision above to see your most-aligned references.
        </p>
      ) : loading && hits === null ? (
        <p className="text-[11px] text-fg-tertiary">Embedding vision…</p>
      ) : hits && hits.length === 0 ? (
        <p className="text-[11px] text-fg-tertiary italic">
          No images analyzed yet. Drop a folder into Gallery to populate.
        </p>
      ) : strongHits.length === 0 ? (
        <p className="text-[11px] text-fg-tertiary italic">
          Nothing in this project clearly matches your vision yet — drop in some
          reference images closer to the subject and they'll surface here.
        </p>
      ) : (
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
          {strongHits.map((h) => {
            const image = Object.values(imagesById).find((i) => i.hash === h.imageHash);
            return (
              <button
                key={h.imageHash}
                type="button"
                onClick={() => {
                  if (image) selectImage(image.id);
                  setView("gallery");
                }}
                title={`score ${h.score.toFixed(3)}${image?.displayName ? ` · ${image.displayName}` : ""}`}
                className="relative shrink-0 w-20 h-20 rounded overflow-hidden
                           border border-border hover:border-border-strong
                           transition group"
              >
                <img
                  src={`atelier://thumbnail/${h.imageHash}`}
                  alt=""
                  className="w-full h-full object-cover"
                />
                <span
                  className="absolute bottom-0.5 right-0.5 px-1 py-0.5 rounded
                             bg-bg-elevated/85 text-fg-secondary text-[9px] tabular-nums
                             opacity-0 group-hover:opacity-100 transition"
                >
                  {h.score.toFixed(2)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Section>
  );
}

function SuggestedPromptsPanel({
  projectId,
  vision,
}: {
  projectId: string;
  vision: string | null | undefined;
}) {
  const setView = useAtelier((s) => s.setView);
  const selectPrompt = useAtelier((s) => s.selectPrompt);
  const createPrompt = useAtelier((s) => s.createPrompt);
  const pushToast = useAtelier((s) => s.pushToast);
  const [drafts, setDrafts] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);

  const text = vision?.trim() ?? "";

  // Recompute on mount + whenever the saved vision changes. The sidecar
  // caches by (vision + descriptions + count), so reopening Project Settings
  // without edits is free.
  //
  // Threshold gate: when references don't clearly match the vision (cosine
  // < 0.4), pass an empty hash set. The sidecar prompt builder treats vision
  // as the goal and references as styling cues — without a threshold, weak
  // matches (a horse photo for a motorcycle project) pollute the output.
  useEffect(() => {
    if (!text) {
      setDrafts(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const aligned = await window.atelier.search.byVision(text, 6);
        if (cancelled) return;
        const strong = aligned.filter((h) => h.score >= ALIGNMENT_MIN_SCORE);
        const next = await window.atelier.prompts.suggestFromImages({
          imageHashes: strong.map((h) => h.imageHash),
          count: 3,
        });
        if (!cancelled) setDrafts(next);
      } catch (err) {
        if (!cancelled) {
          pushToast(
            "error",
            `Suggestions failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          setDrafts([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, text, pushToast]);

  async function save(draft: string) {
    try {
      const created = await createPrompt({ text: draft });
      setView("prompts");
      selectPrompt(created.id);
      pushToast("success", "Prompt saved.");
    } catch (err) {
      pushToast(
        "error",
        `Couldn't save prompt: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return (
    <Section
      title="Suggested prompts"
      hint="Auto-composed from your vision text and the most-aligned images. Save any to start iterating."
    >
      {!text ? (
        <p className="text-[11px] text-fg-tertiary italic">
          Add a vision above to see auto-suggestions.
        </p>
      ) : loading && drafts === null ? (
        <p className="text-[11px] text-fg-tertiary">Composing…</p>
      ) : drafts && drafts.length === 0 ? (
        <p className="text-[11px] text-fg-tertiary italic">
          No suggestions yet — analyze a few images first.
        </p>
      ) : (
        <div className="space-y-1.5">
          {(drafts ?? []).map((draft, i) => (
            <div
              key={i}
              className="flex items-start gap-2 p-2 rounded border border-border bg-bg"
            >
              <p className="flex-1 text-xs text-fg leading-relaxed">{draft}</p>
              <button
                type="button"
                onClick={() => void save(draft)}
                className="shrink-0 text-[11px] text-fg-secondary hover:text-fg
                           px-2 py-0.5 border border-border hover:border-border-strong
                           rounded transition"
                title="Save to Prompt Library"
              >
                Save
              </button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function DangerZone({
  projectName,
  onDelete,
}: {
  projectName: string;
  onDelete: () => void;
}) {
  return (
    <Section
      title="Danger zone"
      hint="Deletes images, prompts, and embeddings for this project. Click twice to confirm."
    >
      <ConfirmButton
        label="Delete project"
        confirmLabel={`Delete '${projectName}' — click again to confirm`}
        ariaLabel={`Delete project ${projectName}`}
        onConfirm={onDelete}
        className="text-xs"
      />
    </Section>
  );
}

