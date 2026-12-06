"""
WebRTC ICE / TURN Server Resolution Service
Supports Metered Free/Open Relay TURN credentials (20 GB free/mo on Open Relay or Metered App)
or explicit JSON overrides, cached in Redis to avoid repeated external HTTP calls.
"""

import json
from typing import Any, Dict, List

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


async def get_webrtc_ice_servers() -> List[Dict[str, Any]]:
    """
    Returns ICE servers (STUN + Metered TURN when configured) for candidate and invigilator
    RTCPeerConnections without exposing Metered API secret keys to browser clients.
    """
    # 1. Explicit JSON override
    if settings.WEBRTC_ICE_SERVERS_JSON:
        try:
            parsed = json.loads(settings.WEBRTC_ICE_SERVERS_JSON)
            if isinstance(parsed, list) and parsed:
                return parsed
        except Exception as e:
            logger.warning(f"Invalid WEBRTC_ICE_SERVERS_JSON ignored: {e}")

    # 2. Metered TURN / Open Relay REST credentials endpoint
    app_name = (settings.METERED_APP_NAME or "").strip()
    secret_key = (settings.METERED_SECRET_KEY or "").strip()
    if app_name and secret_key:
        domain = app_name if "." in app_name else f"{app_name}.metered.live"
        cache_key = f"webrtc:ice_servers:{domain}"
        cached = cache_get(cache_key)
        if isinstance(cached, list) and cached:
            return cached

        url = f"https://{domain}/api/v1/turn/credentials"
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                resp = await client.get(url, params={"apiKey": secret_key})
                resp.raise_for_status()
                turn_list = resp.json()
                if isinstance(turn_list, list) and turn_list:
                    merged = list(DEFAULT_STUN_SERVERS) + turn_list
                    cache_set(cache_key, merged, ttl_seconds=ICE_CACHE_TTL_SECONDS)
                    return merged
        except Exception as e:
            logger.warning(f"Metered TURN credential lookup failed (using STUN fallback): {e}")

    return list(DEFAULT_STUN_SERVERS)
