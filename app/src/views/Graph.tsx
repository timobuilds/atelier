import { useEffect, useMemo, useRef, useState } from "react";
import ForceGraph2D, { type ForceGraphMethods } from "react-force-graph-2d";

import type { GlobalSearchHit, GraphLayout } from "@shared/contract";
import { useAtelier } from "../state/store";

interface FGNode {
  id: string;
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  clusterId: number;
  hash: string;
  degree: number;
  projectId: string | null;
}

interface FGLink {
  source: string;
  target: string;
  score: number;
}

const POSITION_SCALE = 420;

// Every node is a small thumbnail by default. Hubs grow slightly with degree.
const NODE_RADIUS_MIN = 6;
const NODE_RADIUS_MAX = 10;

// Hover bubble: world-radius circle that pops up with the image.
const HOVER_BUBBLE_RADIUS = 22;

const CLUSTER_PALETTE = [
  "#5db7a0",
  "#c2a26b",
  "#8a7fb8",
  "#cf8a7f",
  "#7fa9cf",
  "#a8c27f",
  "#cf7fa9",
  "#7fcfa9",
  "#d8b14b",
  "#a07fcf",
];

const PROJECT_PALETTE = [
  "#5db7a0",
  "#cf8a7f",
  "#7fa9cf",
  "#c2a26b",
  "#8a7fb8",
  "#a8c27f",
  "#cf7fa9",
  "#d8b14b",
  "#7fcfa9",
  "#a07fcf",
];

export function Graph() {
  const layout = useAtelier((s) => s.graphLayout);
  const loading = useAtelier((s) => s.graphLoading);
  const error = useAtelier((s) => s.graphError);
  const refresh = useAtelier((s) => s.refreshGraphLayout);
  const selectImage = useAtelier((s) => s.selectImage);
  const selectCluster = useAtelier((s) => s.selectCluster);
  const selectedImageId = useAtelier((s) => s.selectedImageId);
  const selectedClusterId = useAtelier((s) => s.selectedClusterId);
  const ingest = useAtelier((s) => s.ingest);
  const pickAndIngestFolder = useAtelier((s) => s.pickAndIngestFolder);
  const graphScope = useAtelier((s) => s.graphScope);
  const setGraphScope = useAtelier((s) => s.setGraphScope);
  const projects = useAtelier((s) => s.projects);
  const switchProject = useAtelier((s) => s.switchProject);

  const activeProjectId = useAtelier((s) => s.activeProjectId);
  useEffect(() => {
    // Only auto-refresh on project switch when we're scoped to a project; the
    // global view doesn't change with the active project.
    if (graphScope === "project") void refresh();
  }, [refresh, activeProjectId, graphScope]);

  // Global-mode text search → set of matching image hashes used by the canvas
  // to dim everything else. Cleared when scope flips back to project.
  const [searchHits, setSearchHits] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (graphScope !== "all") setSearchHits(null);
  }, [graphScope]);

  useEffect(() => {
    if (ingest && !ingest.active) void refresh();
  }, [ingest, refresh]);

  const clusterColor = useMemo(() => {
    const map = new Map<number, string>();
    if (!layout) return map;
    let i = 0;
    for (const c of layout.clusters) {
      map.set(c.clusterId, CLUSTER_PALETTE[i % CLUSTER_PALETTE.length]);
      i++;
    }
    return map;
  }, [layout?.clusters]);

  // Stable project color map keyed by project id, ordered by createdAt.
  const projectColor = useMemo(() => {
    const map = new Map<string, string>();
    projects.forEach((p, i) => {
      map.set(p.id, PROJECT_PALETTE[i % PROJECT_PALETTE.length]);
    });
    return map;
  }, [projects]);

  if (error) {
    return (
      <div className="h-full flex items-center justify-center px-6">
        <div className="text-center space-y-2">
          <p className="text-sm text-red-400">{error}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="text-xs text-fg-secondary hover:text-fg px-3 py-1 border border-border rounded transition"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!layout || layout.nodes.length === 0) {
    return (
      <div className="h-full flex items-center justify-center px-6">
        <div className="max-w-md text-center space-y-3">
          <p className="text-sm text-fg-secondary">
            {loading ? "Computing layout…" : "Drop a folder of images to begin."}
          </p>
          {!loading && (
            <p className="text-xs text-fg-tertiary">
              Or use{" "}
              <button
                type="button"
                onClick={pickAndIngestFolder}
                className="text-fg underline-offset-2 underline decoration-fg-tertiary hover:decoration-fg"
              >
                Open folder…
              </button>
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full relative">
      <GraphCanvas
        layout={layout}
        clusterColor={clusterColor}
        projectColor={projectColor}
        scope={layout.scope}
        selectedImageId={selectedImageId}
        selectedClusterId={selectedClusterId}
        searchHits={searchHits}
        onSelectNode={async (hash, clusterId, projectId) => {
          // In global mode, clicking a node from another project pivots to it
          // so the contextual panel can render the image's data.
          if (layout.scope === "all" && projectId && projectId !== activeProjectId) {
            await switchProject(projectId);
          }
          selectImage(hash);
          selectCluster(clusterId >= 0 ? clusterId : null);
        }}
        onSelectCluster={(clusterId) => {
          selectImage(null);
          selectCluster(clusterId);
        }}
        onSelectEmpty={() => {
          selectImage(null);
          selectCluster(null);
        }}
      />
      <ScopeToggle
        scope={graphScope}
        onChange={setGraphScope}
        projects={projects}
        projectColor={projectColor}
        layoutScope={layout.scope}
      />
      {layout.scope === "all" && (
        <GlobalSearchBar
          onResults={(hashes) => setSearchHits(hashes)}
          activeCount={searchHits?.size ?? null}
        />
      )}
      <FloatingToolbar
        loading={loading}
        nodeCount={layout.nodes.length}
        clusterCount={layout.clusters.length}
        edgeCount={layout.edges.length}
        onRecompute={() => void refresh()}
      />
    </div>
  );
}

function GraphCanvas({
  layout,
  clusterColor,
  projectColor,
  scope,
  selectedImageId,
  selectedClusterId,
  searchHits,
  onSelectNode,
  onSelectCluster,
  onSelectEmpty,
}: {
  layout: GraphLayout;
  clusterColor: Map<number, string>;
  projectColor: Map<string, string>;
  scope: "project" | "all";
  selectedImageId: string | null;
  selectedClusterId: number | null;
  searchHits: Set<string> | null;
  onSelectNode: (hash: string, clusterId: number, projectId: string | null) => void;
  onSelectCluster: (clusterId: number) => void;
  onSelectEmpty: () => void;
}) {
  const fgRef = useRef<ForceGraphMethods<FGNode, FGLink>>();
  const containerRef = useRef<HTMLDivElement>(null);
  const imagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  // Live label hit boxes in graph (world) space — updated each render frame.
  const labelHitsRef = useRef<Array<{ x: number; y: number; w: number; h: number; clusterId: number }>>([]);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const { data, neighbors, maxDegree } = useMemo(() => buildForceData(layout), [layout]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;

    const targetCentroids = new Map<number, { x: number; y: number }>();
    for (const c of layout.clusters) {
      targetCentroids.set(c.clusterId, {
        x: c.centroid[0] * POSITION_SCALE,
        y: c.centroid[1] * POSITION_SCALE,
      });
    }
    fg.d3Force("cluster", clusterCentroidForce(targetCentroids, 0.06));

    // Spacious Obsidian-style spread.
    const link = fg.d3Force("link") as { distance?: (n: number) => unknown } | null;
    if (link?.distance) link.distance(70);
    const charge = fg.d3Force("charge") as { strength?: (n: number) => unknown } | null;
    if (charge?.strength) charge.strength(-70);

    fg.d3ReheatSimulation?.();
  }, [layout.projectId, layout.nodes.length, layout.clusters]);

  // Honour prefers-reduced-motion: park the simulation immediately so users
  // who've opted out of motion don't see continuous force-driven movement.
  // Re-react to OS-level toggling.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    function apply() {
      const fg = fgRef.current;
      if (!fg) return;
      if (mq.matches) {
        fg.pauseAnimation?.();
      } else {
        fg.resumeAnimation?.();
      }
    }
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [layout.projectId]);

  useEffect(() => {
    if (!fgRef.current) return;
    const id = setTimeout(() => fgRef.current?.zoomToFit(400, 80), 200);
    return () => clearTimeout(id);
  }, [layout.projectId, layout.nodes.length]);

  // Always preload thumbnails — the hover bubble uses them.
  useEffect(() => {
    for (const node of layout.nodes) {
      if (imagesRef.current.has(node.imageHash)) continue;
      const img = new Image();
      img.src = `atelier://thumbnail/${node.imageHash}`;
      imagesRef.current.set(node.imageHash, img);
    }
  }, [layout]);

  // What's "lit": hovered + neighbors, OR selected image + neighbors,
  // OR selected cluster's members. Otherwise everything is lit.
  // Active global search overrides everything else — only matching hashes
  // stay lit until the user clears the query.
  const litIds = useMemo<Set<string> | null>(() => {
    if (searchHits) return searchHits;
    if (hoverId) {
      const n = neighbors.get(hoverId);
      const set = new Set<string>([hoverId]);
      if (n) for (const id of n) set.add(id);
      return set;
    }
    if (selectedImageId) {
      const n = neighbors.get(selectedImageId);
      const set = new Set<string>([selectedImageId]);
      if (n) for (const id of n) set.add(id);
      return set;
    }
    if (selectedClusterId != null) {
      const set = new Set<string>();
      for (const node of layout.nodes) {
        if (node.clusterId === selectedClusterId) set.add(node.imageHash);
      }
      return set;
    }
    return null;
  }, [hoverId, selectedImageId, selectedClusterId, neighbors, layout]);

  // Read theme-flipping graph palette. Recomputed on each render is fine — it's
  // a couple of getComputedStyle calls and the theme rarely changes.
  const themeColors = useMemo(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      edge: cs.getPropertyValue("--graph-edge").trim() || "rgba(255,255,255,0.06)",
      edgeLit: cs.getPropertyValue("--graph-edge-lit").trim() || "rgba(255,255,255,0.18)",
      edgeDim: cs.getPropertyValue("--graph-edge-dim").trim() || "rgba(255,255,255,0.025)",
      selectRing: cs.getPropertyValue("--graph-select-ring").trim() || "#ffffff",
      bubbleBg: cs.getPropertyValue("--graph-bubble-bg").trim() || "#1f1f1f",
    };
    // Re-read on layout changes too; cheap enough.
  }, [layout.projectId]);

  return (
    <div ref={containerRef} className="h-full w-full">
      <ForceGraph2D<FGNode, FGLink>
        ref={fgRef as React.MutableRefObject<ForceGraphMethods<FGNode, FGLink> | undefined>}
        graphData={data}
        backgroundColor="rgba(0,0,0,0)"
        cooldownTicks={120}
        d3VelocityDecay={0.4}
        linkColor={(l) => {
          if (!litIds) return themeColors.edge;
          const s = typeof l.source === "string" ? l.source : (l.source as FGNode).id;
          const t = typeof l.target === "string" ? l.target : (l.target as FGNode).id;
          const lit = litIds.has(s) && litIds.has(t);
          return lit ? themeColors.edgeLit : themeColors.edgeDim;
        }}
        linkWidth={(l) => 0.4 + l.score * 0.8}
        enableNodeDrag={false}
        onNodeHover={(node) => {
          setHoverId(node ? (node.id as string) : null);
          if (containerRef.current) {
            containerRef.current.style.cursor = node ? "pointer" : "default";
          }
        }}
        onBackgroundClick={(event) => {
          const fg = fgRef.current;
          const container = containerRef.current;
          if (!fg || !container) return onSelectEmpty();
          const rect = container.getBoundingClientRect();
          const screenX = event.clientX - rect.left;
          const screenY = event.clientY - rect.top;
          const pt = fg.screen2GraphCoords(screenX, screenY);
          for (const hit of labelHitsRef.current) {
            if (
              pt.x >= hit.x &&
              pt.x <= hit.x + hit.w &&
              pt.y >= hit.y &&
              pt.y <= hit.y + hit.h
            ) {
              if (selectedClusterId === hit.clusterId) onSelectEmpty();
              else onSelectCluster(hit.clusterId);
              return;
            }
          }
          onSelectEmpty();
        }}
        onNodeClick={(node) => onSelectNode(node.id as string, node.clusterId, node.projectId)}
        nodeCanvasObject={(node, ctx, globalScale) => {
          const x = node.x ?? 0;
          const y = node.y ?? 0;
          const baseR = nodeRadiusFor(node.degree, maxDegree);
          const selected = node.id === selectedImageId;
          const hovered = node.id === hoverId;
          const lit = litIds === null || litIds.has(node.id as string);
          // Global mode tints the ring by project so cross-project ownership is
          // visible at a glance; per-project mode uses cluster color.
          const color =
            scope === "all" && node.projectId
              ? projectColor.get(node.projectId) ?? "#6b6b6b"
              : clusterColor.get(node.clusterId) ?? "#6b6b6b";
          const r = hovered ? HOVER_BUBBLE_RADIUS : baseR;
          const ringW = hovered ? 1.6 : 1.2;

          ctx.save();
          ctx.globalAlpha = lit ? 1.0 : 0.22;

          // Soft glow when hovered.
          if (hovered) {
            ctx.save();
            ctx.globalAlpha = 0.25;
            ctx.beginPath();
            ctx.arc(x, y, r + 8 / globalScale, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.restore();
          }

          // Cluster-colored ring
          ctx.beginPath();
          ctx.arc(x, y, r + ringW, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();

          // Inner background, shown if image hasn't loaded yet.
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = themeColors.bubbleBg;
          ctx.fill();

          // Thumbnail
          const img = imagesRef.current.get(node.hash);
          if (img && img.complete && img.naturalWidth > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(x, y, r - 0.4, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
            ctx.restore();
          }

          if (selected) {
            ctx.lineWidth = (hovered ? 1.6 : 1.4) / globalScale;
            ctx.strokeStyle = themeColors.selectRing;
            ctx.beginPath();
            ctx.arc(x, y, r + ringW + 2 / globalScale, 0, Math.PI * 2);
            ctx.stroke();
          }

          ctx.restore();
        }}
        nodePointerAreaPaint={(node, color, ctx, globalScale) => {
          const baseR = nodeRadiusFor(node.degree, maxDegree);
          const r = baseR + 4 / globalScale;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(node.x ?? 0, node.y ?? 0, r, 0, Math.PI * 2);
          ctx.fill();
        }}
        onRenderFramePost={(ctx, globalScale) => {
          drawClusterLabels(
            ctx,
            layout,
            data.nodes,
            clusterColor,
            globalScale,
            selectedClusterId,
            labelHitsRef,
            themeColors.bubbleBg,
          );
        }}
      />
    </div>
  );
}

function nodeRadiusFor(degree: number, maxDegree: number): number {
  if (maxDegree <= 1) return NODE_RADIUS_MIN;
  const t = Math.sqrt(degree) / Math.sqrt(maxDegree);
  return NODE_RADIUS_MIN + (NODE_RADIUS_MAX - NODE_RADIUS_MIN) * t;
}

function liveCentroids(nodes: FGNode[]): Map<number, { x: number; y: number }> {
  const acc = new Map<number, { x: number; y: number; count: number }>();
  for (const n of nodes) {
    if (n.clusterId < 0) continue;
    const cur = acc.get(n.clusterId);
    if (cur) {
      cur.x += n.x ?? 0;
      cur.y += n.y ?? 0;
      cur.count++;
    } else {
      acc.set(n.clusterId, { x: n.x ?? 0, y: n.y ?? 0, count: 1 });
    }
  }
  const out = new Map<number, { x: number; y: number }>();
  for (const [id, v] of acc) out.set(id, { x: v.x / v.count, y: v.y / v.count });
  return out;
}

function drawClusterLabels(
  ctx: CanvasRenderingContext2D,
  layout: GraphLayout,
  nodes: FGNode[],
  colors: Map<number, string>,
  globalScale: number,
  selectedClusterId: number | null,
  hitsRef: React.MutableRefObject<Array<{ x: number; y: number; w: number; h: number; clusterId: number }>>,
  pillBg: string,
) {
  const live = liveCentroids(nodes);
  const summaryByClusterId = new Map(layout.clusters.map((c) => [c.clusterId, c]));

  // Constant on-screen sizing — divide pixel sizes by globalScale to translate
  // into world units the canvas is drawing in.
  const fontPx = 11;
  const padXPx = 6;
  const padYPx = 3;
  const radiusPx = 4;
  const offsetYPx = -28; // lift label above the cluster centroid

  const fontSize = fontPx / globalScale;
  const padX = padXPx / globalScale;
  const padY = padYPx / globalScale;
  const radius = radiusPx / globalScale;
  const offsetY = offsetYPx / globalScale;

  ctx.save();
  ctx.font = `500 ${fontSize}px -apple-system, "SF Pro Text", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const hits: typeof hitsRef.current = [];

  for (const [clusterId, c] of live) {
    const summary = summaryByClusterId.get(clusterId);
    if (!summary) continue;
    const isSelected = selectedClusterId === clusterId;
    const isDimmed = selectedClusterId != null && !isSelected;
    const color = colors.get(clusterId) ?? "#888";
    const label = summary.name;
    if (!label) continue;

    const tw = ctx.measureText(label).width;
    const cx = c.x;
    const cy = c.y + offsetY;
    const pillW = tw + padX * 2;
    const pillH = fontSize + padY * 2;

    // Pill background — themed; alpha applied via globalAlpha so the pill
    // sits on top of edges without smothering them.
    ctx.globalAlpha = isDimmed ? 0.3 : 0.9;
    roundedRect(ctx, cx - pillW / 2, cy - pillH / 2, pillW, pillH, radius);
    ctx.fillStyle = pillBg;
    ctx.fill();

    // Cluster-color border
    ctx.globalAlpha = isDimmed ? 0.35 : 1.0;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1 / globalScale;
    ctx.stroke();

    // Label text
    ctx.globalAlpha = isDimmed ? 0.45 : 1.0;
    ctx.fillStyle = color;
    ctx.fillText(label, cx, cy);

    hits.push({
      x: cx - pillW / 2,
      y: cy - pillH / 2,
      w: pillW,
      h: pillH,
      clusterId,
    });
  }
  ctx.restore();
  hitsRef.current = hits;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function buildForceData(layout: GraphLayout): {
  data: { nodes: FGNode[]; links: FGLink[] };
  neighbors: Map<string, Set<string>>;
  maxDegree: number;
} {
  const neighbors = new Map<string, Set<string>>();
  for (const e of layout.edges) {
    if (!neighbors.has(e.sourceHash)) neighbors.set(e.sourceHash, new Set());
    if (!neighbors.has(e.targetHash)) neighbors.set(e.targetHash, new Set());
    neighbors.get(e.sourceHash)!.add(e.targetHash);
    neighbors.get(e.targetHash)!.add(e.sourceHash);
  }
  let maxDegree = 0;
  const nodes: FGNode[] = layout.nodes.map((n) => {
    const degree = neighbors.get(n.imageHash)?.size ?? 0;
    if (degree > maxDegree) maxDegree = degree;
    return {
      id: n.imageHash,
      hash: n.imageHash,
      clusterId: n.clusterId,
      degree,
      x: n.x * POSITION_SCALE,
      y: n.y * POSITION_SCALE,
      projectId: n.projectId ?? null,
    };
  });
  const links: FGLink[] = layout.edges.map((e) => ({
    source: e.sourceHash,
    target: e.targetHash,
    score: e.score,
  }));
  return { data: { nodes, links }, neighbors, maxDegree };
}

function clusterCentroidForce(
  targets: Map<number, { x: number; y: number }>,
  strength: number,
) {
  let nodes: FGNode[] = [];
  function force(alpha: number) {
    const k = strength * alpha;
    for (const node of nodes) {
      if (node.clusterId < 0) continue;
      const target = targets.get(node.clusterId);
      if (!target) continue;
      node.vx = (node.vx ?? 0) + (target.x - (node.x ?? 0)) * k;
      node.vy = (node.vy ?? 0) + (target.y - (node.y ?? 0)) * k;
    }
  }
  (force as unknown as { initialize: (n: FGNode[]) => void }).initialize = (n) => {
    nodes = n;
  };
  return force;
}

function ScopeToggle({
  scope,
  onChange,
  projects,
  projectColor,
  layoutScope,
}: {
  scope: "project" | "all";
  onChange: (scope: "project" | "all") => void;
  projects: { id: string; name: string }[];
  projectColor: Map<string, string>;
  layoutScope: "project" | "all";
}) {
  return (
    <div className="absolute top-3 left-3 z-10 flex flex-col gap-2 items-start">
      <div className="flex rounded-md border border-border bg-bg-elevated/80 backdrop-blur-md text-[11px] overflow-hidden">
        <button
          type="button"
          onClick={() => onChange("project")}
          className={[
            "px-2.5 py-1 transition",
            scope === "project"
              ? "bg-surface-active text-fg"
              : "text-fg-tertiary hover:text-fg",
          ].join(" ")}
        >
          This project
        </button>
        <button
          type="button"
          onClick={() => onChange("all")}
          className={[
            "px-2.5 py-1 transition border-l border-border",
            scope === "all"
              ? "bg-surface-active text-fg"
              : "text-fg-tertiary hover:text-fg",
          ].join(" ")}
        >
          All projects
        </button>
      </div>

      {layoutScope === "all" && projects.length > 0 && (
        <div className="flex flex-col gap-0.5 p-1.5 rounded-md border border-border bg-bg-elevated/80 backdrop-blur-md text-[10px]">
          {projects.map((p) => (
            <div key={p.id} className="flex items-center gap-1.5 px-1 text-fg-secondary">
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: projectColor.get(p.id) ?? "#888" }}
              />
              <span className="truncate max-w-[160px]">{p.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function GlobalSearchBar({
  onResults,
  activeCount,
}: {
  onResults: (hashes: Set<string> | null) => void;
  activeCount: number | null;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  async function run() {
    const q = draft.trim();
    if (!q) {
      onResults(null);
      return;
    }
    setBusy(true);
    try {
      const hits: GlobalSearchHit[] = await window.atelier.search.globalByText(q, 60);
      onResults(new Set(hits.map((h) => h.imageHash)));
    } catch {
      onResults(new Set());
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    setDraft("");
    onResults(null);
  }

  return (
    <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10
                    flex items-center gap-2 px-2 py-1 rounded-md border border-border
                    bg-bg-elevated/85 backdrop-blur-md text-[11px]">
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void run();
          else if (e.key === "Escape") clear();
        }}
        placeholder="Search across all projects… ↵"
        className="selectable w-72 bg-transparent text-fg placeholder:text-fg-tertiary
                   focus:outline-none"
      />
      {activeCount != null && (
        <>
          <span className="text-fg-tertiary tabular-nums">
            {activeCount} {activeCount === 1 ? "match" : "matches"}
          </span>
          <button
            type="button"
            onClick={clear}
            className="text-fg-tertiary hover:text-fg transition"
            aria-label="Clear search"
          >
            ×
          </button>
        </>
      )}
      {busy && activeCount == null && (
        <span className="text-fg-tertiary">…</span>
      )}
    </div>
  );
}

function FloatingToolbar({
  loading,
  nodeCount,
  clusterCount,
  edgeCount,
  onRecompute,
}: {
  loading: boolean;
  nodeCount: number;
  clusterCount: number;
  edgeCount: number;
  onRecompute: () => void;
}) {
  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-3
                    px-3 py-1.5 rounded-md border border-border bg-bg-elevated/80 backdrop-blur-md
                    text-[11px] text-fg-secondary">
      <span className="font-mono text-fg-tertiary">
        {nodeCount} · {clusterCount} clusters · {edgeCount} edges
      </span>
      <span className="w-px h-3 bg-border" />
      <button
        type="button"
        onClick={onRecompute}
        disabled={loading}
        className="text-fg hover:text-accent disabled:opacity-50 transition"
      >
        {loading ? "Recomputing…" : "Recompute"}
      </button>
    </div>
  );
}
