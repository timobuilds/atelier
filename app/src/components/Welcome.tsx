import { useEffect, useMemo, useState } from "react";

import type { ApiKeyProvider, ApiKeyStatus } from "@shared/contract";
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
    hint: "For image analysis (description, structured concepts) and multimodal embeddings.",
    consoleUrl: "https://aistudio.google.com/apikey",
    required: true,
  },
  {
    id: "fal",
    label: "fal.ai",
    hint: "For image generation (FLUX Schnell / Dev / Pro).",
    consoleUrl: "https://fal.ai/dashboard/keys",
    required: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    hint: "Optional: for gpt-image-1 generation. Skip if you only want FLUX.",
    consoleUrl: "https://platform.openai.com/api-keys",
    required: false,
  },
];

export function Welcome() {
  const welcomeDismissed = useAtelier((s) => s.welcomeDismissed);
  const dismissWelcome = useAtelier((s) => s.dismissWelcome);
  const pushToast = useAtelier((s) => s.pushToast);

  const [status, setStatus] = useState<ApiKeyStatus[] | null>(null);
  const [drafts, setDrafts] = useState<Record<ApiKeyProvider, string>>({
    gemini: "",
    fal: "",
    openai: "",
  });
  const [savingAny, setSavingAny] = useState(false);

  // Refresh status on mount.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await window.atelier.keys.status();
        if (!cancelled) setStatus(next);
      } catch (err) {
        pushToast(
          "error",
          `Couldn't read API key status: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })();
    return () => { cancelled = true; };
  }, [pushToast]);

  const presence = useMemo(() => {
    const out: Record<ApiKeyProvider, boolean> = { gemini: false, fal: false, openai: false };
    for (const s of status ?? []) out[s.provider] = s.present;
    return out;
  }, [status]);

  const allRequiredPresent =
    presence.gemini && presence.fal;

  // Hide if user dismissed it OR all required keys are present.
  if (status === null) return null;
  if (welcomeDismissed) return null;
  if (allRequiredPresent) return null;

  async function saveOne(provider: ApiKeyProvider, value: string) {
    if (!value.trim()) return;
    setSavingAny(true);
    try {
      await window.atelier.keys.set(provider, value.trim());
      // Clear the draft after save so the field shows the value as stored
      // (we never read it back; the stored state is just "present").
      setDrafts((d) => ({ ...d, [provider]: "" }));
      const next = await window.atelier.keys.status();
      setStatus(next);
    } catch (err) {
      pushToast(
        "error",
        `Couldn't save ${provider} key: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSavingAny(false);
    }
  }

  return (
    <div className="absolute inset-0 z-[60] flex items-center justify-center bg-scrim backdrop-blur-sm">
      <div className="w-[480px] rounded-lg border border-border bg-bg-elevated shadow-2xl p-6 space-y-5">
        <header className="space-y-1">
          <h1 className="text-base font-medium tracking-tight">Welcome to Atelier</h1>
          <p className="text-xs text-fg-secondary leading-relaxed">
            A taste-to-prompt translator for image generation.
          </p>
          <p className="text-[11px] text-fg-tertiary leading-relaxed">
            Atelier uses cloud APIs for analysis and generation. Your library,
            embeddings, prompts, and project visions stay on your Mac. The keys
            you enter below are stored in the macOS Keychain and never leave it.
          </p>
        </header>

        <section className="space-y-3">
          {PROVIDERS.map((p) => (
            <ProviderRow
              key={p.id}
              spec={p}
              present={presence[p.id]}
              draft={drafts[p.id]}
              busy={savingAny}
              onDraftChange={(v) => setDrafts((d) => ({ ...d, [p.id]: v }))}
              onSave={() => saveOne(p.id, drafts[p.id])}
            />
          ))}
        </section>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={dismissWelcome}
            className="text-xs text-fg-tertiary hover:text-fg px-3 py-1.5 transition"
          >
            Skip for now
          </button>
          <button
            type="button"
            onClick={dismissWelcome}
            disabled={!allRequiredPresent}
            title={
              allRequiredPresent
                ? "Continue"
                : "Enter Gemini and fal.ai keys to continue"
            }
            className="text-xs text-bg bg-fg hover:bg-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed
                       px-3 py-1.5 rounded transition font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function ProviderRow({
  spec,
  present,
  draft,
  busy,
  onDraftChange,
  onSave,
}: {
  spec: ProviderSpec;
  present: boolean;
  draft: string;
  busy: boolean;
  onDraftChange: (v: string) => void;
  onSave: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1.5">
          <span
            className={[
              "w-1.5 h-1.5 rounded-full shrink-0 translate-y-0.5",
              present ? "bg-accent" : "bg-fg-tertiary",
            ].join(" ")}
            aria-hidden
          />
          <span className="text-sm text-fg">{spec.label}</span>
          {!spec.required && (
            <span className="text-[10px] text-fg-tertiary">optional</span>
          )}
        </div>
        <a
          href={spec.consoleUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="text-[11px] text-fg-tertiary hover:text-fg transition"
        >
          Get key ↗
        </a>
      </div>
      <p className="text-[11px] text-fg-tertiary leading-relaxed pl-3.5">{spec.hint}</p>
      <div className="flex items-center gap-2 pl-3.5">
        <input
          type="password"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && draft.trim()) onSave();
          }}
          placeholder={present ? "Key saved — paste to replace" : "Paste API key…"}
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
          onClick={onSave}
          disabled={busy || !draft.trim()}
          className="text-[11px] text-bg bg-fg hover:bg-fg-secondary disabled:opacity-40 disabled:cursor-not-allowed
                     px-2 py-1 rounded transition font-medium"
        >
          Save
        </button>
      </div>
    </div>
  );
}
