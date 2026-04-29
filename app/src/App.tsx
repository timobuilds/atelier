import { useEffect, useState } from "react";

import { CommandPalette } from "./components/CommandPalette";
import { ContextualPanel } from "./components/ContextualPanel";
import { DropZone } from "./components/DropZone";
import { OnboardingTour } from "./components/OnboardingTour";
import { Sidebar } from "./components/Sidebar";
import { Toaster } from "./components/Toaster";
import { UsageTracker } from "./components/UsageTracker";
import { Welcome } from "./components/Welcome";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { ProjectSettings } from "./views/ProjectSettings";
import { Projects } from "./views/Projects";
import { useAtelier } from "./state/store";
import { Gallery } from "./views/Gallery";
import { Graph } from "./views/Graph";
import { Prompts } from "./views/Prompts";
import { Settings } from "./views/Settings";

export default function App() {
  const view = useAtelier((s) => s.view);
  const initialize = useAtelier((s) => s.initialize);
  const refreshImages = useAtelier((s) => s.refreshImages);
  const applyIngestEvent = useAtelier((s) => s.applyIngestEvent);
  const ingest = useAtelier((s) => s.ingest);

  const [paletteOpen, setPaletteOpen] = useState(false);
  useGlobalShortcuts(() => setPaletteOpen((v) => !v), paletteOpen);

  const applyGenerationEvent = useAtelier((s) => s.applyGenerationEvent);
  useEffect(() => {
    void initialize();
    const unsubIngest = window.atelier.images.onIngestProgress((event) => {
      applyIngestEvent(event);
    });
    const unsubGeneration = window.atelier.prompts.onGenerationProgress((event) => {
      applyGenerationEvent(event);
    });
    return () => {
      unsubIngest();
      unsubGeneration();
    };
  }, [initialize, applyIngestEvent, applyGenerationEvent]);

  // After a session finishes, pull the canonical list to reconcile order.
  useEffect(() => {
    if (ingest && !ingest.active) void refreshImages();
  }, [ingest, refreshImages]);

  return (
    <div className="h-screen w-screen flex relative overflow-hidden text-fg">
      <Sidebar />
      <Workspace view={view} />
      <ContextualPanel />
      <IngestProgressStrip />
      <DropZone />
      <Welcome />
      <OnboardingTour />
      <Toaster />
      <UsageTracker />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function Workspace({ view }: { view: ReturnType<typeof useAtelier.getState>["view"] }) {
  return (
    <main className="flex-1 min-w-0 bg-bg border-l border-border relative">
      {view === "projects" && <Projects />}
      {view === "graph" && <Graph />}
      {view === "gallery" && <Gallery />}
      {view === "prompts" && <Prompts />}
      {view === "project-settings" && <ProjectSettings />}
      {view === "settings" && <Settings />}
    </main>
  );
}

function IngestProgressStrip() {
  const ingest = useAtelier((s) => s.ingest);
  if (!ingest?.active) return null;
  const pct = ingest.totalCount > 0
    ? Math.round((ingest.completedCount / ingest.totalCount) * 100)
    : 0;
  return (
    <div className="absolute top-0 left-[220px] right-0 h-0.5 z-40 bg-border">
      <div
        className="h-full bg-accent transition-all duration-200"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
