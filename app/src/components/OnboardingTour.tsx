import { useEffect, useState } from "react";

import type { ApiKeyProvider } from "@shared/contract";
import { useAtelier } from "../state/store";

/**
 * 3-step Discover → Translate → Iterate tour.
 *
 * Shown once after the user has finished entering API keys (Welcome unmounts).
 * Dismissable; remembered in localStorage. Intentionally modal-but-skippable —
 * a tester who knows the loop can dismiss in two clicks.
 */
const STORAGE_KEY = "onboarding.completed";

interface Step {
  title: string;
  body: string;
  hint?: string;
}

const STEPS: Step[] = [
  {
    title: "1 — Discover",
    body:
      "Drop a folder of reference images onto the workspace. Atelier analyzes each one with Gemini, embeds them in a shared semantic space, and groups visually-related images into clusters in the graph view.",
    hint: "Free-tier Gemini caps at 10 RPM / 250 RPD — large folders take a while.",
  },
  {
    title: "2 — Translate",
    body:
      "Open a project, write a Vision (\"editorial fashion, low-key, intimate not staged\"), and Atelier surfaces the most-aligned references plus auto-composed prompt drafts. You can also click any cluster in the graph and synthesize prompts from its representatives.",
  },
  {
    title: "3 — Iterate",
    body:
      "Save a draft, pick a model (FLUX Schnell is ~$0.003 and 1–3s; FLUX Pro is sharper and slower), and Generate. Every run is recorded — sort by rating, re-run with the same seed, or fork the prompt into a variant.",
    hint: "Cost meter lives bottom-left. Click it for per-model breakdown.",
  },
];

export function OnboardingTour() {
  const keysReady = useKeysReady();
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [step, setStep] = useState(0);

  // Read dismissal flag once, after we know whether keys are in place.
  useEffect(() => {
    if (keysReady === null) return;
    try {
      setDismissed(localStorage.getItem(STORAGE_KEY) === "1");
    } catch {
      setDismissed(true);
    }
  }, [keysReady]);

  function complete() {
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // best effort
    }
    setDismissed(true);
  }

  if (keysReady !== true || dismissed !== false) return null;

  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center p-6 pointer-events-none"
      role="dialog"
      aria-label="Onboarding tour"
    >
      <div
        className="pointer-events-auto w-full max-w-md rounded-lg border border-border
                   bg-bg-elevated shadow-2xl backdrop-blur-md p-4 space-y-3
                   animate-[toast-in_180ms_ease-out]"
      >
        <header className="flex items-baseline justify-between">
          <p className="text-[10px] uppercase tracking-wide text-fg-tertiary">
            Quick tour · {step + 1} of {STEPS.length}
          </p>
          <button
            type="button"
            onClick={complete}
            className="text-[11px] text-fg-tertiary hover:text-fg transition"
          >
            Skip
          </button>
        </header>

        <h2 className="text-sm font-medium text-fg">{current.title}</h2>
        <p className="text-[12px] text-fg-secondary leading-relaxed">{current.body}</p>
        {current.hint && (
          <p className="text-[11px] text-fg-tertiary italic">{current.hint}</p>
        )}

        <div className="flex items-center justify-between pt-1">
          <div className="flex gap-1.5" aria-hidden>
            {STEPS.map((_, i) => (
              <span
                key={i}
                className={[
                  "w-1.5 h-1.5 rounded-full transition",
                  i === step ? "bg-accent" : "bg-border",
                ].join(" ")}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep(step - 1)}
                className="text-[11px] text-fg-secondary hover:text-fg transition"
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={() => (isLast ? complete() : setStep(step + 1))}
              className="text-[11px] text-bg bg-fg hover:bg-fg-secondary
                         px-3 py-1 rounded transition font-medium"
            >
              {isLast ? "Got it" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Returns true once both required keys (Gemini + fal.ai) are configured.
 * `null` means we haven't checked yet — caller should not render anything
 * until the answer is known. */
function useKeysReady(): boolean | null {
  const [ready, setReady] = useState<boolean | null>(null);
  const view = useAtelier((s) => s.view);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      try {
        const status = await window.atelier.keys.status();
        const required: ApiKeyProvider[] = ["gemini", "fal"];
        const present = new Set<ApiKeyProvider>(
          status.filter((s) => s.present).map((s) => s.provider),
        );
        if (!cancelled) {
          setReady(required.every((p) => present.has(p)));
        }
      } catch {
        if (!cancelled) setReady(false);
      }
    }
    void check();
    return () => {
      cancelled = true;
    };
    // Re-check when the user navigates — they may have just saved a key in
    // Settings. Cheap IPC call; happy to repeat.
  }, [view]);

  return ready;
}
