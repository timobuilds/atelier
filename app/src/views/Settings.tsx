import { useEffect, useMemo, useState } from "react";

import type { ApiKeyProvider, ApiKeyStatus, UsageResponse } from "@shared/contract";
import { ConfirmButton } from "../components/ConfirmButton";
import { useAtelier } from "../state/store";

interface ProviderSpec {
  id: ApiKeyProvider;
  label: string;
  hint: string;
  consoleUrl: string;
  required: boolean;
}

const PROVIDERS: ProviderSpec[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    hint: "Image analysis (description, structured concepts) and multimodal embeddings.",
    consoleUrl: "https://aistudio.google.com/apikey",
    required: true,
  },
  {
    id: "fal",
    label: "fal.ai",
    hint: "Image generation — FLUX Schnell / Dev / Pro.",
    consoleUrl: "https://fal.ai/dashboard/keys",
    required: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    hint: "Optional: gpt-image-1 generation.",
    consoleUrl: "https://platform.openai.com/api-keys",
    required: false,
  },
];

export function Settings() {
  const pushToast = useAtelier((s) => s.pushToast);
  const [status, setStatus] = useState<ApiKeyStatus[] | null>(null);

  async function refresh() {
    try {
      const next = await window.atelier.keys.status();
      setStatus(next);
    } catch (err) {
      pushToast(
        "error",
        `Couldn't read API key status: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  useEffect(() => { void refresh(); }, []);

  const presence = useMemo(() => {
    const out: Record<ApiKeyProvider, boolean> = { gemini: false, fal: false, openai: false };
    for (const s of status ?? []) out[s.provider] = s.present;
    return out;
  }, [status]);

  return (
    <div className="h-full overflow-auto">
      <div className="max-w-2xl mx-auto p-8 space-y-8">
        <header className="space-y-1">
          <h1 className="text-base font-medium tracking-tight">Settings</h1>
          <p className="text-xs text-fg-tertiary">
            API keys are stored in the macOS Keychain. They never appear in IPC
            payloads to the renderer; the sidecar reads them from a process env
            injected at spawn time and uses them only to call cloud providers.
          </p>
        </header>

        <section className="space-y-3">
          <header className="space-y-0.5">
            <h2 className="text-[10px] uppercase tracking-wide text-fg-tertiary">API keys</h2>
            <p className="text-[11px] text-fg-tertiary">
              Updating or removing a key restarts the sidecar so the change
              takes effect immediately.
            </p>
          </header>

          <div className="border border-border rounded-md divide-y divide-border bg-bg-elevated">
            {PROVIDERS.map((p) => (
              <KeyRow
                key={p.id}
                spec={p}
                present={presence[p.id]}
                onSaved={refresh}
                onDeleted={refresh}
                pushToast={pushToast}
              />
            ))}
          </div>
        </section>

        <UsageSection />

        <StorageSection />
      </div>
    </div>
  );
}

function UsageSection() {
  const [usage, setUsage] = useState<UsageResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const next = await window.atelier.system.usage();
        if (!cancelled) setUsage(next);
      } catch {
        // sidecar not ready yet — quietly leave loading state
      }
    }
    void refresh();
    const id = window.setInterval(refresh, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  return (
    <section className="space-y-3">
      <header className="space-y-0.5">
        <h2 className="text-[10px] uppercase tracking-wide text-fg-tertiary">
          API usage
        </h2>
        <p className="text-[11px] text-fg-tertiary">
          Estimated cost based on published per-token prices. Updates as
          analyses and generations run. Numbers are approximate — check your
          provider dashboards for billing of record.
        </p>
      </header>

      {usage === null ? (
        <p className="text-xs text-fg-tertiary">Loading…</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <UsageCard label="Last 24h" bucket={usage.today} />
            <UsageCard label="Last 7d" bucket={usage.last7d} />
            <UsageCard label="All time" bucket={usage.allTime} />
          </div>

          {usage.byModelToday.length > 0 && (
            <div className="space-y-1.5">
              <h3 className="text-[10px] uppercase tracking-wide text-fg-tertiary">
                By model — today
              </h3>
              <div className="border border-border rounded-md divide-y divide-border bg-bg-elevated text-xs">
                {usage.byModelToday.map((row) => (
                  <div
                    key={row.model}
                    className="flex items-center justify-between px-3 py-1.5"
                  >
                    <span className="text-fg truncate">{row.model}</span>
                    <span className="text-fg-tertiary tabular-nums shrink-0">
                      {row.calls} calls · {formatUsd(row.costUsd)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {usage.recent.length > 0 && (
            <div className="space-y-1.5">
              <h3 className="text-[10px] uppercase tracking-wide text-fg-tertiary">
                Recent calls
              </h3>
              <div className="border border-border rounded-md divide-y divide-border bg-bg-elevated text-[11px] max-h-72 overflow-auto">
                {usage.recent.map((r, i) => (
                  <div
                    key={`${r.ts}-${i}`}
                    className="grid grid-cols-[auto_1fr_auto] gap-3 px-3 py-1 items-center"
                  >
                    <span className="text-fg-tertiary tabular-nums w-32 truncate">
                      {formatTs(r.ts)}
                    </span>
                    <span className="text-fg-secondary truncate">
                      {r.model} · {r.operation}
                    </span>
                    <span className="text-fg tabular-nums shrink-0">
                      {formatUsd(r.costUsd)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function StorageSection() {
  const pushToast = useAtelier((s) => s.pushToast);
  const [bytes, setBytes] = useState<number | null>(null);

  async function refresh() {
    try {
      const next = await window.atelier.system.legacyModelsBytes();
      setBytes(next);
    } catch {
      // sidecar / fs error — leave loading state
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function purge() {
    try {
      await window.atelier.system.deleteLegacyModels();
      await refresh();
      pushToast("success", "Legacy models removed.");
    } catch (err) {
      pushToast(
        "error",
        `Couldn't delete legacy models: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (bytes === null) return null;
  if (bytes === 0) return null; // nothing to show

  return (
    <section className="space-y-2">
      <header className="space-y-0.5">
        <h2 className="text-[10px] uppercase tracking-wide text-fg-tertiary">Storage</h2>
        <p className="text-[11px] text-fg-tertiary leading-relaxed">
          Atelier moved to cloud APIs in v0.2. The local model weights from
          v1 (Moondream, CLIP, FLUX) are no longer used and can be deleted to
          free disk space. Re-downloadable from Hugging Face if you ever
          revert to v1.
        </p>
      </header>
      <div className="rounded-md border border-border bg-bg-elevated px-4 py-3 flex items-center gap-3">
        <div className="space-y-0.5 min-w-0 flex-1">
          <p className="text-sm text-fg">Legacy local models</p>
          <p className="text-[11px] text-fg-tertiary tabular-nums">
            {formatBytes(bytes)} on disk
          </p>
        </div>
        <ConfirmButton
          label={`Free ${formatBytes(bytes)}`}
          confirmLabel="Click to confirm delete"
          ariaLabel="Delete legacy local model weights"
          onConfirm={purge}
          className="text-xs px-3 py-1.5 rounded border border-border hover:border-red-400/40"
        />
      </div>
    </section>
  );
}

function formatBytes(n: number): string {
  if (n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function UsageCard({
  label,
  bucket,
}: {
  label: string;
  bucket: { totalUsd: number; calls: number };
}) {
  return (
    <div className="rounded-md border border-border bg-bg-elevated p-3 space-y-0.5">
      <p className="text-[10px] uppercase tracking-wide text-fg-tertiary">{label}</p>
      <p className="text-base text-fg tabular-nums">{formatUsd(bucket.totalUsd)}</p>
      <p className="text-[11px] text-fg-tertiary tabular-nums">
        {bucket.calls} {bucket.calls === 1 ? "call" : "calls"}
      </p>
    </div>
  );
}

function formatUsd(n: number): string {
  if (n === 0) return "$0.00";
  if (n < 0.01) return "< $0.01";
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function formatTs(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const d = new Date(t);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function KeyRow({
  spec,
  present,
  onSaved,
  onDeleted,
  pushToast,
}: {
  spec: ProviderSpec;
  present: boolean;
  onSaved: () => void | Promise<void>;
  onDeleted: () => void | Promise<void>;
  pushToast: (kind: "info" | "success" | "warn" | "error", message: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      await window.atelier.keys.set(spec.id, draft.trim());
      setDraft("");
      await onSaved();
      pushToast("success", `${spec.label} key saved.`);
    } catch (err) {
      pushToast(
        "error",
        `Couldn't save ${spec.label} key: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    try {
      await window.atelier.keys.delete(spec.id);
      await onDeleted();
      pushToast("info", `${spec.label} key removed.`);
    } catch (err) {
      pushToast(
        "error",
        `Couldn't remove ${spec.label} key: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="px-4 py-3 space-y-2">
      <div className="flex items-baseline gap-2">
        <span
          className={[
            "w-1.5 h-1.5 rounded-full shrink-0 translate-y-0.5",
            present ? "bg-accent" : "bg-fg-tertiary",
          ].join(" ")}
          aria-hidden
        />
        <span className="text-sm text-fg">{spec.label}</span>
        {!spec.required && (
          <span className="text-[10px] text-fg-tertiary uppercase tracking-wide">
            optional
          </span>
        )}
        <span className="flex-1" />
        <span className={`text-[11px] ${present ? "text-accent" : "text-fg-tertiary"}`}>
          {present ? "Saved" : "Not set"}
        </span>
        <a
          href={spec.consoleUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="text-[11px] text-fg-tertiary hover:text-fg transition"
        >
          Get key ↗
        </a>
      </div>

      <p className="text-[11px] text-fg-secondary leading-relaxed pl-3.5">{spec.hint}</p>

      <div className="flex items-center gap-2 pl-3.5">
        <input
          type="password"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && draft.trim()) void save();
          }}
          placeholder={present ? "Paste a new key to replace" : "Paste API key…"}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          className="selectable flex-1 text-xs bg-transparent
                     border border-border rounded px-2 py-1 text-fg
                     placeholder:text-fg-tertiary focus:border-border-strong outline-none transition
                     disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || !draft.trim()}
          className="text-[11px] text-bg bg-fg hover:bg-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed
                     px-2 py-1 rounded transition font-medium"
        >
          Save
        </button>
        {present && (
          <button
            type="button"
            onClick={() => void clear()}
            disabled={busy}
            className="text-[11px] text-fg-tertiary hover:text-red-400 disabled:opacity-50
                       px-2 py-1 transition"
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}
