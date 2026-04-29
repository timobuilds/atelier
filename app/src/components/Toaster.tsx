import type { Toast, ToastKind } from "../state/store";
import { useAtelier } from "../state/store";

export function Toaster() {
  const toasts = useAtelier((s) => s.toasts);
  const dismiss = useAtelier((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100]
                 flex flex-col items-center gap-2 pointer-events-none"
    >
      {toasts.map((t) => (
        <ToastChip key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
      ))}
    </div>
  );
}

function ToastChip({ toast, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  return (
    <div
      role="status"
      className={[
        "pointer-events-auto flex items-center gap-3 px-3 py-2 rounded-md",
        "border shadow-lg backdrop-blur-md text-xs leading-snug max-w-md",
        "animate-[toast-in_180ms_ease-out]",
        styleFor(toast.kind),
      ].join(" ")}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotFor(toast.kind)}`} />
      <span className="flex-1">{toast.message}</span>
      <button
        type="button"
        onClick={onDismiss}
        className="text-fg-tertiary hover:text-fg shrink-0 transition"
        aria-label="Dismiss"
      >
        ×
      </button>
    </div>
  );
}

function styleFor(kind: ToastKind): string {
  switch (kind) {
    case "error":
      return "bg-bg-elevated/90 border-red-400/40 text-fg";
    case "warn":
      return "bg-bg-elevated/90 border-amber-400/40 text-fg";
    case "success":
      return "bg-bg-elevated/90 border-accent/40 text-fg";
    default:
      return "bg-bg-elevated/90 border-border text-fg";
  }
}

function dotFor(kind: ToastKind): string {
  switch (kind) {
    case "error":
      return "bg-red-400";
    case "warn":
      return "bg-amber-400";
    case "success":
      return "bg-accent";
    default:
      return "bg-fg-tertiary";
  }
}
