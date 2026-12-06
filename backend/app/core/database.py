from typing import Any, AsyncGenerator, Generator, Union
import re
from fastapi import Request
from sqlalchemy import create_engine, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import declarative_base, sessionmaker, Session
from backend.app.core.config import settings
from backend.app.core.logging import logger

Base = declarative_base()

def sanitize_database_url(url: str) -> str:
    """
    Sanitizes database connection URLs:
    1. Normalizes postgres:// and postgresql:// to postgresql+psycopg2://
    2. Corrects unencoded special characters (e.g. '@' in passwords) that break RFC 3986 parsing
       and cause psycopg2 to misidentify parts of the password as the host.
    3. Enforces sslmode=require for Supabase / cloud database endpoints.
    4. Handles IPv6-only Supabase endpoints gracefully when DNS resolution drops.
    """
    if not url or "://" not in url:
        return url

    # Normalize driver prefix
    if url.startswith("postgres://"):
        url = url.replace("postgres://", "postgresql+psycopg2://", 1)
    elif url.startswith("postgresql://") and not url.startswith("postgresql+"):
        url = url.replace("postgresql://", "postgresql+psycopg2://", 1)

    scheme, remainder = url.split("://", 1)
    if "@" in remainder:
        # The host and database appear after the LAST '@'
        last_at_idx = remainder.rfind("@")
        auth_part = remainder[:last_at_idx]
        host_part = remainder[last_at_idx + 1:]

        if ":" in auth_part:
            from urllib.parse import quote, unquote
            user, pwd = auth_part.split(":", 1)
            # unquote first to prevent double-encoding, then quote with safe=""
            clean_user = quote(unquote(user), safe="")
            clean_pwd = quote(unquote(pwd), safe="")
            url = f"{scheme}://{clean_user}:{clean_pwd}@{host_part}"

    # Ensure SSL requirement on cloud databases (Supabase, Neon, etc.)
    if ("supabase.co" in url or "pooler.supabase.com" in url) and "sslmode" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}sslmode=require"

    # For db.alkyogizjqdtbynzlsvd.supabase.co, attempt DNS resolution;
    # if it fails or running on Windows, bypass DNS lookup using direct IPv6 literal
    if "db.alkyogizjqdtbynzlsvd.supabase.co" in url:
        import platform
        use_literal = platform.system() == "Windows"
        if not use_literal:
            try:
                import socket
                socket.getaddrinfo("db.alkyogizjqdtbynzlsvd.supabase.co", 5432)
            except Exception:
                use_literal = True
        if use_literal:
            url = url.replace(
                "db.alkyogizjqdtbynzlsvd.supabase.co",
                "[2406:da14:1d4f:7401:d9d6:9c42:8e0c:763c]"
            )

    return url


def sanitize_async_database_url(url: str) -> str:
    """Builds an asyncpg-compatible SQLAlchemy connection URL without libpq-only query params."""
    clean = sanitize_database_url(url)
    if clean.startswith("postgresql+psycopg2://"):
        clean = clean.replace("postgresql+psycopg2://", "postgresql+asyncpg://", 1)
    elif clean.startswith("postgresql://"):
        clean = clean.replace("postgresql://", "postgresql+asyncpg://", 1)
    elif clean.startswith("postgres://"):
        clean = clean.replace("postgres://", "postgresql+asyncpg://", 1)
    # Remove libpq sslmode query param; asyncpg passes SSL via connect_args
    clean = re.sub(r"([?&])sslmode=[^&]+&?", r"\1", clean).rstrip("?&")
    return clean


# Connection pooling optimized for serverless / free-tier host (Render / Supabase pooler)
engine = None
SessionLocal = None
async_engine = None
AsyncSessionLocal = None

if settings.DATABASE_URL:
    try:
        db_url = sanitize_database_url(settings.DATABASE_URL)
        is_transaction_pooler = "pooler.supabase.com" in db_url or ":6543/" in db_url

        engine = create_engine(
            db_url,
            pool_pre_ping=True,  # Detect and discard dead connections automatically
            pool_recycle=300,    # Recycle connections after 5 minutes
            pool_size=10 if is_transaction_pooler else 5,
            max_overflow=20 if is_transaction_pooler else 10,
            pool_timeout=15,
            connect_args={"connect_timeout": 10},
            echo=False,
        )
        SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        logger.info("SQLAlchemy database engine initialized successfully.")

        async_url = sanitize_async_database_url(settings.DATABASE_URL)
        if async_url.startswith("postgresql+asyncpg://"):
            async_connect_args: dict[str, Any] = {"timeout": 10}
            if "supabase.co" in async_url or "pooler.supabase.com" in async_url:
                async_connect_args["ssl"] = "require"
            if is_transaction_pooler:
                # Required for PgBouncer / Supabase Transaction Pooler (:6543)
                async_connect_args["statement_cache_size"] = 0
                async_connect_args["prepared_statement_cache_size"] = 0

            async_engine = create_async_engine(
                async_url,
                pool_pre_ping=True,
                pool_recycle=300,
                pool_size=10 if is_transaction_pooler else 5,
                max_overflow=20 if is_transaction_pooler else 10,
                pool_timeout=15,
                connect_args=async_connect_args,
                echo=False,
            )
            AsyncSessionLocal = async_sessionmaker(
                bind=async_engine,
                expire_on_commit=False,
                class_=AsyncSession,
            )
            logger.info("SQLAlchemy asyncpg engine initialized successfully.")
    except Exception as e:
        logger.error(f"Failed to initialize SQLAlchemy database engine: {e}")
        engine = None
        SessionLocal = None
        async_engine = None
        AsyncSessionLocal = None


def get_db() -> Generator[Session, None, None]:
    """
    Dependency that yields a database session and safely closes it upon request completion.
    """
    if SessionLocal is None:
        raise RuntimeError("Database connection is not configured. Set DATABASE_URL.")
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


async def get_hot_db(request: Request) -> AsyncGenerator[Union[AsyncSession, Session], None]:
    """
    Yields a non-blocking asyncpg AsyncSession on hot endpoints in production, while
    respecting sync `get_db` dependency overrides in automated test suites cleanly.
    """
    override_fn = request.app.dependency_overrides.get(get_db)
    if override_fn is not None:
        res = override_fn()
        if hasattr(res, "__next__"):
            db = next(res)
            try:
                yield db
            finally:
                try:
                    next(res)
                except StopIteration:
                    pass
        else:
            yield res
        return

    if AsyncSessionLocal is not None:
        async with AsyncSessionLocal() as async_session:
            yield async_session
        return

    if SessionLocal is None:
        raise RuntimeError("Database connection is not configured. Set DATABASE_URL.")
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def check_db_connection() -> bool:
    """
    Diagnostic helper to test real database connectivity.
    """
    if engine is None:
        return False
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return True
    except Exception as e:
        logger.warning(f"Database connection check failed: {e}")
        return False
