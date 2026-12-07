import crypto from 'node:crypto';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.aws.internal',
]);

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
];

function isBlockedIpv4Tuple(o1: number, o2: number, o3: number): boolean {
  if (o1 === 0) return true; // 0.0.0.0/8 ("this network")
  if (o1 === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (o1 === 127) return true; // 127.0.0.0/8 (loopback)
  if (o1 === 169 && o2 === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (o1 === 192 && o2 === 0 && o3 === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (o1 === 192 && o2 === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (o1 === 198 && (o2 === 18 || o2 === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (o1 >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function isBlockedIpv4String(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return isBlockedIpv4Tuple(nums[0], nums[1], nums[2]);
}

function parseIpv6Hextets(rawIpv6: string): number[] | null {
  let addr = rawIpv6.toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || net.isIP(tok) !== 4) return null;
        const octets = tok.split('.').map((n) => Number(n));
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const hextets = parseSegment(addr);
    return hextets && hextets.length === 8 ? hextets : null;
  }

  const head = parseSegment(doubleColonParts[0]);
  const tail = parseSegment(doubleColonParts[1]);
  if (!head || !tail) return null;
  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function isBlockedIpv6String(ip: string): boolean {
  const h = parseIpv6Hextets(ip);
  if (!h) return true;

  // :: (unspecified) or ::1 (loopback)
  const allZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  if (allZeroPrefix && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6), ::/96 (deprecated IPv4-compatible), 64:ff9b::/96 (NAT64)
  const isIpv4Mapped =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
  const isIpv4Compat = allZeroPrefix;
  const isNat64 =
    h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;

  if (isIpv4Mapped || isIpv4Compat || isNat64) {
    const o1 = (h[6] >> 8) & 0xff;
    const o2 = h[6] & 0xff;
    const o3 = (h[7] >> 8) & 0xff;
    return isBlockedIpv4Tuple(o1, o2, o3);
  }

  // fc00::/7 Unique Local IPv6 (private), fe80::/10 link-local, ff00::/8 multicast, 100::/64 discard
  if ((h[0] & 0xfe00) === 0xfc00) return true;
  if ((h[0] & 0xffc0) === 0xfe80) return true;
  if ((h[0] & 0xff00) === 0xff00) return true;
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;

  return false;
}

/**
 * Validates a Web Push endpoint against SSRF and insecure transport targets:
 * - Requires HTTPS on default/443 port only, with no embedded URL credentials
 * - Blocks localhost, internal/local suffixes, cloud metadata hostnames
 * - Blocks private, loopback, link-local, CGNAT, multicast, and IPv4-mapped IPv6 addresses
 */
export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 12 || endpoint.length > 2048) return false;
  if (/[\x00-\x20\x7F]/.test(endpoint)) return false;

  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port !== '' && parsed.port !== '443') return false;

    const bareHost = parsed.hostname
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '')
      .toLowerCase();

    if (!bareHost) return false;
    if (BLOCKED_HOSTNAMES.has(bareHost)) return false;
    if (BLOCKED_SUFFIXES.some((suffix) => bareHost.endsWith(suffix))) return false;
    // Reject single-integer or hex/octal-style single-label IP aliases not already normalized
    if (/^(?:\d+|0x[0-9a-f]+)$/i.test(bareHost)) return false;

    const ipFamily = net.isIP(bareHost);
    if (ipFamily === 4) {
      return !isBlockedIpv4String(bareHost);
    }
    if (ipFamily === 6) {
      return !isBlockedIpv6String(bareHost);
    }

    // Require at least one dot in public DNS hostnames
    if (!bareHost.includes('.')) return false;

    return true;
  } catch {
    return false;
  }
}

export function isValidBase64UrlKey(value: unknown, minBytes: number, maxBytes: number): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length >= minBytes && decoded.length <= maxBytes;
}

/**
 * Generates an RFC 8292 VAPID Authorization header (`vapid t=..., k=...`) using ES256.
 */
export function buildVapidAuthHeader(
  endpoint: string,
  subject: string,
  vapidPublicKey: string,
  vapidPrivateKey: string
): string {
  const pubBuf = Buffer.from(vapidPublicKey, 'base64url');
  const privBuf = Buffer.from(vapidPrivateKey, 'base64url');
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04 || privBuf.length !== 32) {
    throw new Error('Invalid VAPID key format');
  }

  const audience = new URL(endpoint).origin;
  const headerB64 = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      sub: subject,
    })
  ).toString('base64url');

  const unsignedToken = `${headerB64}.${payloadB64}`;
  const privateKeyObj = crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pubBuf.subarray(1, 33).toString('base64url'),
      y: pubBuf.subarray(33, 65).toString('base64url'),
      d: privBuf.toString('base64url'),
    },
    format: 'jwk',
  });

  const signature = crypto.sign('sha256', Buffer.from(unsignedToken, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });

  return `vapid t=${unsignedToken}.${signature.toString('base64url')}, k=${vapidPublicKey}`;
}

/**
 * Encrypts a push payload per RFC 8291 (`aes128gcm`) using Node built-in crypto.
 */
export function encryptWebPushPayload(
  plaintext: string,
  p256dhBase64Url: string,
  authBase64Url: string
): Buffer {
  const uaPublic = Buffer.from(p256dhBase64Url, 'base64url');
  const authSecret = Buffer.from(authBase64Url, 'base64url');

  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) {
    throw new Error('Invalid subscriber keys');
  }

  const localEcdh = crypto.createECDH('prime256v1');
  localEcdh.generateKeys();
  const asPublic = localEcdh.getPublicKey();
  const ecdhSecret = localEcdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const paddedPlaintext = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const recordSizeBuf = Buffer.alloc(4);
  recordSizeBuf.writeUInt32BE(4096, 0);

  return Buffer.concat([
    salt,
    recordSizeBuf,
    Buffer.from([asPublic.length]),
    asPublic,
    ciphertext,
    authTag,
  ]);
}

export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const count = Math.min(concurrency, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (index < items.length) {
      const currentIndex = index++;
      await worker(items[currentIndex]);
    }
  });
  await Promise.all(runners);
}

export interface PushTargetRecord {
  subscription_id?: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  recipient_role?: string;
}

export interface PushDispatchSummary {
  sent: number;
  failed: number;
  expiredRemoved: number;
}

export async function dispatchWebPushBatch<T extends PushTargetRecord>(params: {
  targets: T[];
  buildPayload: (target: T) => Record<string, unknown>;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  onPruneExpired: (target: T) => Promise<boolean>;
  startedAt: number;
  concurrency?: number;
  timeoutMs?: number;
  deadlineMs?: number;
}): Promise<PushDispatchSummary> {
  const {
    targets,
    buildPayload,
    vapidPublicKey,
    vapidPrivateKey,
    vapidSubject,
    onPruneExpired,
    startedAt,
    concurrency = 8,
    timeoutMs = 8000,
    deadlineMs = 18000,
  } = params;

  let sent = 0;
  let failed = 0;
  let expiredRemoved = 0;

  await runWithConcurrency(targets, concurrency, async (sub) => {
    if (!isValidPushEndpoint(sub.endpoint)) {
      failed += 1;
      return;
    }

    const payloadJson = JSON.stringify(buildPayload(sub));
    let delivered = false;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0 && Date.now() - startedAt > deadlineMs) {
        break;
      }

      try {
        const encryptedBody = encryptWebPushPayload(payloadJson, sub.p256dh, sub.auth);
        const vapidAuth = buildVapidAuthHeader(sub.endpoint, vapidSubject, vapidPublicKey, vapidPrivateKey);

        const pushRes = await fetch(sub.endpoint, {
          method: 'POST',
          headers: {
            Authorization: vapidAuth,
            'Content-Type': 'application/octet-stream',
            'Content-Encoding': 'aes128gcm',
            TTL: '86400',
            Urgency: 'normal',
          },
          body: new Uint8Array(encryptedBody),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (pushRes.status === 404 || pushRes.status === 410) {
          const pruned = await onPruneExpired(sub);
          if (pruned) expiredRemoved += 1;
          break;
        }

        if (pushRes.ok) {
          delivered = true;
          break;
        }

        const isTransient = pushRes.status === 429 || pushRes.status >= 500;
        if (!isTransient || attempt === 1) {
          break;
        }
        await new Promise((r) => setTimeout(r, 200 + Math.floor(Math.random() * 150)));
      } catch {
        if (attempt === 1) {
          break;
        }
        await new Promise((r) => setTimeout(r, 200 + Math.floor(Math.random() * 150)));
      }
    }

    if (delivered) {
      sent += 1;
    } else {
      failed += 1;
    }
  });

  return { sent, failed, expiredRemoved };
}

