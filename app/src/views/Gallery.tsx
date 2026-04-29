import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

import type { Image } from "@shared/contract";
import { useAtelier, type GalleryLayout, type GallerySort, type GallerySource } from "../state/store";

const SORT_OPTIONS: { value: GallerySort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "rating-desc", label: "Top rated" },
];

const SOURCE_OPTIONS: { value: GallerySource; label: string }[] = [
  { value: "all", label: "All" },
  { value: "ingested", label: "Ingested" },
  { value: "generated", label: "Generated" },
];

const RATING_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: "Any rating" },
  { value: 3, label: "★★★+" },
  { value: 4, label: "★★★★+" },
  { value: 5, label: "★★★★★" },
];

export function Gallery() {
  const imageOrder = useAtelier((s) => s.imageOrder);
  const imagesById = useAtelier((s) => s.imagesById);
  const selectedImageId = useAtelier((s) => s.selectedImageId);
  const selectImage = useAtelier((s) => s.selectImage);
  const ingest = useAtelier((s) => s.ingest);
  const pickAndIngestFolder = useAtelier((s) => s.pickAndIngestFolder);
  const filters = useAtelier((s) => s.filters);
  const setFilters = useAtelier((s) => s.setFilters);
  const searchResults = useAtelier((s) => s.searchResults);
  const searchQuery = useAtelier((s) => s.searchQuery);
  const clearSearch = useAtelier((s) => s.clearSearch);
  const layout = useAtelier((s) => s.galleryLayout);
  const setLayout = useAtelier((s) => s.setGalleryLayout);

  // When a search is active, override imageOrder with the ranked search hits.
  // Filter to ones we know about so we don't render holes.
  const effectiveOrder = searchResults
    ? searchResults
        .map((h) => h.imageHash)
        .filter((id) => imagesById[id])
    : imageOrder;

  const empty = effectiveOrder.length === 0 && !ingest?.active;
  const filtered = !empty || !!searchResults;

  return (
    <div className="h-full flex flex-col">
      <Toolbar
        filters={filters}
        onChange={setFilters}
        showFilters={filtered}
        searching={!!searchResults}
        searchQuery={searchQuery}
        searchHitCount={effectiveOrder.length}
        clearSearch={clearSearch}
        layout={layout}
        onLayoutChange={setLayout}
      />

      <div className="flex-1 min-h-0 flex flex-col">
        {empty ? (
          <div className="h-full flex items-center justify-center px-6">
            <div className="max-w-md text-center space-y-3">
              {searchResults ? (
                <>
                  <p className="text-sm text-fg-secondary">No matches.</p>
                  <p className="text-xs text-fg-tertiary">
                    Try a different query, or{" "}
                    <button
                      type="button"
                      onClick={clearSearch}
                      className="text-fg underline-offset-2 underline decoration-fg-tertiary hover:decoration-fg"
                    >
                      clear the search
                    </button>
                    .
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm text-fg-secondary">
                    Drop a folder of images to begin.
                  </p>
                  <p className="text-xs text-fg-tertiary">
                    Or use{" "}
                    <button
                      type="button"
                      onClick={pickAndIngestFolder}
                      className="text-fg underline-offset-2 underline decoration-fg-tertiary hover:decoration-fg"
                    >
                      Open folder…
                    </button>
                    {" "}to browse.
                  </p>
                </>
              )}
            </div>
          </div>
        ) : layout === "grid" ? (
          <GridView
            ids={effectiveOrder}
            imagesById={imagesById}
            selectedImageId={selectedImageId}
            onSelect={selectImage}
          />
        ) : (
          <ListView
            ids={effectiveOrder}
            imagesById={imagesById}
            selectedImageId={selectedImageId}
            onSelect={selectImage}
          />
        )}
      </div>
    </div>
  );
}

function RatingBadge({ value }: { value: number }) {
  return (
    <div className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/60 text-[10px] text-fg flex items-center gap-0.5">
      <span className="text-accent">●</span>
      {value}
    </div>
  );
}

function GridView({
  ids,
  imagesById,
  selectedImageId,
  onSelect,
}: {
  ids: string[];
  imagesById: Record<string, Image>;
  selectedImageId: string | null;
  onSelect: (id: string | null) => void;
}) {
  return (
    <div className="flex-1 overflow-auto p-6">
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}
      >
        {ids.map((id) => {
          const image = imagesById[id];
          if (!image) return null;
          const selected = id === selectedImageId;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(selected ? null : id)}
              className={[
                "relative aspect-square overflow-hidden rounded-md bg-bg-elevated",
                "border transition group",
                selected
                  ? "border-accent ring-1 ring-accent/40"
                  : "border-border hover:border-border-strong",
              ].join(" ")}
            >
              <img
                src={`atelier://thumbnail/${image.hash}`}
                alt=""
                className="w-full h-full object-cover"
                loading="lazy"
                draggable={false}
              />
              {image.userRating != null && image.userRating > 0 && (
                <RatingBadge value={image.userRating} />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type ListSortColumn = "name" | "source" | "dimensions" | "rating" | "added";
type ListSortDirection = "asc" | "desc";

const LIST_SORT_KEY = "atelier.listSort";

function readListSort(): { column: ListSortColumn; direction: ListSortDirection } {
  try {
    const raw = localStorage.getItem(LIST_SORT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === "object" &&
        ["name", "source", "dimensions", "rating", "added"].includes(parsed.column) &&
        ["asc", "desc"].includes(parsed.direction)
      ) {
        return parsed;
      }
    }
  } catch {
    // fall through
  }
  return { column: "added", direction: "desc" };
}

function writeListSort(s: { column: ListSortColumn; direction: ListSortDirection }): void {
  try { localStorage.setItem(LIST_SORT_KEY, JSON.stringify(s)); } catch { /* best effort */ }
}

function compareForListSort(
  a: Image,
  b: Image,
  column: ListSortColumn,
  direction: ListSortDirection,
): number {
  const dir = direction === "asc" ? 1 : -1;
  switch (column) {
    case "name": {
      const an = (a.displayName || filenameFromPath(a.path) || a.hash).toLowerCase();
      const bn = (b.displayName || filenameFromPath(b.path) || b.hash).toLowerCase();
      return an.localeCompare(bn) * dir;
    }
    case "source":
      return a.source.localeCompare(b.source) * dir;
    case "dimensions": {
      const aw = (a.width ?? 0) * (a.height ?? 0);
      const bw = (b.width ?? 0) * (b.height ?? 0);
      return (aw - bw) * dir;
    }
    case "rating":
      return ((a.userRating ?? -1) - (b.userRating ?? -1)) * dir;
    case "added":
    default:
      return a.createdAt.localeCompare(b.createdAt) * dir;
  }
}

const LIST_ROW_HEIGHT = 57; // 40px thumb + py-1.5 + 1px border, ~57px total
const LIST_ROW_TEMPLATE = "40px 1.6fr 88px 90px 56px 1fr 78px";

function ListView({
  ids,
  imagesById,
  selectedImageId,
  onSelect,
}: {
  ids: string[];
  imagesById: Record<string, Image>;
  selectedImageId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const [sort, setSort] = useState(readListSort);
  const scrollRef = useRef<HTMLDivElement>(null);

  function clickHeader(column: ListSortColumn) {
    setSort((cur) => {
      const next: { column: ListSortColumn; direction: ListSortDirection } =
        cur.column === column
          ? { column, direction: cur.direction === "asc" ? "desc" : "asc" }
          : { column, direction: column === "name" ? "asc" : "desc" };
      writeListSort(next);
      return next;
    });
  }

  // Stable sorted view; rebuilt only when ids/imagesById/sort change.
  const sortedIds = useMemo(() => {
    return [...ids].sort((aId, bId) => {
      const a = imagesById[aId];
      const b = imagesById[bId];
      if (!a || !b) return 0;
      return compareForListSort(a, b, sort.column, sort.direction);
    });
  }, [ids, imagesById, sort.column, sort.direction]);

  const virtualizer = useVirtualizer({
    count: sortedIds.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LIST_ROW_HEIGHT,
    overscan: 8,
  });

  return (
    <div ref={scrollRef} className="flex-1 overflow-auto px-3 py-2">
      <div role="table" className="text-xs">
        <div
          role="row"
          className="grid gap-3 px-3 py-1.5 text-[10px] uppercase tracking-wide text-fg-tertiary
                     border-b border-border sticky top-0 bg-bg z-[1]"
          style={{ gridTemplateColumns: LIST_ROW_TEMPLATE }}
        >
          <span />
          <SortHeader column="name" sort={sort} onClick={clickHeader}>
            Name
          </SortHeader>
          <SortHeader column="source" sort={sort} onClick={clickHeader}>
            Source
          </SortHeader>
          <SortHeader column="dimensions" sort={sort} onClick={clickHeader}>
            Dimensions
          </SortHeader>
          <SortHeader column="rating" sort={sort} onClick={clickHeader} align="right">
            Rating
          </SortHeader>
          <span>Tags</span>
          <SortHeader column="added" sort={sort} onClick={clickHeader} align="right">
            Added
          </SortHeader>
        </div>

        <div
          role="rowgroup"
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((vRow) => {
            const id = sortedIds[vRow.index];
            if (!id) return null;
            const image = imagesById[id];
            if (!image) return null;
            const selected = id === selectedImageId;
            return (
              <button
                role="row"
                key={id}
                type="button"
                onClick={() => onSelect(selected ? null : id)}
                className={[
                  "w-full grid gap-3 items-center px-3 py-1.5 rounded text-left transition",
                  "border-b border-border/60",
                  selected
                    ? "bg-surface-active text-fg"
                    : "text-fg-secondary hover:bg-surface-hover hover:text-fg",
                ].join(" ")}
                style={{
                  gridTemplateColumns: LIST_ROW_TEMPLATE,
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${vRow.size}px`,
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                <div className="w-10 h-10 rounded overflow-hidden bg-bg-elevated border border-border shrink-0">
                  <img
                    src={`atelier://thumbnail/${image.hash}`}
                    alt=""
                    className="w-full h-full object-cover"
                    loading="lazy"
                    draggable={false}
                  />
                </div>

                <div className="min-w-0">
                  <p className="text-fg truncate">
                    {image.displayName || filenameFromPath(image.path) || image.hash.slice(0, 12)}
                  </p>
                  <p className="text-[10px] text-fg-tertiary truncate">
                    {image.description || filenameFromPath(image.path)}
                  </p>
                </div>

                <span className="text-[11px] text-fg-tertiary capitalize">{image.source}</span>

                <span className="text-[11px] text-fg-tertiary tabular-nums">
                  {image.width}×{image.height}
                </span>

                <span className="text-[11px] text-right tabular-nums">
                  {image.userRating != null && image.userRating > 0 ? (
                    <span className="text-accent">★ {image.userRating}</span>
                  ) : (
                    <span className="text-fg-tertiary">—</span>
                  )}
                </span>

                <div className="min-w-0 flex flex-wrap gap-1 overflow-hidden">
                  {(image.userTags ?? []).slice(0, 3).map((t) => (
                    <span
                      key={t}
                      className="text-[10px] px-1 py-0 rounded bg-accent/10 border border-accent/40 text-fg"
                    >
                      {t}
                    </span>
                  ))}
                  {(image.userTags?.length ?? 0) > 3 && (
                    <span className="text-[10px] text-fg-tertiary">
                      +{(image.userTags?.length ?? 0) - 3}
                    </span>
                  )}
                </div>

                <span className="text-[11px] text-fg-tertiary text-right tabular-nums">
                  {formatRelative(image.createdAt)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SortHeader({
  column,
  sort,
  onClick,
  align,
  children,
}: {
  column: ListSortColumn;
  sort: { column: ListSortColumn; direction: ListSortDirection };
  onClick: (column: ListSortColumn) => void;
  align?: "left" | "right";
  children: React.ReactNode;
}) {
  const active = sort.column === column;
  return (
    <button
      type="button"
      onClick={() => onClick(column)}
      className={[
        "inline-flex items-center gap-1 text-[10px] uppercase tracking-wide transition",
        active ? "text-fg" : "text-fg-tertiary hover:text-fg-secondary",
        align === "right" ? "justify-end" : "justify-start",
      ].join(" ")}
    >
      <span>{children}</span>
      <span className={`text-[9px] transition ${active ? "opacity-100" : "opacity-0"}`}>
        {sort.direction === "asc" ? "▲" : "▼"}
      </span>
    </button>
  );
}

function filenameFromPath(p: string | null | undefined): string {
  if (!p) return "";
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = Date.now() - t;
  const m = 60 * 1000;
  const h = 60 * m;
  const d = 24 * h;
  if (diff < m) return "just now";
  if (diff < h) return `${Math.round(diff / m)}m`;
  if (diff < d) return `${Math.round(diff / h)}h`;
  if (diff < 7 * d) return `${Math.round(diff / d)}d`;
  return new Date(iso).toLocaleDateString();
}

function Toolbar({
  filters,
  onChange,
  showFilters,
  searching,
  searchQuery,
  searchHitCount,
  clearSearch,
  layout,
  onLayoutChange,
}: {
  filters: ReturnType<typeof useAtelier.getState>["filters"];
  onChange: (patch: Partial<ReturnType<typeof useAtelier.getState>["filters"]>) => void;
  showFilters: boolean;
  searching: boolean;
  searchQuery: string;
  searchHitCount: number;
  clearSearch: () => void;
  layout: GalleryLayout;
  onLayoutChange: (layout: GalleryLayout) => void;
}) {
  if (!showFilters) return null;
  return (
    <div className="shrink-0 flex flex-col border-b border-border">
      <div className="h-10 flex items-center gap-3 px-6 text-xs">
        <SearchInput />
        <span className="flex-1" />
        <LayoutToggle value={layout} onChange={onLayoutChange} />
        <Select
          label="Sort"
          value={filters.sort}
          options={SORT_OPTIONS}
          onChange={(v) => onChange({ sort: v as GallerySort })}
        />
        <Select
          label="Source"
          value={filters.source}
          options={SOURCE_OPTIONS}
          onChange={(v) => onChange({ source: v as GallerySource })}
        />
        <Select
          label="Rating"
          value={filters.minRating == null ? "any" : String(filters.minRating)}
          options={RATING_OPTIONS.map((o) => ({
            value: o.value == null ? "any" : String(o.value),
            label: o.label,
          }))}
          onChange={(v) => onChange({ minRating: v === "any" ? null : Number(v) })}
        />
      </div>
      {searching && (
        <div className="h-7 flex items-center gap-2 px-6 border-t border-border bg-bg-elevated text-[11px]">
          <span className="text-fg-tertiary">
            {searchQuery
              ? <>Showing {searchHitCount} matches for <span className="text-fg-secondary">"{searchQuery}"</span></>
              : <>Showing {searchHitCount} similar</>
            }
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={clearSearch}
            className="text-fg-secondary hover:text-fg transition"
          >
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

function LayoutToggle({
  value,
  onChange,
}: {
  value: GalleryLayout;
  onChange: (v: GalleryLayout) => void;
}) {
  return (
    <div className="flex rounded border border-border overflow-hidden">
      <button
        type="button"
        onClick={() => onChange("grid")}
        title="Grid view"
        aria-pressed={value === "grid"}
        className={[
          "px-2 py-0.5 text-fg-tertiary transition",
          value === "grid" ? "bg-surface-active text-fg" : "hover:text-fg",
        ].join(" ")}
      >
        Grid
      </button>
      <button
        type="button"
        onClick={() => onChange("list")}
        title="List view"
        aria-pressed={value === "list"}
        className={[
          "px-2 py-0.5 text-fg-tertiary transition border-l border-border",
          value === "list" ? "bg-surface-active text-fg" : "hover:text-fg",
        ].join(" ")}
      >
        List
      </button>
    </div>
  );
}

function SearchInput() {
  const searchByText = useAtelier((s) => s.searchByText);
  const searchQuery = useAtelier((s) => s.searchQuery);
  const clearSearch = useAtelier((s) => s.clearSearch);

  const [draft, setDraft] = useState(searchQuery);

  // sync external clears
  useEffect(() => { setDraft(searchQuery); }, [searchQuery]);

  return (
    <input
      type="text"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          if (!draft.trim()) clearSearch();
          else void searchByText(draft);
        } else if (e.key === "Escape") {
          setDraft("");
          clearSearch();
        }
      }}
      placeholder="Search by description, mood, style… ↵"
      className="selectable w-72 text-xs bg-transparent
                 border border-border rounded px-2 py-1 text-fg
                 placeholder:text-fg-tertiary
                 focus:border-border-strong focus:outline-none transition"
    />
  );
}

function Select<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: { value: V; label: string }[];
  onChange: (v: V) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-fg-tertiary">
      <span>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        className="bg-transparent border border-border rounded px-1.5 py-0.5 text-fg
                   hover:border-border-strong focus:border-border-strong outline-none transition"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-bg-elevated text-fg">
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
