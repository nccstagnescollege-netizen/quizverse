"""
WebRTC ICE / TURN Server Resolution Service
Supports Metered Free/Open Relay TURN credentials (20 GB free/mo on Open Relay or Metered App)
or explicit JSON overrides, cached in Redis to avoid repeated external HTTP calls.
"""

import json
import re
from typing import Any, Dict, List, Tuple

import httpx

from backend.app.core.config import settings
from backend.app.core.logging import logger
from backend.app.core.redis import cache_get, cache_set

ICE_CACHE_TTL_SECONDS = 3600  # 1 hour

DEFAULT_STUN_SERVERS: List[Dict[str, Any]] = [
    {"urls": "stun:stun.l.google.com:19302"},
    {"urls": "stun:stun1.l.google.com:19302"},
    {"urls": "stun:stun.cloudflare.com:3478"},
]


def _normalize_metered_domain(raw_app: str) -> str:
    clean_app = re.sub(r"^https?://", "", raw_app.strip(), flags=re.IGNORECASE).split("/")[0].strip()
    return clean_app if "." in clean_app else f"{clean_app}.metered.live"


async def resolve_webrtc_ice_servers() -> Tuple[List[Dict[str, Any]], str]:
    """
    Returns `(ice_servers, source)` where `source` is one of:
    'custom_json', 'metered_turn', or 'stun_fallback'.
    """
    if settings.WEBRTC_ICE_SERVERS_JSON:
        try:
            parsed = json.loads(settings.WEBRTC_ICE_SERVERS_JSON)
            if isinstance(parsed, list) and parsed:
                return parsed, "custom_json"
        except Exception as e:
            logger.warning(f"Invalid WEBRTC_ICE_SERVERS_JSON ignored: {e}")

    app_name = (settings.METERED_APP_NAME or "").strip()
    secret_key = (settings.METERED_SECRET_KEY or "").strip()
    if app_name and secret_key:
        domain = _normalize_metered_domain(app_name)
        cache_key = f"webrtc:ice_servers:{domain}"
        cached = cache_get(cache_key)
        if isinstance(cached, list) and cached:
            return cached, "metered_turn"

        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                # 1. Standard credential-scoped apiKey lookup
                creds_url = f"https://{domain}/api/v1/turn/credentials"
                resp = await client.get(creds_url, params={"apiKey": secret_key})

                # 2. If user supplied account secretKey instead of apiKey, generate/use temporary TURN credential
                if resp.status_code in (400, 401, 403):
                    create_url = f"https://{domain}/api/v1/turn/credential"
                    c_resp = await client.post(
                        create_url,
                        params={"secretKey": secret_key},
                        json={"expiryInSeconds": ICE_CACHE_TTL_SECONDS * 2, "label": "quizverse-auto"},
                    )
                    if c_resp.is_success:
                        created = c_resp.json()
                        gen_api_key = created.get("apiKey")
                        if gen_api_key:
                            resp = await client.get(creds_url, params={"apiKey": gen_api_key})

                resp.raise_for_status()
                turn_list = resp.json()
                if isinstance(turn_list, list) and turn_list:
                    merged = list(DEFAULT_STUN_SERVERS) + turn_list
                    cache_set(cache_key, merged, ttl_seconds=ICE_CACHE_TTL_SECONDS)
                    return merged, "metered_turn"
        except Exception as e:
            logger.warning(f"Metered TURN credential lookup failed (using STUN fallback): {e}")

    return list(DEFAULT_STUN_SERVERS), "stun_fallback"


async def get_webrtc_ice_servers() -> List[Dict[str, Any]]:
    """
    Returns ICE servers (STUN + Metered TURN when configured) for candidate and invigilator
    RTCPeerConnections without exposing Metered API secret keys to browser clients.
    """
    servers, _ = await resolve_webrtc_ice_servers()
    return servers
