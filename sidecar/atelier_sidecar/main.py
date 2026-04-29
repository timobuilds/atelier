from __future__ import annotations

import argparse
import socket
from pathlib import Path

import uvicorn
from fastapi import FastAPI

from . import __version__
from .config import CloudConfig
from .engines.registry import EngineRegistry
from .routers import clusters, engines, generate, graph, ingest, search, system
from .store.qdrant import VectorStore
from .usage import UsageRecorder


def create_app(models_dir: Path, qdrant_dir: Path, db_path: Path | None = None) -> FastAPI:
    app = FastAPI(title="Atelier Sidecar", version=__version__)

    cloud = CloudConfig.from_env()
    app.state.cloud = cloud
    # Usage recorder writes to the same atelier.db (single writer for
    # api_usage; main only owns the schema migration).
    app.state.usage = UsageRecorder(str(db_path) if db_path else None)
    app.state.engines = EngineRegistry(models_dir, cloud, app.state.usage)
    # v0.2 embedding is Gemini Embedding 001 at 1536d (see engines/gemini_embed.py).
    # The store will refuse to upsert vectors of the wrong size; the renderer
    # surfaces a "Reanalyze your library" prompt when an existing collection
    # has a different vector size.
    app.state.store = VectorStore(qdrant_dir, vector_size=1536)
    app.state.atelier_db_path = str(db_path) if db_path else None

    app.include_router(system.router)
    app.include_router(engines.router)
    app.include_router(ingest.router)
    app.include_router(search.router)
    app.include_router(graph.router)
    app.include_router(clusters.router)
    app.include_router(generate.router)
    return app


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run() -> None:
    parser = argparse.ArgumentParser(prog="atelier_sidecar")
    parser.add_argument("--port", type=int, default=0,
                        help="Port to bind. 0 = let OS pick.")
    parser.add_argument("--port-file", type=str, default=None,
                        help="If set, write the chosen port to this file once bound.")
    parser.add_argument("--log-level", type=str, default="info")
    parser.add_argument("--models-dir", type=str, required=True,
                        help="Directory under which engine model weights are stored.")
    parser.add_argument("--qdrant-dir", type=str, required=True,
                        help="Directory for Qdrant embedded storage.")
    parser.add_argument("--db-path", type=str, default=None,
                        help="Path to the SQLite database (read-only access for joins).")
    args = parser.parse_args()

    port = args.port if args.port else find_free_port()

    app = create_app(
        models_dir=Path(args.models_dir).expanduser(),
        qdrant_dir=Path(args.qdrant_dir).expanduser(),
        db_path=Path(args.db_path).expanduser() if args.db_path else None,
    )
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level=args.log_level,
        access_log=False,
    )
    server = uvicorn.Server(config)
    app.state.server = server

    if args.port_file:
        Path(args.port_file).write_text(str(port))

    server.run()
