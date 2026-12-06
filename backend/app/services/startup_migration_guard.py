"""
Fast startup schema-migration guard for Render cold starts & wake-ups.

Computes a deterministic fingerprint of `bootstrap_service.py` + `SUPER_ADMIN_EMAIL`
and records it in `schema_bootstrap_state` after a clean migration pass. Subsequent
server restarts and Render wake-ups verify the fingerprint in a single ~20ms query
and skip re-running all 19 idempotent migration blocks unless code/config changed
or `/health/migrate` / `FORCE_STARTUP_MIGRATIONS=true` is invoked.
"""

from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
from typing import Dict

from sqlalchemy import text
from sqlalchemy.orm import Session

from backend.app.core.config import settings
from backend.app.core.logging import logger
from backend.app.services import bootstrap_service
from backend.app.services.bootstrap_service import run_all_schema_migrations


def compute_schema_fingerprint() -> str:
    """Return a deterministic short SHA-256 fingerprint for schema + super-admin bootstrap config."""
    hasher = hashlib.sha256()
    bootstrap_path = Path(bootstrap_service.__file__).resolve()
    try:
        hasher.update(bootstrap_path.read_bytes())
    except OSError:
        hasher.update(b"bootstrap_fallback")
    hasher.update(b"|")
    admin_email = getattr(settings, "SUPER_ADMIN_DEFAULT_EMAIL", None) or getattr(settings, "SUPER_ADMIN_EMAIL", "") or ""
    hasher.update(admin_email.strip().lower().encode("utf-8"))
    hasher.update(b"|ext-v2-screen-share")
    return hasher.hexdigest()[:24]


def _ensure_state_table(db: Session) -> None:
    db.execute(text("""
        CREATE TABLE IF NOT EXISTS schema_bootstrap_state (
            id INTEGER PRIMARY KEY,
            schema_hash VARCHAR(64) NOT NULL,
            applied_at TIMESTAMP WITH TIME ZONE NOT NULL
        );
    """))
    db.commit()


def ensure_quiz_configuration_extensions(db: Session) -> None:
    """Idempotently ensure incremental columns added outside bootstrap_service exist on PostgreSQL."""
    if db.bind and db.bind.dialect.name != "postgresql":
        return
    try:
        db.execute(text("SET LOCAL lock_timeout = '1500ms';"))
        db.execute(text(
            "ALTER TABLE quiz_configurations ADD COLUMN IF NOT EXISTS screen_share_enabled BOOLEAN NOT NULL DEFAULT false;"
        ))
        db.commit()
    except Exception as e:
        logger.warning(f"Incremental quiz_configurations column migration warning: {e}")
        try:
            db.rollback()
        except Exception:
            pass


def _read_recorded_hash(db: Session) -> str | None:
    try:
        row = db.execute(
            text("SELECT schema_hash FROM schema_bootstrap_state WHERE id = 1")
        ).fetchone()
        return str(row[0]) if row and row[0] else None
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return None


def _write_recorded_hash(db: Session, schema_hash: str) -> None:
    _ensure_state_table(db)
    now = datetime.now(timezone.utc)
    updated = db.execute(
        text("""
            UPDATE schema_bootstrap_state
            SET schema_hash = :schema_hash, applied_at = :applied_at
            WHERE id = 1
        """),
        {"schema_hash": schema_hash, "applied_at": now},
    ).rowcount
    if not updated:
        db.execute(
            text("""
                INSERT INTO schema_bootstrap_state (id, schema_hash, applied_at)
                VALUES (1, :schema_hash, :applied_at)
            """),
            {"schema_hash": schema_hash, "applied_at": now},
        )
    db.commit()


def run_startup_migrations_if_needed(db: Session, force: bool = False) -> Dict[str, str]:
    """
    Run `run_all_schema_migrations(db)` only when forced or when the recorded schema
    fingerprint does not match the current codebase + bootstrap configuration.
    """
    force_env = os.getenv("FORCE_STARTUP_MIGRATIONS", "").strip().lower() in ("1", "true", "yes")
    should_force = force or force_env
    current_hash = compute_schema_fingerprint()

    if not should_force:
        recorded_hash = _read_recorded_hash(db)
        if recorded_hash == current_hash:
            logger.info(
                f"Startup migrations skipped (schema fingerprint {current_hash[:12]} already verified)."
            )
            return {"status": "SKIPPED_UP_TO_DATE", "schema_hash": current_hash}

    results = run_all_schema_migrations(db)
    ensure_quiz_configuration_extensions(db)
    all_ok = bool(results) and all(val == "OK" for val in results.values())
    if all_ok:
        try:
            _write_recorded_hash(db, current_hash)
        except Exception as e:
            logger.warning(f"Failed to persist schema_bootstrap_state fingerprint: {e}")
            try:
                db.rollback()
            except Exception:
                pass
    return results
