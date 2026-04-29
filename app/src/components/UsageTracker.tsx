import { useEffect, useMemo, useRef, useState } from "react";

import type {
  RateWindow,
  UsageByModel,
  UsageResponse,
} from "@shared/contract";
import { useAtelier } from "../state/store";

/**
 * Compact API-usage tracker, modeled after Claude Code's context popup.
 *
 *   pill        →  "● Today $0.04 · 4/5 Flash ▸"
 *   hover       →  tooltip "Today $0.04 · 4/5 RPM Flash"
 *   click panel →  two sections (API spend, Rate limits) with thin bars,
 *                  tap the spend header to drill into per-model rows.
 *
 * Time buckets, pricing reference and recent-call log live in Settings.
 */
export function UsageTracker() {
  const ingest = useAtelier((s) => s.ingest);
  const pushToast = useAtelier((s) => s.pushToast);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Highest note id we've already toasted. Sidecar's notes ring buffer is
  // monotonic per process; we only surface ids strictly greater than this.
  // Initialized after the first poll to avoid replaying old notes after a
  // dev reload — only *new* notes should toast.
  const lastNoteIdRef = useRef<number | null>(null);

  async function refresh() {
    try {
      const next = await window.atelier.system.usage();
      setUsage(next);

      // Surface unseen notes as toasts. First poll after mount establishes
      // the baseline silently (no replay). Tone follows note kind.
      const baseline = lastNoteIdRef.current;
      const maxId = next.notes.reduce((m, n) => Math.max(m, n.id), 0);
      if (baseline === null) {
        lastNoteIdRef.current = maxId;
      } else if (maxId > baseline) {
        for (const note of next.notes) {
          if (note.id <= baseline) continue;
          const tone =
            note.kind === "quota_exhausted" || note.kind === "provider_error"
              ? "error"
              : "info";
          pushToast(tone, note.message);
        }
        lastNoteIdRef.current = maxId;
      }
    } catch {
      // sidecar transitioning — silent
    }
  }

  useEffect(() => {
    void refresh();
    const id = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Tick reset countdowns every second while panel is open.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  useEffect(() => {
    if (ingest && !ingest.active) void refresh();
  }, [ingest]);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const today = usage?.today.totalUsd ?? 0;
  const tightest = useMemo(() => mostConstrained(usage?.rateWindows ?? []), [usage]);
  const tone = tightest
    ? tightest.ratio >= 0.9
      ? "red"
      : tightest.ratio >= 0.7
        ? "amber"
        : "neutral"
    : "neutral";

  return (
    <div
      ref={containerRef}
      className="fixed bottom-3 left-3 z-50 flex flex-col items-start gap-2"
    >
      {open && usage && (
        <UsagePanel usage={usage} onClose={() => setOpen(false)} />
      )}
      {!open && hovered && tightest && (
        <div
          className="px-2 py-1 rounded-md bg-bg-elevated/95 border border-border
                     text-[10.5px] text-fg-secondary backdrop-blur-md
                     pointer-events-none animate-[toast-in_120ms_ease-out]"
          role="tooltip"
        >
          Today {formatUsd(today)} · {tightest.label}
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        title="Cloud API usage"
        aria-label="Cloud API usage"
        aria-expanded={open}
        className="flex items-center gap-1.5 px-2 py-1 rounded-md
                   border border-border bg-bg-elevated/90 backdrop-blur-md
                   text-[10.5px] text-fg-secondary hover:text-fg
                   hover:border-border-strong transition"
      >
        <span
          className={[
            "w-1.5 h-1.5 rounded-full shrink-0",
            tone === "red"
              ? "bg-red-400"
              : tone === "amber"
                ? "bg-amber-400"
                : today > 0
                  ? "bg-accent"
                  : "bg-fg-tertiary",
          ].join(" ")}
          aria-hidden
        />
        <span className="text-fg tabular-nums">{formatUsd(today)}</span>
        {tightest && (
          <>
            <span className="text-fg-tertiary">·</span>
            <span
              className={[
                "tabular-nums",
                tone === "red"
                  ? "text-red-400"
                  : tone === "amber"
                    ? "text-amber-400"
                    : "text-fg-secondary",
              ].join(" ")}
            >
              {tightest.label}
            </span>
          </>
        )}
        <span className="text-fg-tertiary">{open ? "▾" : "▸"}</span>
      </button>
    </div>
  );
}

function UsagePanel({
  usage,
  onClose,
}: {
  usage: UsageResponse;
  onClose: () => void;
}) {
  const setView = useAtelier((s) => s.setView);
  const [spendOpen, setSpendOpen] = useStoredFlag("usage.spendOpen", false);

  const totalToday = usage.today.totalUsd;
  const callsToday = usage.today.calls;
  const spendPct = useMemo(() => {
    // Treat $1/day as a soft visual full bar so small spends still register.
    const soft = Math.max(0.01, Math.min(1, totalToday));
    return Math.min(1, soft);
  }, [totalToday]);

  return (
    <div
      role="dialog"
      aria-label="API usage detail"
      className="w-[320px] rounded-lg border border-border bg-bg-elevated
                 shadow-2xl py-3 animate-[toast-in_140ms_ease-out]"
    >
      {/* Section 1: API spend — header is clickable to drill into per-model */}
      <button
        type="button"
        onClick={() => setSpendOpen(!spendOpen)}
        aria-expanded={spendOpen}
        className="w-full px-3 py-1 text-left group"
      >
        <div className="flex items-baseline justify-between text-[12px]">
          <span className="text-fg">API spend</span>
          <span className="flex items-center gap-1.5 text-fg-secondary tabular-nums">
            <span>
              {formatUsd(totalToday)}
              <span className="text-fg-tertiary"> · {callsToday} {callsToday === 1 ? "call" : "calls"}</span>
            </span>
            <span className="text-fg-tertiary text-[10px]">{spendOpen ? "▾" : "›"}</span>
          </span>
        </div>
        <div className="mt-1 h-1 rounded-full bg-border/50 overflow-hidden">
          <div
            className="h-full bg-accent transition-[width] duration-300"
            style={{ width: `${spendPct * 100}%` }}
          />
        </div>
      </button>

      {spendOpen && (
        <div className="px-3 pt-1 pb-2 space-y-1">
          {usage.byModelToday.length === 0 ? (
            <p className="text-[11px] text-fg-tertiary italic">
              No spend today yet.
            </p>
          ) : (
            usage.byModelToday.map((row, i) => (
              <ModelRow
                key={row.model}
                row={row}
                total={totalToday}
                swatch={SWATCHES[i % SWATCHES.length]}
              />
            ))
          )}
        </div>
      )}

      {/* Section 2: Rate limits — always-open list */}
      {usage.rateWindows.length > 0 && (
        <div className="mt-2 px-3 pt-2 border-t border-border space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wide text-fg-tertiary">
              Rate limits
            </span>
            <button
              type="button"
              onClick={() => { setView("settings"); onClose(); }}
              className="text-[10px] text-fg-tertiary hover:text-fg transition"
              aria-label="Open settings"
            >
              →
            </button>
          </div>
          <div className="space-y-1.5">
            {usage.rateWindows
              .filter((w) => w.limitRpm != null || w.limitRpd != null)
              .map((w) => (
                <RateWindowRow key={w.model} window={w} />
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

const SWATCHES = [
  "#5db7a0",
  "#c2a26b",
  "#8a7fb8",
  "#cf8a7f",
  "#7fa9cf",
  "#a8c27f",
];

function ModelRow({
  row,
  total,
  swatch,
}: {
  row: UsageByModel;
  total: number;
  swatch: string;
}) {
  const pct = total > 0 ? (row.costUsd / total) * 100 : 0;
  return (
    <div className="grid grid-cols-[auto_1fr_auto] gap-2 items-center text-[11px]">
      <span
        className="w-2 h-2 rounded-sm shrink-0"
        style={{ background: swatch }}
        aria-hidden
      />
      <span className="text-fg truncate">{row.model}</span>
      <span className="text-fg-secondary tabular-nums shrink-0 text-right">
        {formatUsd(row.costUsd)}
        <span className="text-fg-tertiary"> · {pct.toFixed(0)}%</span>
      </span>
    </div>
  );
}

function RateWindowRow({ window: w }: { window: RateWindow }) {
  // Pick the more constrained of RPM/RPD as the row's primary metric.
  const rpm = w.limitRpm != null && w.limitRpm > 0
    ? { used: w.countRpm, limit: w.limitRpm, label: "RPM", windowSec: 60, oldest: w.oldestInMinute }
    : null;
  const rpd = w.limitRpd != null && w.limitRpd > 0
    ? { used: w.countRpd, limit: w.limitRpd, label: "RPD", windowSec: 86_400, oldest: w.oldestInDay }
    : null;
  const primary = pickPrimary(rpm, rpd);
  if (!primary) return null;

  const ratio = Math.min(1, primary.used / primary.limit);
  const tone = ratio >= 0.9 ? "red" : ratio >= 0.7 ? "amber" : "accent";
  const resetSec = computeResetSeconds(primary.oldest, primary.windowSec);
  const pct = Math.round(ratio * 100);

  return (
    <div className="space-y-0.5">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-fg truncate">{shortModel(w.model)}</span>
        <span className="text-fg-tertiary tabular-nums shrink-0">
          {pct}%
          {resetSec != null && resetSec > 0 && (
            <span className="text-fg-tertiary"> · resets {formatSec(resetSec)}</span>
          )}
        </span>
      </div>
      <div className="h-1 rounded-full bg-border/50 overflow-hidden">
        <div
          className={[
            "h-full transition-[width] duration-300",
            tone === "red"
              ? "bg-red-400"
              : tone === "amber"
                ? "bg-amber-400"
                : "bg-accent",
          ].join(" ")}
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
    </div>
  );
}

type RateMetric = {
  used: number;
  limit: number;
  label: string;
  windowSec: number;
  oldest: string | null;
};

function pickPrimary(rpm: RateMetric | null, rpd: RateMetric | null): RateMetric | null {
  if (!rpm && !rpd) return null;
  if (!rpm) return rpd;
  if (!rpd) return rpm;
  // Choose whichever ratio is higher (more constrained).
  return rpm.used / rpm.limit >= rpd.used / rpd.limit ? rpm : rpd;
}

function mostConstrained(rows: RateWindow[]): { label: string; ratio: number } | null {
  let best: { label: string; ratio: number } | null = null;
  for (const w of rows) {
    if (!w.limitRpm || w.limitRpm <= 0) continue;
    const ratio = w.countRpm / w.limitRpm;
    const short = shortModel(w.model);
    const label = `${w.countRpm}/${w.limitRpm} ${short}`;
    if (!best || ratio > best.ratio) best = { label, ratio };
  }
  return best;
}

function shortModel(model: string): string {
  if (model === "gemini-2.5-flash") return "Flash";
  if (model === "gemini-2.5-pro") return "Pro";
  if (model === "gemini-embedding-001") return "Embed";
  return model.replace(/^(gemini|fal|openai)-/, "");
}

function computeResetSeconds(oldestIso: string | null, windowSeconds: number): number | null {
  if (!oldestIso) return null;
  const oldest = Date.parse(oldestIso);
  if (Number.isNaN(oldest)) return null;
  const elapsed = (Date.now() - oldest) / 1000;
  const remaining = windowSeconds - elapsed;
  return Math.max(0, Math.round(remaining));
}

function formatSec(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86_400) return `${(s / 3600).toFixed(1)}h`;
  return `${Math.round(s / 86_400)}d`;
}

function formatUsd(n: number): string {
  if (n === 0) return "$0.00";
  if (n < 0.01) return "< $0.01";
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function useStoredFlag(key: string, def: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw == null) return def;
      return raw === "1";
    } catch {
      return def;
    }
  });
  function set(next: boolean) {
    setV(next);
    try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* best effort */ }
  }
  return [v, set];
}
