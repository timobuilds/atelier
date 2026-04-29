import { useEffect, useRef, useState } from "react";

/**
 * Two-stage destructive button. First click changes the label to a red
 * confirmation; second click within `armedMs` fires the action. Reverts to
 * the idle label if the user clicks elsewhere or waits.
 *
 * Replaces `confirm()` interrupts — UI_UX_GUIDE asks for quiet confirmations
 * inline at the trigger rather than modal interruption.
 */
export function ConfirmButton({
  label,
  confirmLabel = "Confirm?",
  ariaLabel,
  onConfirm,
  className = "",
  armedMs = 3000,
}: {
  label: string;
  confirmLabel?: string;
  ariaLabel?: string;
  onConfirm: () => void | Promise<void>;
  className?: string;
  armedMs?: number;
}) {
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, []);

  function disarm() {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setArmed(false);
  }

  function onClick() {
    if (armed) {
      disarm();
      void onConfirm();
      return;
    }
    setArmed(true);
    timerRef.current = window.setTimeout(disarm, armedMs);
  }

  return (
    <button
      type="button"
      onClick={onClick}
      onBlur={disarm}
      aria-label={ariaLabel ?? label}
      className={[
        "transition",
        armed ? "text-red-400" : "text-fg-tertiary hover:text-red-400",
        className,
      ].join(" ")}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}
