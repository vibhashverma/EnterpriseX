"""Writes the FastAPI OpenAPI document to docs/api/finance-service.openapi.json (run: python export_openapi.py)."""
import json
import pathlib

from app.main import app

out = pathlib.Path(__file__).resolve().parents[2] / "docs" / "api" / "finance-service.openapi.json"
out.write_text(json.dumps(app.openapi(), indent=2, sort_keys=True) + "\n", encoding="utf-8")
print(f"wrote {out}")
