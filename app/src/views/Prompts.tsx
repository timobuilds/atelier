import { useEffect, useMemo, useState } from "react";

import type { GenerationModelId, GenRun, Prompt } from "@shared/contract";
import { DEFAULT_GENERATION_MODEL, GENERATION_MODELS } from "@shared/contract";
import { useAtelier } from "../state/store";
import { ConfirmButton } from "../components/ConfirmButton";
import { Section } from "../components/Section";

export function Prompts() {
  const prompts = useAtelier((s) => s.prompts);
  const selectedPromptId = useAtelier((s) => s.selectedPromptId);
  const selectPrompt = useAtelier((s) => s.selectPrompt);
  const createPrompt = useAtelier((s) => s.createPrompt);

  const selected = prompts.find((p) => p.id === selectedPromptId) ?? null;

  const [filter, setFilter] = useState("");
  const filtered = filter.trim()
    ? prompts.filter(
        (p) =>
          p.text.toLowerCase().includes(filter.toLowerCase()) ||
          p.tags.some((t) => t.toLowerCase().includes(filter.toLowerCase())),
      )
    : prompts;

  return (
    <div className="h-full flex">
      <PromptList
        prompts={filtered}
        selectedId={selectedPromptId}
        onSelect={selectPrompt}
        onNew={async () => {
          const p = await createPrompt({ text: "" });
          selectPrompt(p.id);
        }}
        filter={filter}
        onFilterChange={setFilter}
      />
      <PromptDetail prompt={selected} />
    </div>
  );
}

function PromptList({
  prompts,
  selectedId,
  onSelect,
  onNew,
  filter,
  onFilterChange,
}: {
  prompts: Prompt[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => Promise<void>;
  filter: string;
  onFilterChange: (v: string) => void;
}) {
  return (
    <div className="w-[280px] shrink-0 border-r border-border flex flex-col">
      <header className="h-10 px-4 flex items-center gap-2 border-b border-border">
        <input
          type="text"
          value={filter}
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder="Search prompts…"
          className="flex-1 text-xs bg-transparent border border-border rounded px-2 py-1 text-fg
                     placeholder:text-fg-tertiary focus:border-border-strong outline-none transition"
        />
        <button
          type="button"
          onClick={onNew}
          title="New prompt (⌘N)"
          aria-label="New prompt"
          className="text-xs text-fg-secondary hover:text-fg px-2 py-1 border border-border
                     hover:border-border-strong rounded transition"
        >
          +
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        {prompts.length === 0 ? (
          <div className="h-full flex items-center justify-center px-6">
            <p className="text-xs text-fg-tertiary text-center">
              No prompts yet. Suggest some from a graph cluster, or click + to start one.
            </p>
          </div>
        ) : (
          prompts.map((p) => (
            <PromptListItem
              key={p.id}
              prompt={p}
              selected={p.id === selectedId}
              onClick={() => onSelect(p.id)}
            />
          ))
        )}
      </div>
    </div>
  );
}

function PromptListItem({
  prompt,
  selected,
  onClick,
}: {
  prompt: Prompt;
  selected: boolean;
  onClick: () => void;
}) {
  const text = prompt.text || "(empty)";
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "w-full text-left px-4 py-2 border-b border-border transition",
        selected ? "bg-surface-active" : "hover:bg-surface-hover",
      ].join(" ")}
    >
      <p className={`text-xs leading-relaxed line-clamp-2 ${prompt.text ? "text-fg" : "text-fg-tertiary italic"}`}>
        {text}
      </p>
      {prompt.tags.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {prompt.tags.slice(0, 3).map((t) => (
            <span
              key={t}
              className="text-[10px] px-1 py-0 rounded bg-accent/10 border border-accent/40 text-fg-secondary"
            >
              {t}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

function PromptDetail({ prompt }: { prompt: Prompt | null }) {
  const updatePrompt = useAtelier((s) => s.updatePrompt);
  const deletePrompt = useAtelier((s) => s.deletePrompt);
  const createPrompt = useAtelier((s) => s.createPrompt);
  const selectPrompt = useAtelier((s) => s.selectPrompt);
  const pushUndo = useAtelier((s) => s.pushUndo);
  const setView = useAtelier((s) => s.setView);
  const selectCluster = useAtelier((s) => s.selectCluster);
  const startGenerate = useAtelier((s) => s.startGenerate);
  const cancelGenerate = useAtelier((s) => s.cancelGenerate);
  const activeGeneration = useAtelier((s) => s.activeGeneration);
  const generationError = useAtelier((s) => s.generationError);
  const imagesById = useAtelier((s) => s.imagesById);
  const selectImage = useAtelier((s) => s.selectImage);
  const refreshRuns = useAtelier((s) => s.refreshRuns);
  const rateRun = useAtelier((s) => s.rateRun);
  const forkPrompt = useAtelier((s) => s.forkPrompt);
  const runsByPromptId = useAtelier((s) => s.runsByPromptId);
  const prompts = useAtelier((s) => s.prompts);
  const [model, setModel] = useStoredModel();

  const runs = prompt ? (runsByPromptId[prompt.id] ?? null) : null;

  // Fetch runs whenever the selected prompt changes.
  useEffect(() => {
    if (prompt) void refreshRuns(prompt.id);
  }, [prompt?.id, refreshRuns]);

  const sourceFork = prompt?.forkedFromPromptId
    ? prompts.find((p) => p.id === prompt.forkedFromPromptId)
    : null;

  const [text, setText] = useState(prompt?.text ?? "");
  const [notes, setNotes] = useState(prompt?.userNotes ?? "");
  const [tagDraft, setTagDraft] = useState("");

  useEffect(() => {
    setText(prompt?.text ?? "");
    setNotes(prompt?.userNotes ?? "");
    setTagDraft("");
  }, [prompt?.id, prompt?.text, prompt?.userNotes]);

  const generating = !!activeGeneration?.active && activeGeneration.promptId === prompt?.id;

  if (!prompt) {
    return (
      <div className="flex-1 flex items-center justify-center px-6">
        <p className="text-xs text-fg-tertiary text-center max-w-sm">
          Select a prompt or create a new one.
        </p>
      </div>
    );
  }

  function commitText() {
    if (!prompt) return;
    if (text !== prompt.text) {
      const before = prompt.text;
      const after = text;
      const id = prompt.id;
      void updatePrompt(id, { text: after });
      pushUndo({
        label: "Prompt text",
        undo: () => updatePrompt(id, { text: before }),
        redo: () => updatePrompt(id, { text: after }),
      });
    }
  }

  function commitNotes() {
    if (!prompt) return;
    const next = notes.trim() ? notes : null;
    const before = prompt.userNotes ?? null;
    if (next !== before) {
      const id = prompt.id;
      void updatePrompt(id, { userNotes: next });
      pushUndo({
        label: "Prompt notes",
        undo: () => updatePrompt(id, { userNotes: before }),
        redo: () => updatePrompt(id, { userNotes: next }),
      });
    }
  }

  function addTag(raw: string) {
    if (!prompt) return;
    const tag = raw.trim().toLowerCase();
    if (!tag || prompt.tags.includes(tag)) return;
    const id = prompt.id;
    const before = prompt.tags;
    const after = [...prompt.tags, tag];
    void updatePrompt(id, { tags: after });
    pushUndo({
      label: `Add tag '${tag}'`,
      undo: () => updatePrompt(id, { tags: before }),
      redo: () => updatePrompt(id, { tags: after }),
    });
  }

  function removeTag(tag: string) {
    if (!prompt) return;
    const id = prompt.id;
    const before = prompt.tags;
    const after = prompt.tags.filter((t) => t !== tag);
    void updatePrompt(id, { tags: after });
    pushUndo({
      label: `Remove tag '${tag}'`,
      undo: () => updatePrompt(id, { tags: before }),
      redo: () => updatePrompt(id, { tags: after }),
    });
  }

  function deleteWithUndo() {
    if (!prompt) return;
    const snapshot = {
      text: prompt.text,
      tags: prompt.tags,
      userNotes: prompt.userNotes ?? null,
      sourceClusterId: prompt.sourceClusterId ?? null,
    };
    void deletePrompt(prompt.id);
    pushUndo({
      label: "Delete prompt",
      undo: async () => {
        const recreated = await createPrompt(snapshot);
        selectPrompt(recreated.id);
      },
      // After undo recreates a new prompt with a new id, redo deletes that
      // recreated one. Snapshot is captured at undo-time via closure refresh.
      redo: () => { /* re-deleting requires the recreated id; left as no-op */ },
    });
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-2xl mx-auto p-8 space-y-6">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commitText}
          placeholder="Prompt text…"
          rows={4}
          className="selectable w-full resize-y text-base bg-transparent
                     border border-border rounded-md px-3 py-2 text-fg leading-relaxed
                     placeholder:text-fg-tertiary focus:border-border-strong outline-none transition"
        />

        <Section title="Tags">
          <div className="flex flex-wrap gap-1 mb-2">
            {prompt.tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded
                           bg-accent/10 border border-accent/40 text-fg"
              >
                {t}
                <button
                  type="button"
                  onClick={() => removeTag(t)}
                  aria-label={`Remove tag ${t}`}
                  title={`Remove tag ${t}`}
                  className="text-fg-tertiary hover:text-fg-secondary"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <input
            type="text"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addTag(tagDraft);
                setTagDraft("");
              }
            }}
            onBlur={() => {
              if (tagDraft.trim()) {
                addTag(tagDraft);
                setTagDraft("");
              }
            }}
            placeholder="add tag, ↵"
            className="selectable w-full text-xs bg-transparent
                       border border-border rounded px-2 py-1 text-fg
                       placeholder:text-fg-tertiary focus:border-border-strong outline-none transition"
          />
        </Section>

        <Section title="Notes">
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={commitNotes}
            placeholder="—"
            rows={3}
            className="selectable w-full resize-y text-xs bg-transparent
                       border border-border rounded px-2 py-1.5 text-fg
                       placeholder:text-fg-tertiary focus:border-border-strong outline-none transition"
          />
        </Section>

        {(prompt.sourceClusterId != null || sourceFork) && (
          <Section title="Source">
            {prompt.sourceClusterId != null && (
              <button
                type="button"
                onClick={() => {
                  setView("graph");
                  const id = parseInt(prompt.sourceClusterId!, 10);
                  if (!Number.isNaN(id)) selectCluster(id);
                }}
                className="text-xs text-fg-secondary hover:text-fg underline-offset-2
                           underline decoration-fg-tertiary hover:decoration-fg transition"
              >
                Cluster #{prompt.sourceClusterId} (jump to graph)
              </button>
            )}
            {sourceFork && (
              <button
                type="button"
                onClick={() => selectPrompt(sourceFork.id)}
                className="block text-xs text-fg-secondary hover:text-fg
                           underline-offset-2 underline decoration-fg-tertiary
                           hover:decoration-fg transition mt-1 text-left truncate max-w-full"
                title={sourceFork.text}
              >
                Forked from → {sourceFork.text.slice(0, 60) || "(empty prompt)"}
              </button>
            )}
          </Section>
        )}

        <Section title="Generation">
          <div className="flex items-center gap-2 flex-wrap">
            {generating ? (
              <>
                <button
                  type="button"
                  onClick={() => void cancelGenerate()}
                  className="text-xs text-fg-secondary hover:text-red-400 px-3 py-1
                             border border-border rounded transition"
                >
                  Cancel
                </button>
                <GenerationProgress />
              </>
            ) : (
              <>
                <ModelPicker value={model} onChange={setModel} />
                <button
                  type="button"
                  onClick={() => void startGenerate(prompt.id, { model })}
                  disabled={!text.trim()}
                  title={
                    !text.trim()
                      ? "Prompt text is empty"
                      : `Generate with ${MODEL_LABELS[model]} (${formatUsd(MODEL_COST_USD[model])}/image)`
                  }
                  className="text-xs text-bg bg-fg hover:bg-fg-secondary
                             disabled:opacity-40 disabled:cursor-not-allowed
                             px-3 py-1.5 rounded transition font-medium"
                >
                  Generate
                </button>
              </>
            )}
          </div>
          {generationError && !generating && (
            <p className="text-[11px] text-red-400 mt-2">{generationError}</p>
          )}
        </Section>

        <Section title="Runs">
          <RunsTable
            runs={runs}
            imagesById={imagesById}
            onSelectImage={selectImage}
            onRate={(runId, rating) => void rateRun(runId, rating)}
            onRerun={(run) =>
              void startGenerate(prompt.id, {
                model: run.model as GenerationModelId,
                seed: run.seed,
                steps: run.params.steps,
                height: run.params.height,
                width: run.params.width,
              })
            }
            onFork={async () => {
              const fork = await forkPrompt(prompt.id);
              if (fork) selectPrompt(fork.id);
            }}
          />
        </Section>

        <div className="pt-2">
          <ConfirmButton
            label="Delete prompt"
            confirmLabel="Click again to confirm — ⌘Z to undo"
            ariaLabel="Delete prompt"
            onConfirm={deleteWithUndo}
            className="text-xs"
          />
        </div>
      </div>
    </div>
  );
}


function GenerationProgress() {
  const active = useAtelier((s) => s.activeGeneration);
  if (!active) return null;
  const pct = active.totalSteps > 0
    ? Math.round((active.currentStep / active.totalSteps) * 100)
    : 0;
  const seconds = (active.elapsedMs / 1000).toFixed(1);
  return (
    <div className="flex-1 space-y-1">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-fg-secondary">
          Step {active.currentStep}/{active.totalSteps}
        </span>
        <span className="text-fg-tertiary font-mono">{seconds}s</span>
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

function RunsTable({
  runs,
  imagesById,
  onSelectImage,
  onRate,
  onRerun,
  onFork,
}: {
  runs: GenRun[] | null;
  imagesById: Record<string, import("@shared/contract").Image>;
  onSelectImage: (id: string) => void;
  onRate: (runId: string, rating: number | null) => void;
  onRerun: (run: GenRun) => void;
  onFork: () => void;
}) {
  const [filterModel, setFilterModel] = useState<"all" | GenerationModelId>("all");
  const [sort, setSort] = useState<"newest" | "rating" | "cheapest">("newest");

  const visible = useMemo(() => {
    if (!runs) return null;
    let r = runs;
    if (filterModel !== "all") r = r.filter((x) => x.model === filterModel);
    const sorted = [...r];
    if (sort === "newest") {
      sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } else if (sort === "rating") {
      sorted.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    } else {
      sorted.sort((a, b) => a.costUsd - b.costUsd);
    }
    return sorted;
  }, [runs, filterModel, sort]);

  if (runs === null) {
    return <p className="text-xs text-fg-tertiary italic">Loading…</p>;
  }
  if (runs.length === 0) {
    return <p className="text-xs text-fg-tertiary italic">No runs yet.</p>;
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[11px]">
        <span className="text-fg-tertiary">Filter</span>
        <select
          value={filterModel}
          onChange={(e) => setFilterModel(e.target.value as typeof filterModel)}
          className="bg-transparent border border-border rounded px-1.5 py-0.5
                     text-fg focus:border-border-strong outline-none"
        >
          <option value="all">All models</option>
          {GENERATION_MODELS.map((id) => (
            <option key={id} value={id}>
              {MODEL_LABELS[id]}
            </option>
          ))}
        </select>
        <span className="text-fg-tertiary ml-2">Sort</span>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
          className="bg-transparent border border-border rounded px-1.5 py-0.5
                     text-fg focus:border-border-strong outline-none"
        >
          <option value="newest">Newest</option>
          <option value="rating">Highest rated</option>
          <option value="cheapest">Cheapest</option>
        </select>
      </div>

      <div className="divide-y divide-border border border-border rounded overflow-hidden">
        {visible!.map((run) => (
          <RunRow
            key={run.id}
            run={run}
            image={run.outputImageId ? imagesById[run.outputImageId] ?? null : null}
            onSelectImage={onSelectImage}
            onRate={onRate}
            onRerun={onRerun}
            onFork={onFork}
          />
        ))}
      </div>
    </div>
  );
}

function RunRow({
  run,
  image,
  onSelectImage,
  onRate,
  onRerun,
  onFork,
}: {
  run: GenRun;
  image: import("@shared/contract").Image | null;
  onSelectImage: (id: string) => void;
  onRate: (runId: string, rating: number | null) => void;
  onRerun: (run: GenRun) => void;
  onFork: () => void;
}) {
  const params = run.params;
  const paramsLabel = [
    params.steps != null ? `${params.steps} steps` : null,
    params.height && params.width ? `${params.width}×${params.height}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex items-stretch gap-2 px-2 py-2 hover:bg-surface-active/40 transition">
      {image ? (
        <button
          type="button"
          onClick={() => onSelectImage(image.id)}
          className="shrink-0 w-14 h-14 rounded overflow-hidden border border-border
                     hover:border-border-strong transition"
          title={image.displayName ?? "Open in Gallery"}
        >
          <img
            src={`atelier://thumbnail/${image.hash}`}
            alt=""
            className="w-full h-full object-cover"
            draggable={false}
          />
        </button>
      ) : (
        <div className="shrink-0 w-14 h-14 rounded border border-border bg-bg" />
      )}
      <div className="flex-1 min-w-0 flex flex-col justify-between text-[11px]">
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="text-fg truncate">{MODEL_LABELS[run.model as GenerationModelId] ?? run.model}</span>
          <span className="text-fg-tertiary tabular-nums">{formatUsd(run.costUsd)}</span>
          <span className="text-fg-tertiary">·</span>
          <span className="text-fg-tertiary tabular-nums">seed {run.seed}</span>
        </div>
        <div className="flex items-baseline gap-2 text-fg-tertiary">
          {paramsLabel && <span>{paramsLabel}</span>}
          {paramsLabel && <span>·</span>}
          <span>{formatRelTs(run.createdAt)}</span>
        </div>
        <div className="flex items-center gap-2">
          <RatingStars value={run.rating} onChange={(v) => onRate(run.id, v)} />
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => onRerun(run)}
            className="text-fg-tertiary hover:text-fg transition"
            title="Generate again with the same params"
          >
            Re-run
          </button>
          <span className="text-fg-tertiary">·</span>
          <button
            type="button"
            onClick={onFork}
            className="text-fg-tertiary hover:text-fg transition"
            title="Duplicate this prompt as a new variant"
          >
            Fork
          </button>
        </div>
      </div>
    </div>
  );
}

function RatingStars({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  return (
    <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Rate this run">
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = value != null && n <= value;
        return (
          <button
            key={n}
            type="button"
            onClick={() => onChange(value === n ? null : n)}
            aria-checked={filled}
            role="radio"
            className={[
              "w-3.5 h-3.5 leading-none transition",
              filled ? "text-amber-400" : "text-fg-tertiary hover:text-fg",
            ].join(" ")}
            title={`${n} star${n === 1 ? "" : "s"}${value === n ? " (clear)" : ""}`}
          >
            {filled ? "★" : "☆"}
          </button>
        );
      })}
    </div>
  );
}

function formatRelTs(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diffMs = Date.now() - t;
  const min = Math.round(diffMs / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = new Date(t);
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

const MODEL_LABELS: Record<GenerationModelId, string> = {
  "fal-flux-schnell": "FLUX Schnell",
  "fal-flux-dev": "FLUX Dev",
  "fal-flux-pro": "FLUX Pro",
  "openai-gpt-image-2": "OpenAI gpt-image-2",
};

// Mirrors sidecar/atelier_sidecar/usage.py FLAT_PER_IMAGE_USD. Keep in sync.
const MODEL_COST_USD: Record<GenerationModelId, number> = {
  "fal-flux-schnell": 0.003,
  "fal-flux-dev": 0.025,
  "fal-flux-pro": 0.055,
  "openai-gpt-image-2": 0.040,
};

const MODEL_PICKER_KEY = "prompts.lastModel";

function ModelPicker({
  value,
  onChange,
}: {
  value: GenerationModelId;
  onChange: (id: GenerationModelId) => void;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as GenerationModelId)}
      className="text-[11px] bg-transparent border border-border rounded
                 px-2 py-1 text-fg hover:border-border-strong transition
                 focus:border-border-strong focus:outline-none"
      title="Generation model"
    >
      {GENERATION_MODELS.map((id) => (
        <option key={id} value={id}>
          {MODEL_LABELS[id]} · {formatUsd(MODEL_COST_USD[id])}
        </option>
      ))}
    </select>
  );
}

function useStoredModel(): [GenerationModelId, (id: GenerationModelId) => void] {
  const [v, setV] = useState<GenerationModelId>(() => {
    try {
      const raw = localStorage.getItem(MODEL_PICKER_KEY);
      if (raw && (GENERATION_MODELS as readonly string[]).includes(raw)) {
        return raw as GenerationModelId;
      }
    } catch {
      // best effort
    }
    return DEFAULT_GENERATION_MODEL;
  });
  function set(next: GenerationModelId) {
    setV(next);
    try { localStorage.setItem(MODEL_PICKER_KEY, next); } catch { /* ignore */ }
  }
  return [v, set];
}

function formatUsd(n: number): string {
  if (n < 0.01) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}
