import { useEffect, useState } from "react";

import type { Concept, GraphCluster, Image } from "@shared/contract";
import { useAtelier } from "../state/store";
import { Section } from "./Section";

export function ContextualPanel() {
  const selectedImageId = useAtelier((s) => s.selectedImageId);
  const selectedClusterId = useAtelier((s) => s.selectedClusterId);
  const image = useAtelier((s) =>
    s.selectedImageId ? s.imagesById[s.selectedImageId] : null,
  );
  const cluster = useAtelier((s) =>
    s.selectedClusterId != null
      ? s.graphLayout?.clusters.find((c) => c.clusterId === s.selectedClusterId) ?? null
      : null,
  );

  if (selectedImageId && image) {
    return (
      <aside
        key={selectedImageId}
        className="w-[320px] shrink-0 border-l border-border bg-bg-elevated overflow-y-auto"
      >
        <ImageDetail image={image} />
      </aside>
    );
  }

  if (cluster) {
    return (
      <aside
        key={`cluster-${cluster.clusterId}`}
        className="w-[320px] shrink-0 border-l border-border bg-bg-elevated overflow-y-auto"
      >
        <ClusterDetail cluster={cluster} />
      </aside>
    );
  }

  return null;
}

function ClusterDetail({ cluster }: { cluster: GraphCluster }) {
  const selectImage = useAtelier((s) => s.selectImage);
  const selectCluster = useAtelier((s) => s.selectCluster);
  const suggest = useAtelier((s) => s.suggestPromptsFromImages);
  const createPrompt = useAtelier((s) => s.createPrompt);
  const setView = useAtelier((s) => s.setView);
  const selectPrompt = useAtelier((s) => s.selectPrompt);
  const pushToast = useAtelier((s) => s.pushToast);

  const [drafts, setDrafts] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);

  // Reset drafts when the selected cluster changes.
  useEffect(() => {
    setDrafts(null);
  }, [cluster.clusterId]);

  async function onSuggest() {
    setLoading(true);
    try {
      const next = await suggest({
        imageHashes: cluster.representativeHashes,
        concepts: cluster.dominantConcepts,
        count: 3,
      });
      setDrafts(next);
    } catch (err) {
      pushToast("error", `Suggest failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }

  async function onSaveDraft(draft: string) {
    const created = await createPrompt({
      text: draft,
      sourceClusterId: String(cluster.clusterId),
    });
    setView("prompts");
    selectPrompt(created.id);
    pushToast("success", "Prompt saved.");
  }

  return (
    <div className="space-y-4 p-4">
      <header className="space-y-1">
        <h2 className="text-sm font-medium text-fg">{cluster.name}</h2>
        <p className="text-[11px] text-fg-tertiary">
          {cluster.imageHashes.length} images · cluster #{cluster.clusterId}
        </p>
      </header>

      <Section title="Representatives">
        <div className="grid grid-cols-3 gap-1.5">
          {cluster.representativeHashes.map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => {
                selectImage(h);
                selectCluster(null);
              }}
              className="aspect-square overflow-hidden rounded border border-border
                         hover:border-border-strong transition"
            >
              <img
                src={`atelier://thumbnail/${h}`}
                alt=""
                className="w-full h-full object-cover"
                draggable={false}
              />
            </button>
          ))}
        </div>
      </Section>

      {cluster.dominantConcepts.length > 0 && (
        <Section title="Dominant concepts">
          <div className="flex flex-wrap gap-1">
            {cluster.dominantConcepts.map((c) => (
              <ConceptChip key={`${c.kind}:${c.term}`} concept={c} />
            ))}
          </div>
        </Section>
      )}

      <Section title="Suggested prompts">
        {drafts == null ? (
          <button
            type="button"
            onClick={onSuggest}
            disabled={loading || cluster.dominantConcepts.length === 0}
            className="w-full text-xs text-fg-secondary hover:text-fg
                       disabled:text-fg-tertiary disabled:cursor-not-allowed py-1.5
                       border border-border rounded transition"
          >
            {loading ? "Generating…" : "Suggest prompts from this cluster"}
          </button>
        ) : (
          <div className="space-y-1.5">
            {drafts.map((draft, i) => (
              <DraftRow key={i} draft={draft} onSave={() => onSaveDraft(draft)} />
            ))}
            <button
              type="button"
              onClick={onSuggest}
              disabled={loading}
              className="w-full text-[11px] text-fg-tertiary hover:text-fg-secondary
                         disabled:opacity-50 transition"
            >
              {loading ? "Regenerating…" : "Regenerate"}
            </button>
          </div>
        )}
      </Section>
    </div>
  );
}

function DraftRow({ draft, onSave }: { draft: string; onSave: () => void }) {
  return (
    <div className="flex items-start gap-2 p-2 rounded border border-border bg-bg">
      <p className="flex-1 text-xs text-fg leading-relaxed">{draft}</p>
      <button
        type="button"
        onClick={onSave}
        title="Save to Prompt Library"
        className="shrink-0 text-[11px] text-fg-secondary hover:text-fg
                   px-2 py-0.5 border border-border hover:border-border-strong
                   rounded transition"
      >
        Save
      </button>
    </div>
  );
}

function ImageDetail({ image }: { image: Image }) {
  return (
    <div className="space-y-4 p-4">
      <div className="overflow-hidden rounded-md border border-border bg-bg">
        <img
          src={`atelier://thumbnail/${image.hash}`}
          alt=""
          className="w-full max-h-80 object-contain"
          draggable={false}
        />
      </div>

      {image.displayName && (
        <h2 className="text-sm font-medium text-fg leading-snug">
          {image.displayName}
        </h2>
      )}

      <Section title="Description">
        {image.description ? (
          <p className="text-xs text-fg leading-relaxed">{image.description}</p>
        ) : (
          <p className="text-xs text-fg-tertiary italic">No description yet.</p>
        )}
      </Section>

      {image.concepts && image.concepts.length > 0 && (
        <Section title="Concepts">
          <div className="flex flex-wrap gap-1">
            {image.concepts.map((c) => (
              <ConceptChip key={`${c.kind}:${c.term}`} concept={c} />
            ))}
          </div>
        </Section>
      )}

      <Section title="Actions">
        <FindSimilarButton imageHash={image.hash} />
      </Section>

      <Section title="Rating">
        <RatingEditor image={image} />
      </Section>

      <Section title="Notes">
        <NotesEditor image={image} />
      </Section>

      <Section title="Tags">
        <TagsEditor image={image} />
      </Section>

      <Section title="File">
        <KV label="Source" value={image.source} />
        <KV label="Dimensions" value={`${image.width} × ${image.height}`} />
        <KV label="Bytes" value={formatBytes(image.bytes)} />
        <KV label="Hash" value={image.hash.slice(0, 16) + "…"} mono />
      </Section>

      <DeleteButton image={image} />
    </div>
  );
}

function ConceptChip({ concept }: { concept: Concept }) {
  const searchByText = useAtelier((s) => s.searchByText);
  return (
    <button
      type="button"
      onClick={() => void searchByText(concept.term)}
      title={`Search images similar to "${concept.term}"`}
      className="inline-flex items-center text-[11px] px-1.5 py-0.5 rounded
                 bg-surface-hover border border-border text-fg-secondary
                 hover:text-fg hover:border-border-strong transition cursor-pointer"
    >
      {concept.term}
    </button>
  );
}

function FindSimilarButton({ imageHash }: { imageHash: string }) {
  const searchByImage = useAtelier((s) => s.searchByImage);
  const engines = useAtelier((s) => s.engines);
  const clipReady = engines.find((e) => e.id === "clip-vit-b32")?.status !== "not_installed";
  return (
    <button
      type="button"
      disabled={!clipReady}
      onClick={() => void searchByImage(imageHash)}
      title={clipReady ? "Find images similar to this one" : "Install CLIP to enable similarity search"}
      className="w-full text-xs text-fg-secondary hover:text-fg disabled:text-fg-tertiary
                 disabled:cursor-not-allowed py-1.5
                 border border-border rounded transition"
    >
      Find similar
    </button>
  );
}

function RatingEditor({ image }: { image: Image }) {
  const updateImageMeta = useAtelier((s) => s.updateImageMeta);
  const pushUndo = useAtelier((s) => s.pushUndo);
  const value = image.userRating ?? 0;

  function setRating(next: number) {
    const newRating = next === value ? null : next;
    const before = image.userRating ?? null;
    void updateImageMeta(image.id, { userRating: newRating });
    pushUndo({
      label: "Rating",
      undo: () => updateImageMeta(image.id, { userRating: before }),
      redo: () => updateImageMeta(image.id, { userRating: newRating }),
    });
  }

  return (
    <div className="flex items-center gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          onClick={() => setRating(n)}
          className="text-sm leading-none transition"
          aria-label={`Rate ${n}`}
        >
          <span className={n <= value ? "text-accent" : "text-fg-tertiary hover:text-fg-secondary"}>
            ●
          </span>
        </button>
      ))}
      {value > 0 && (
        <button
          type="button"
          onClick={() => setRating(value)}
          className="ml-2 text-[10px] text-fg-tertiary hover:text-fg transition"
        >
          clear
        </button>
      )}
    </div>
  );
}

function NotesEditor({ image }: { image: Image }) {
  const updateImageMeta = useAtelier((s) => s.updateImageMeta);
  const pushUndo = useAtelier((s) => s.pushUndo);
  const [draft, setDraft] = useState(image.userNotes ?? "");

  // sync external updates (e.g. switching images) into the local draft
  useEffect(() => {
    setDraft(image.userNotes ?? "");
  }, [image.id, image.userNotes]);

  return (
    <textarea
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft.trim() ? draft : null;
        const before = image.userNotes ?? null;
        if (next !== before) {
          void updateImageMeta(image.id, { userNotes: next });
          pushUndo({
            label: "Notes",
            undo: () => updateImageMeta(image.id, { userNotes: before }),
            redo: () => updateImageMeta(image.id, { userNotes: next }),
          });
        }
      }}
      placeholder="—"
      rows={3}
      className="selectable w-full resize-y text-xs bg-transparent
                 border border-border rounded px-2 py-1.5 text-fg
                 placeholder:text-fg-tertiary
                 focus:border-border-strong focus:outline-none transition"
    />
  );
}

function TagsEditor({ image }: { image: Image }) {
  const updateImageMeta = useAtelier((s) => s.updateImageMeta);
  const pushUndo = useAtelier((s) => s.pushUndo);
  const [draft, setDraft] = useState("");
  const tags = image.userTags ?? [];

  function addTag(raw: string) {
    const tag = raw.trim().toLowerCase();
    if (!tag || tags.includes(tag)) return;
    const before = tags;
    const after = [...tags, tag];
    void updateImageMeta(image.id, { userTags: after });
    pushUndo({
      label: `Add tag '${tag}'`,
      undo: () => updateImageMeta(image.id, { userTags: before }),
      redo: () => updateImageMeta(image.id, { userTags: after }),
    });
  }

  function removeTag(tag: string) {
    const before = tags;
    const after = tags.filter((t) => t !== tag);
    void updateImageMeta(image.id, { userTags: after });
    pushUndo({
      label: `Remove tag '${tag}'`,
      undo: () => updateImageMeta(image.id, { userTags: before }),
      redo: () => updateImageMeta(image.id, { userTags: after }),
    });
  }

  return (
    <div>
      <div className="flex flex-wrap gap-1 mb-1.5">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded
                       bg-accent/10 border border-accent/40 text-fg"
          >
            {tag}
            <button
              type="button"
              onClick={() => removeTag(tag)}
              className="text-fg-tertiary hover:text-fg-secondary"
              aria-label={`Remove tag ${tag}`}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            addTag(draft);
            setDraft("");
          } else if (e.key === "Backspace" && draft === "" && tags.length > 0) {
            removeTag(tags[tags.length - 1]);
          }
        }}
        onBlur={() => {
          if (draft.trim()) {
            addTag(draft);
            setDraft("");
          }
        }}
        placeholder="add tag, ↵"
        className="selectable w-full text-xs bg-transparent
                   border border-border rounded px-2 py-1 text-fg
                   placeholder:text-fg-tertiary
                   focus:border-border-strong focus:outline-none transition"
      />
    </div>
  );
}

function DeleteButton({ image }: { image: Image }) {
  const deleteImage = useAtelier((s) => s.deleteImage);
  return (
    <button
      type="button"
      onClick={() => {
        if (confirm("Delete this image from the project?")) {
          void deleteImage(image.id);
        }
      }}
      className="w-full text-xs text-fg-tertiary hover:text-red-400 py-1.5
                 border border-border rounded transition"
    >
      Delete from project
    </button>
  );
}

function KV({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex text-xs">
      <span className="w-20 shrink-0 text-fg-tertiary">{label}</span>
      <span className={mono ? "selectable font-mono text-fg-secondary" : "selectable text-fg-secondary"}>
        {value}
      </span>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
