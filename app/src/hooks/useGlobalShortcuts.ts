import { useEffect } from "react";

import { useAtelier } from "../state/store";

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  return false;
}

export function useGlobalShortcuts(toggleCommandPalette: () => void, paletteOpen: boolean) {
  const setView = useAtelier((s) => s.setView);
  const createPrompt = useAtelier((s) => s.createPrompt);
  const selectPrompt = useAtelier((s) => s.selectPrompt);
  const selectImage = useAtelier((s) => s.selectImage);
  const selectCluster = useAtelier((s) => s.selectCluster);
  const clearSearch = useAtelier((s) => s.clearSearch);
  const undo = useAtelier((s) => s.undo);
  const redo = useAtelier((s) => s.redo);
  const setGraphScope = useAtelier((s) => s.setGraphScope);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const meta = e.metaKey || e.ctrlKey;
      const target = e.target;

      // Always honour Esc and Cmd-K, even from inputs.
      if (e.key === "Escape") {
        if (paletteOpen) {
          toggleCommandPalette();
          e.preventDefault();
          return;
        }
        // Otherwise let inputs handle their own Esc.
        if (!isEditableTarget(target)) {
          selectImage(null);
          selectCluster(null);
          clearSearch();
        }
        return;
      }

      if (meta && e.key.toLowerCase() === "k") {
        toggleCommandPalette();
        e.preventDefault();
        return;
      }

      // ⌘Z / ⌘⇧Z when not editing — let inputs/textareas keep native undo.
      if (meta && e.key.toLowerCase() === "z") {
        if (isEditableTarget(target)) return;
        if (e.shiftKey) redo();
        else undo();
        e.preventDefault();
        return;
      }

      // The rest only fire when the user isn't typing.
      if (isEditableTarget(target)) return;
      if (!meta) return;

      if (e.key === "0") { setView("projects"); e.preventDefault(); return; }
      if (e.key === "1") { setView("gallery"); e.preventDefault(); return; }
      if (e.key === "2") {
        // ⌘2 → project graph; ⌘⇧2 not used. Global graph is ⌘⇧G below.
        void setGraphScope("project");
        setView("graph");
        e.preventDefault();
        return;
      }
      if (e.key === "3") { setView("prompts"); e.preventDefault(); return; }
      if (e.key === ",") { setView("settings"); e.preventDefault(); return; }
      if (e.shiftKey && e.key.toLowerCase() === "g") {
        void setGraphScope("all");
        setView("graph");
        e.preventDefault();
        return;
      }

      if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        void (async () => {
          const p = await createPrompt({ text: "" });
          setView("prompts");
          selectPrompt(p.id);
        })();
        return;
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    setView,
    createPrompt,
    selectPrompt,
    selectImage,
    selectCluster,
    clearSearch,
    undo,
    redo,
    setGraphScope,
    toggleCommandPalette,
    paletteOpen,
  ]);
}
