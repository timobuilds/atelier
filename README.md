# Atelier

Atelier is a macOS desktop app for **visual semantic exploration**: drop a folder of reference images, watch them cluster by meaning, distill prompts that fit your project's vision, and generate variations in seconds.

The thesis: **the user's context is the IP** — your library, embeddings, prompts, and project vision live locally; image bytes go to cloud APIs (Gemini for analysis, fal.ai / OpenAI for generation), but the durable, structured artifacts of your taste stay on your machine.

- **Desktop app**: Electron + React + Tailwind (`app/`)
- **Sidecar**: FastAPI + embedded Qdrant + cloud engine adapters (`sidecar/`)
- **Local data**: SQLite, Qdrant vectors, content-hashed file library, API keys (macOS Keychain). All under Electron `userData`.

## Discover → Translate → Iterate

The product is shaped around three sub-jobs:

1. **Discover** — drop images, Gemini analyzes each one (description + structured concepts), and the graph view clusters them in a shared 1536-d Gemini-multimodal space.
2. **Translate** — set a project Vision (`editorial fashion, low-key, intimate not staged`). Atelier surfaces the most-aligned references and auto-composes prompt drafts that realize the vision, biased by the references' style.
3. **Iterate** — pick a model (FLUX Schnell ~$0.003/image, FLUX Pro for quality, OpenAI gpt-image-2 for variety), generate, rate, re-run, fork to variants. Every run is recorded in a sortable history per prompt.

## Quick Start

```bash
npm install
cd sidecar && uv sync && cd ..
npm run dev
```

On first launch:

1. **Welcome dialog** asks for your **Gemini** + **fal.ai** API keys (and optionally OpenAI). Keys are stored in macOS Keychain via `keytar` and injected into the sidecar at spawn time — the renderer never sees them.
2. A 3-step **onboarding tour** walks you through Discover → Translate → Iterate.
3. Drop a folder of reference images onto the workspace.

### Where to get keys

- **Gemini** — [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Free tier is 10 RPM / 250 RPD on Flash; paid tier recommended for production use.
- **fal.ai** — [fal.ai/dashboard/keys](https://fal.ai/dashboard/keys). Pay per generation (~$0.003/image on Schnell).
- **OpenAI** (optional) — [platform.openai.com/api-keys](https://platform.openai.com/api-keys). Used only if you select gpt-image-2 in the model picker.

## Requirements

| Component | Notes |
|-----------|-------|
| **macOS** (Apple Silicon recommended) | Tested on M-series; Intel should work but isn't a target. |
| **Node.js** (LTS) | `npm` at the root manages the `app` workspace. |
| **Python 3.11+** | Used by the sidecar runtime. |
| **[uv](https://github.com/astral-sh/uv)** | Must be on `PATH`; main spawns `uv run python -m atelier_sidecar`. |

If native modules break after Electron / OS changes:

```bash
npm run rebuild --workspace=app
```

## Repository Layout

```text
atelier/
├── app/          # Electron + Vite + React UI
├── sidecar/      # Python package: FastAPI + cloud engine adapters + Qdrant
└── package.json  # Root workspace scripts
```

## Development

### Full app

```bash
npm run dev
```

Starts Electron + renderer dev server. The main process auto-spawns the sidecar with paths inside Electron `userData`.

### Sidecar only

```bash
npm run dev:sidecar
```

Creates temp dirs under `$TMPDIR/atelier-dev/`, binds to port `8765`. Useful for hitting endpoints with `curl`.

### Typecheck

```bash
npm run typecheck
```

## Build

Compile the Electron renderer + main + preload:

```bash
npm run build --workspace=app
```

## Distribution (`.dmg`)

```bash
# 1. Bundle a relocatable Python 3.12 venv with every runtime dep into sidecar/dist/venv
bash sidecar/build_sidecar.sh

# 2. Build, package, produce an unsigned arm64 .dmg under app/release/
npm run dist --workspace=app
```

The `.dmg` lands at `app/release/Atelier-<version>-arm64.dmg`. With cloud-only engines the bundle drops dramatically — the v0.1 build was 454 MB, v0.2 targets <200 MB (the sidecar venv alone shrank from 1.3 GB to ~265 MB after dropping MLX / torch / spaCy / mflux).

What's bundled vs runtime:

- **Bundled** in the `.app`: Python 3.12, runtime deps (FastAPI, Qdrant client, scikit-learn, google-genai, httpx, Pillow, numpy), Electron, native modules. No model weights.
- **Runtime**: cloud APIs called per-call (Gemini for analysis + embedding, fal.ai for generation, OpenAI optional). API keys read from Keychain at spawn time.

The `.dmg` is unsigned — first launch needs right-click → **Open** to bypass Gatekeeper, or:

```bash
xattr -d com.apple.quarantine "/Applications/Atelier.app"
```

## Architecture

- **Renderer** (`app/src`): React UI, drag-and-drop ingest, state via Zustand, IPC calls through the preload bridge.
- **Main** (`app/electron/main`): SQLite metadata (`better-sqlite3`), Keychain access (`keytar`), library I/O, session state, sidecar lifecycle, generation orchestration with run history.
- **Sidecar** (`sidecar/atelier_sidecar`): cloud engine adapters (Gemini Vision + Embed, fal.ai FLUX Schnell/Dev/Pro, OpenAI gpt-image-2), Qdrant vector store, FastAPI routes for ingest / search / clusters / generate.
- **Contracts**: TypeScript (`app/src/shared/contract.ts`) and Pydantic (`sidecar/atelier_sidecar/schemas.py`) must stay aligned.

```mermaid
flowchart LR
  U[User]
  R[Renderer<br/>React]
  P[Preload]
  M[Electron Main<br/>SQLite + Keychain]
  S[Sidecar<br/>FastAPI]
  Q[(Qdrant)]
  K[(Keychain)]
  G[Gemini API<br/>vision + embed]
  F[fal.ai API<br/>FLUX gen]
  O[OpenAI API<br/>gpt-image-2]

  U --> R --> P --> M
  K --> M
  M -->|spawn with API keys in env| S
  S <--> Q
  S --> G
  S --> F
  S --> O
  M -->|ingest/search/generate| S
  S -->|SSE/JSON| M
```

### Vector retrieval and storage

All **vector payloads are stored locally**. The sidecar uses **embedded Qdrant on disk** (under Electron `userData`), not a remote Qdrant cluster. Cloud calls (Gemini, etc.) compute embeddings; persisted vectors remain on device.

**Why Qdrant (vs Chroma or Weaviate)?**

| Option | Fit for Atelier |
|--------|-----------------|
| **Qdrant (embedded)** | Strong ANN performance, predictable API, straightforward local persistence — matches desktop-first architecture. |
| **Chroma** | Fast to prototype; weaker fit if you care about retrieval behavior under growing, filtered workloads compared to mature ANN backends. |
| **Weaviate** | Powerful in managed/server setups; heavier operational footprint than you need while the product stays local-desktop centric. |

If requirements change later, treat the vector layer as swappable behind a thin store abstraction rather than rewriting ingest first.

### PDF and video (future)

Adding PDFs and video is primarily an **indexing pipeline and metadata model** problem (chunks, pages, time ranges, frame segments), then choosing embedding strategies (e.g. Gemini multimodal or text-derived vectors per segment). Prefer **modality-aware records** (`asset_type`, `segment_*`, embedding model/version) and migrations over swapping databases up front unless you hit concrete limits.

## Troubleshooting

- **`uv: command not found`** — install `uv`, restart your shell.
- **Sidecar boot fails** — verify Python ≥ 3.11; run `cd sidecar && uv sync`.
- **"Daily quota exhausted" toast** — you've hit the Gemini free-tier 250 RPD wall. Wait for the quota window or upgrade your Google AI plan. Atelier falls back to a templated path so you still get *something* until then.
- **Generation fails with "API key not configured"** — open Settings → API keys and add fal.ai (FLUX) or OpenAI (gpt-image-2) depending on which model you picked.
- **Native module load errors** — `npm run rebuild --workspace=app`.
- **Gatekeeper blocks first launch of the `.dmg`** — right-click → **Open**, or `xattr -d com.apple.quarantine`.

## Notes for Contributors

- Keep contracts in sync: `app/src/shared/contract.ts` ↔ `sidecar/atelier_sidecar/schemas.py`.
- If you change sidecar runtime deps in `pyproject.toml`, rerun `bash sidecar/build_sidecar.sh` before packaging.
- If you change native Node deps, run `npm run rebuild --workspace=app`.
- The cost numbers in the model picker (`Prompts.tsx`) and the renderer's UsageTracker mirror `usage.py`'s `FLAT_PER_IMAGE_USD` — keep both in step.

---

Current version: `0.0.0` (early development; v0.2 cloud-first build).
