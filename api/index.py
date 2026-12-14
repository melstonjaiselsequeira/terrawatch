import sys
from pathlib import Path
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from main import app as backend_app, health, analyze  # noqa: E402

app = FastAPI()

# Primary API mount at /api/*
app.mount("/api", backend_app)

# Fallback aliases in case the host strips the /api prefix
app.add_api_route("/health", health, methods=["GET"])
app.add_api_route("/analyze", analyze, methods=["POST"])

# Fallback static frontend serving in case Vercel routes / to api/index.py
DIST_DIR = ROOT / "frontend" / "dist"
if DIST_DIR.is_dir():
    app.mount("/", StaticFiles(directory=str(DIST_DIR), html=True), name="frontend")
