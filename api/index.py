import sys
from pathlib import Path
from fastapi import FastAPI

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from main import app as backend_app

app = FastAPI()
app.mount("/api", backend_app)
