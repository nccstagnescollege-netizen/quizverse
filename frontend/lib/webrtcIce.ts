const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/**
 * Resolves ICE servers for RTCPeerConnection, preferring backend-supplied Metered TURN/STUN
 * servers when available, then client env overrides, and finally public STUN servers.
 */
export function resolveIceServers(serverProvided?: RTCIceServer[] | null): RTCIceServer[] {
  if (Array.isArray(serverProvided) && serverProvided.length > 0) {
    return serverProvided;
  }

  try {
    if (process.env.NEXT_PUBLIC_WEBRTC_ICE_SERVERS) {
      const parsed = JSON.parse(process.env.NEXT_PUBLIC_WEBRTC_ICE_SERVERS);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Ignore malformed env JSON and fall back cleanly
  }

  const servers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS];
  if (process.env.NEXT_PUBLIC_TURN_URL) {
    servers.push({
      urls: process.env.NEXT_PUBLIC_TURN_URL,
      username: process.env.NEXT_PUBLIC_TURN_USERNAME || undefined,
      credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL || undefined,
    });
  }
  return servers;
}
