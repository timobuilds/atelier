import type { ReactNode } from "react";

/**
 * Shared section wrapper used across the contextual panel, prompt detail,
 * and project settings. Renders a small uppercase title (and optional hint)
 * above the children. Keeps spacing consistent so panels feel like they share
 * the same vocabulary.
 */
export function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <header className="space-y-0.5">
        <h3 className="text-[10px] uppercase tracking-wide text-fg-tertiary">
          {title}
        </h3>
        {hint && (
          <p className="text-[11px] text-fg-tertiary leading-relaxed">{hint}</p>
        )}
      </header>
      {children}
    </section>
  );
}
