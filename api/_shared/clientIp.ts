import net from 'node:net';

/**
 * Normalizes a single IP candidate from proxy headers or socket metadata:
 * - Rejects control chars, whitespace-padded invalid strings, or non-IP values
 * - Strips bracketed IPv6 (`[::1]`, `[2001:db8::1]:443`)
 * - Strips IPv6 zone suffixes (`%eth0`)
 * - Strips explicit IPv4 `:port`
 * - Unwraps IPv4-mapped IPv6 (`::ffff:203.0.113.5` -> `203.0.113.5`)
 */
export function normalizeIpCandidate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > 128 || /[\r\n\0\s]/.test(candidate)) {
    return null;
  }

  // Handle bracketed IPv6 with optional port: [2001:db8::1]:443 or [::1]
  if (candidate.startsWith('[')) {
    const closeIdx = candidate.indexOf(']');
    if (closeIdx <= 1) return null;
    const afterBracket = candidate.slice(closeIdx + 1);
    if (afterBracket && !/^:\d{1,5}$/.test(afterBracket)) {
      return null;
    }
    candidate = candidate.slice(1, closeIdx);
  } else {
    // Strip IPv4 :port ONLY if there is a single colon (IPv6 always has >=2 colons)
    const firstColon = candidate.indexOf(':');
    if (firstColon > 0 && candidate.indexOf(':', firstColon + 1) === -1) {
      const maybePort = candidate.slice(firstColon + 1);
      if (/^\d{1,5}$/.test(maybePort)) {
        candidate = candidate.slice(0, firstColon);
      } else {
        return null;
      }
    }
  }

  // Strip IPv6 zone identifier if present (e.g., fe80::1%eth0)
  const zoneIdx = candidate.indexOf('%');
  if (zoneIdx !== -1) {
    const zone = candidate.slice(zoneIdx + 1);
    if (!zone || !/^[A-Za-z0-9._-]{1,32}$/.test(zone)) {
      return null;
    }
    candidate = candidate.slice(0, zoneIdx);
  }

  const lower = candidate.toLowerCase();
  const mappedPrefix = '::ffff:';
  if (lower.startsWith(mappedPrefix)) {
    const embeddedV4 = candidate.slice(mappedPrefix.length);
    if (net.isIP(embeddedV4) === 4) {
      return embeddedV4;
    }
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 0) return null;
  return lower;
}

function getHeaderValues(headers: Record<string, unknown> | undefined, targetName: string): string[] {
  if (!headers || typeof headers !== 'object') return [];
  const lowerTarget = targetName.toLowerCase();
  const values: string[] = [];

  for (const [key, rawVal] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerTarget) continue;
    const items = Array.isArray(rawVal) ? rawVal : [rawVal];
    for (const item of items) {
      if (typeof item !== 'string') continue;
      for (const part of item.split(',')) {
        const trimmed = part.trim();
        if (trimmed) values.push(trimmed);
      }
    }
  }
  return values;
}

/**
 * Extracts a trusted client IP address for rate-limiting and logging.
 * Deliberately ignores spoofable `X-Forwarded-For` left-most values and validates every candidate with `net.isIP`.
 * Precedence:
 *   1. `x-vercel-forwarded-for` (overwritten by Vercel edge ingress)
 *   2. `x-real-ip` (single proxy-set IP header)
 *   3. `req.socket.remoteAddress` (direct transport peer)
 *   4. `'unknown'` fallback when no valid trusted IP is available
 */
export function getTrustedClientIp(req: any): string {
  const headers = req?.headers as Record<string, unknown> | undefined;

  for (const candidate of getHeaderValues(headers, 'x-vercel-forwarded-for')) {
    const normalized = normalizeIpCandidate(candidate);
    if (normalized) return normalized;
  }

  // Accept x-real-ip only if every supplied token isn't ambiguous garbage; take first valid normalized IP
  const realIpCandidates = getHeaderValues(headers, 'x-real-ip');
  if (realIpCandidates.length === 1) {
    const normalized = normalizeIpCandidate(realIpCandidates[0]);
    if (normalized) return normalized;
  }

  const remoteAddr = normalizeIpCandidate(req?.socket?.remoteAddress);
  if (remoteAddr) return remoteAddr;

  return 'unknown';
}
