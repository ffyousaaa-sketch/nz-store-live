import crypto from 'node:crypto';

interface ApiRequest {
  method?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

interface ApiResponse {
  status: (code: number) => ApiResponse;
  setHeader: (name: string, value: string) => void;
  json: (payload: Record<string, unknown>) => void;
}

interface BakongDeepLinkResponse {
  responseCode?: number;
  errorCode?: number | null;
  responseMessage?: string;
  data?: {
    shortLink?: string;
  } | null;
}

interface CachedDeepLink {
  shortLink: string;
  createdAt: number;
}

const BAKONG_DEEPLINK_URL = 'https://api-bakong.nbc.gov.kh/v1/generate_deeplink_by_qr';
const CANONICAL_APP_NAME = 'SALECH STORE';
const CANONICAL_APP_ICON_URL =
  'https://salech.store/assets/aistudio/IMG_20261214_194313_751_207c0e3d.jpg';
const CANONICAL_CALLBACK_URL = 'https://salech.store';

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_IP = 10;
const CACHE_TTL_MS = 15 * 60_000;

const ipHits = new Map<string, { count: number; resetAt: number }>();
const deepLinkCache = new Map<string, CachedDeepLink>();

function getClientIp(req: ApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  if (Array.isArray(fwd) && fwd[0]) {
    return fwd[0].split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || now > entry.resetAt) {
    ipHits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    if (ipHits.size > 500) {
      for (const [key, val] of ipHits.entries()) {
        if (now > val.resetAt) ipHits.delete(key);
      }
    }
    return false;
  }
  if (entry.count >= RATE_MAX_PER_IP) {
    return true;
  }
  entry.count += 1;
  return false;
}

function sanitizeString(input: unknown, maxLen: number): string {
  if (typeof input !== 'string') return '';
  return input.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function crc16CcittFalse(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function isValidDynamicKhqr(raw: string): boolean {
  if (!raw.startsWith('000201') || raw.length < 30 || raw.length > 512) return false;

  let idx = 0;
  let hasMerchantAccount = false;
  let hasCurrency = false;
  let hasCountry = false;
  let amountVal = 0;
  let crcValue = '';
  let crcTagStart = -1;

  while (idx < raw.length) {
    if (idx + 4 > raw.length) return false;
    const tag = raw.slice(idx, idx + 2);
    const lenStr = raw.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) return false;
    const len = parseInt(lenStr, 10);
    const start = idx + 4;
    const end = start + len;
    if (end > raw.length) return false;
    const value = raw.slice(start, end);

    if (tag === '29' || tag === '30') hasMerchantAccount = true;
    if (tag === '53' && (value === '840' || value === '116')) hasCurrency = true;
    if (tag === '54') amountVal = Number(value);
    if (tag === '58' && value === 'KH') hasCountry = true;
    if (tag === '63' && len === 4) {
      crcTagStart = idx;
      crcValue = value.toUpperCase();
    }

    idx = end;
  }

  if (
    !hasMerchantAccount ||
    !hasCurrency ||
    !hasCountry ||
    !Number.isFinite(amountVal) ||
    amountVal <= 0 ||
    crcTagStart < 0
  ) {
    return false;
  }

  const expectedCrc = crc16CcittFalse(raw.slice(0, crcTagStart + 4));
  return crcValue === expectedCrc;
}

function isAllowedBakongShortLink(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'bakong.nbc.gov.kh' ||
      host.endsWith('.nbc.gov.kh') ||
      host === 'bakong.onelink.me' ||
      host.endsWith('.onelink.me')
    );
  } catch {
    return false;
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const bakongToken = (process.env.BAKONG_API_TOKEN || '').trim();
  if (!bakongToken) {
    res.status(200).json({ ok: false, configured: false });
    return;
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({
      ok: false,
      configured: true,
      error: 'Too many requests. Please wait a moment.',
    });
    return;
  }

  let parsedBody: Record<string, unknown>;
  try {
    if (typeof req.body === 'string') {
      parsedBody = JSON.parse(req.body) as Record<string, unknown>;
    } else if (req.body && typeof req.body === 'object') {
      parsedBody = req.body as Record<string, unknown>;
    } else {
      res.status(400).json({ ok: false, configured: true, error: 'Invalid request body' });
      return;
    }
  } catch {
    res.status(400).json({ ok: false, configured: true, error: 'Malformed JSON body' });
    return;
  }

  const khqrPayload = sanitizeString(parsedBody.khqrPayload, 512);
  if (!isValidDynamicKhqr(khqrPayload)) {
    res.status(400).json({
      ok: false,
      configured: true,
      error: 'Valid dynamic KHQR payload is required',
    });
    return;
  }

  const md5 = crypto.createHash('md5').update(khqrPayload, 'utf8').digest('hex');
  const now = Date.now();
  const cached = deepLinkCache.get(md5);
  if (cached && now - cached.createdAt < CACHE_TTL_MS) {
    res.status(200).json({
      ok: true,
      configured: true,
      shortLink: cached.shortLink,
    });
    return;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    const bakongRes = await fetch(BAKONG_DEEPLINK_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bakongToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        qr: khqrPayload,
        sourceInfo: {
          appName: CANONICAL_APP_NAME,
          appIconUrl: CANONICAL_APP_ICON_URL,
          appDeepLinkCallback: CANONICAL_CALLBACK_URL,
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (bakongRes.status === 401 || bakongRes.status === 403) {
      res.status(200).json({
        ok: false,
        configured: true,
        tokenInvalid: true,
        error: 'Bakong API token expired or unauthorized',
      });
      return;
    }

    if (!bakongRes.ok) {
      res.status(200).json({
        ok: false,
        configured: true,
        error: 'Bakong deep link service temporarily unavailable',
      });
      return;
    }

    const payload = (await bakongRes.json()) as BakongDeepLinkResponse;
    const shortLink = sanitizeString(payload.data?.shortLink, 512);

    if (payload.responseCode !== 0 || !shortLink || !isAllowedBakongShortLink(shortLink)) {
      res.status(200).json({
        ok: false,
        configured: true,
        error: 'Could not generate Bakong payment link',
      });
      return;
    }

    deepLinkCache.set(md5, { shortLink, createdAt: now });
    if (deepLinkCache.size > 500) {
      for (const [key, val] of deepLinkCache.entries()) {
        if (now - val.createdAt >= CACHE_TTL_MS) deepLinkCache.delete(key);
      }
      if (deepLinkCache.size > 500) {
        const oldest = deepLinkCache.keys().next().value;
        if (oldest) deepLinkCache.delete(oldest);
      }
    }

    res.status(200).json({
      ok: true,
      configured: true,
      shortLink,
    });
  } catch {
    res.status(200).json({
      ok: false,
      configured: true,
      error: 'Could not reach Bakong server',
    });
  }
}
