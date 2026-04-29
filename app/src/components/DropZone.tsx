import { useEffect, useState } from "react";
import { useAtelier } from "../state/store";

/** Window-wide drag-and-drop wiring. Renders a translucent overlay while
 * the user is hovering an external file/folder over the window, and routes
 * the drop to the ingest pipeline.
 */
export function DropZone() {
  const ingestPaths = useAtelier((s) => s.ingestPaths);
  const [active, setActive] = useState(false);

  useEffect(() => {
    let dragDepth = 0;

    function onDragEnter(e: DragEvent) {
      if (!hasFiles(e)) return;
      dragDepth++;
      setActive(true);
    }
    function onDragOver(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    }
    function onDragLeave(e: DragEvent) {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setActive(false);
    }
    async function onDrop(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setActive(false);

      const files = Array.from(e.dataTransfer?.files ?? []);
      const paths: string[] = [];
      for (const file of files) {
        try {
          const path = window.atelier.files.getPathForFile(file);
          if (path) paths.push(path);
        } catch {
          // ignore unreadable entries
        }
      }
      if (paths.length > 0) {
        await ingestPaths(paths);
      }
    }

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [ingestPaths]);

  if (!active) return null;

  return (
    <div className="absolute inset-0 z-50 pointer-events-none flex items-center justify-center">
      <div className="absolute inset-3 rounded-lg border-2 border-dashed border-accent/70 bg-accent/[0.06]" />
      <div className="relative px-4 py-2 text-sm text-fg bg-bg-elevated border border-border rounded">
        Drop to ingest
      </div>
    </div>
  );
}

function hasFiles(e: DragEvent): boolean {
  if (!e.dataTransfer) return false;
  const types = Array.from(e.dataTransfer.types ?? []);
  return types.includes("Files");
}
