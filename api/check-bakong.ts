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

interface BakongTxData {
  hash?: string;
  fromAccountId?: string;
  toAccountId?: string;
  currency?: string;
  amount?: number | string;
  description?: string;
  createdDateMs?: number;
  acknowledgedDateMs?: number;
}

interface BakongApiResponse {
  responseCode?: number;
  errorCode?: number | null;
  responseMessage?: string;
  data?: BakongTxData | null;
}

interface VerifiedPaymentCache {
  orderCode: string;
  txHash: string;
  amount: number;
  currency: string;
  fromAccountId: string;
  verifiedAtIso: string;
}

const BAKONG_CHECK_MD5_URL = 'https://api-bakong.nbc.gov.kh/v1/check_transaction_by_md5';
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_IP = 45;
const MIN_MD5_CHECK_INTERVAL_MS = 3_500;

const ipHits = new Map<string, { count: number; resetAt: number }>();
const md5LastCheckedAt = new Map<string, number>();
const verifiedPayments = new Map<string, VerifiedPaymentCache>();
const telegramPaidAlerted = new Set<string>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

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

/**
 * Parses Tag 53 (currency) and Tag 54 (amount) directly from a validated KHQR payload
 * so server verification matches what the QR itself actually encoded.
 */
function parseKhqrCurrencyAndAmount(raw: string): { currency: 'USD' | 'KHR'; amount: number } | null {
  if (!raw.startsWith('000201') || raw.length < 30 || raw.length > 512) return null;
  let idx = 0;
  let currencyCode = '';
  let amountStr = '';
  while (idx < raw.length) {
    if (idx + 4 > raw.length) return null;
    const tag = raw.slice(idx, idx + 2);
    const lenStr = raw.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) return null;
    const len = parseInt(lenStr, 10);
    const start = idx + 4;
    const end = start + len;
    if (end > raw.length) return null;
    const value = raw.slice(start, end);
    if (tag === '53') currencyCode = value;
    if (tag === '54') amountStr = value;
    idx = end;
  }
  const amount = Number(amountStr);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (currencyCode === '116') return { currency: 'KHR', amount };
  if (currencyCode === '840') return { currency: 'USD', amount };
  return null;
}

async function sendVerifiedPaidTelegramAlert(params: {
  orderCode: string;
  title: string;
  subtitle: string;
  accountInfo: string;
  paymentMethod: string;
  paidAmount: number;
  paidCurrency: string;
  txHash: string;
  fromAccountId: string;
}): Promise<void> {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!botToken || !chatId) return;
  if (telegramPaidAlerted.has(params.orderCode)) return;

  telegramPaidAlerted.add(params.orderCode);
  if (telegramPaidAlerted.size > 500) {
    const oldest = telegramPaidAlerted.values().next().value;
    if (oldest) telegramPaidAlerted.delete(oldest);
  }

  const amountDisplay =
    params.paidCurrency === 'KHR'
      ? `${Math.round(params.paidAmount).toLocaleString('en-US')} ៛`
      : `$${params.paidAmount.toFixed(2)}`;

  const lines = [
    '✅💰 <b>លុយចូល ABA/Bakong ពិតប្រាកដហើយ! (Auto Verified)</b>',
    '',
    `🧾 <b>លេខកូដ៖</b> <code>${escapeHtml(params.orderCode)}</code>`,
    `🎮 <b>ផលិតផល៖</b> ${escapeHtml(params.title)}`,
    params.subtitle ? `📦 <b>ប្រភេទ៖</b> ${escapeHtml(params.subtitle)}` : '',
    `👤 <b>គណនី៖</b> <code>${escapeHtml(params.accountInfo)}</code>`,
    `💵 <b>ទឹកប្រាក់ចូលពិត៖</b> <b>${escapeHtml(amountDisplay)}</b> (${escapeHtml(params.paidCurrency)})`,
    `🏦 <b>ធនាគារ៖</b> ${escapeHtml(params.paymentMethod.toUpperCase())}`,
    params.fromAccountId
      ? `📲 <b>អ្នកផ្ទេរ៖</b> <code>${escapeHtml(params.fromAccountId)}</code>`
      : '',
    params.txHash
      ? `🔐 <b>Bakong Hash៖</b> <code>${escapeHtml(params.txHash.slice(0, 20))}...</code>`
      : '',
    '',
    '💎 <i>ធនាគារជាតិបញ្ជាក់លុយចូល 100% ហើយ — អាចបញ្ចូលពេជ្រជូនភ្ញៀវភ្លាម!</i>',
  ].filter(Boolean);

  try {
    const telegramUrl = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
    await fetch(telegramUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join('\n'),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
  } catch {
    // Do not block customer receipt if Telegram alert fails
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
    res.status(200).json({ ok: false, configured: false, paid: false });
    return;
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({
      ok: false,
      configured: true,
      paid: false,
      error: 'Too many verification attempts. Please wait a moment.',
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
      res.status(400).json({ ok: false, configured: true, paid: false, error: 'Invalid request body' });
      return;
    }
  } catch {
    res.status(400).json({ ok: false, configured: true, paid: false, error: 'Malformed JSON body' });
    return;
  }

  const khqrPayload = sanitizeString(parsedBody.khqrPayload, 512);
  const orderCode = sanitizeString(parsedBody.orderCode, 32);
  const title = sanitizeString(parsedBody.title, 120);
  const subtitle = sanitizeString(parsedBody.subtitle, 120);
  const accountInfo = sanitizeString(parsedBody.accountInfo, 160);
  const paymentMethod = sanitizeString(parsedBody.paymentMethod, 16) || 'khqr';
  const totalUsd = Number(parsedBody.totalUsd);
  const khrRate = Number(parsedBody.khrRate) || 4100;

  if (!/^NZ-[a-zA-Z0-9_-]{3,28}$/.test(orderCode)) {
    res.status(400).json({ ok: false, configured: true, paid: false, error: 'Invalid order code' });
    return;
  }

  if (!Number.isFinite(totalUsd) || totalUsd <= 0 || totalUsd > 10000) {
    res.status(400).json({ ok: false, configured: true, paid: false, error: 'Invalid order amount' });
    return;
  }

  const qrMeta = parseKhqrCurrencyAndAmount(khqrPayload);
  if (!qrMeta) {
    res.status(400).json({
      ok: false,
      configured: true,
      paid: false,
      error: 'Dynamic KHQR payload is required for automatic Bakong verification',
    });
    return;
  }

  // Ensure the QR payload itself encodes at least the expected order amount (prevents $0.01 QR tampering)
  const safeRate = Math.min(10000, Math.max(1000, khrRate));
  const minExpectedUsd = Math.max(0.01, Math.round(totalUsd * 100) / 100 - 0.01);
  const minExpectedKhr = Math.max(100, Math.round((totalUsd * safeRate) / 100) * 100 - 100);
  if (
    (qrMeta.currency === 'USD' && qrMeta.amount < minExpectedUsd) ||
    (qrMeta.currency === 'KHR' && qrMeta.amount < minExpectedKhr)
  ) {
    res.status(400).json({
      ok: false,
      configured: true,
      paid: false,
      error: 'KHQR amount does not match order total',
    });
    return;
  }

  const md5 = crypto.createHash('md5').update(khqrPayload, 'utf8').digest('hex');

  // Replay guard & quota saver: return cached verified payment if already confirmed for this order
  const cached = verifiedPayments.get(md5);
  if (cached) {
    if (cached.orderCode !== orderCode) {
      res.status(409).json({
        ok: false,
        configured: true,
        paid: false,
        error: 'This QR payment was already used for another order',
      });
      return;
    }
    res.status(200).json({
      ok: true,
      configured: true,
      paid: true,
      txHash: cached.txHash,
      amount: cached.amount,
      currency: cached.currency,
      fromAccountId: cached.fromAccountId,
      verifiedAtIso: cached.verifiedAtIso,
    });
    return;
  }

  // Per-MD5 cooldown protects NBC's 100 requests/day quota from rapid double-clicks
  const now = Date.now();
  const lastCheck = md5LastCheckedAt.get(md5) || 0;
  if (now - lastCheck < MIN_MD5_CHECK_INTERVAL_MS) {
    res.status(200).json({
      ok: true,
      configured: true,
      paid: false,
      cooldown: true,
      message: 'Please wait a few seconds before checking again.',
    });
    return;
  }
  md5LastCheckedAt.set(md5, now);
  if (md5LastCheckedAt.size > 500) {
    for (const [key, ts] of md5LastCheckedAt.entries()) {
      if (now - ts > 15 * 60_000) md5LastCheckedAt.delete(key);
    }
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    const bakongRes = await fetch(BAKONG_CHECK_MD5_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bakongToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'SALECH-STORE-Verifier/1.0',
      },
      body: JSON.stringify({ md5 }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (bakongRes.status === 401 || bakongRes.status === 403) {
      res.status(200).json({
        ok: false,
        configured: true,
        paid: false,
        tokenInvalid: true,
        error: 'Bakong API token expired or unauthorized',
      });
      return;
    }

    if (!bakongRes.ok) {
      res.status(200).json({
        ok: false,
        configured: true,
        paid: false,
        temporaryError: true,
        bakongStatus: bakongRes.status,
        error: 'Bakong verification service temporarily unavailable',
      });
      return;
    }

    const payload = (await bakongRes.json()) as BakongApiResponse;

    if (payload.responseCode !== 0 || !payload.data) {
      res.status(200).json({
        ok: true,
        configured: true,
        paid: false,
        notFound: true,
        message: 'Payment not received yet',
      });
      return;
    }

    const paidAmount = Number(payload.data.amount);
    const paidCurrency = sanitizeString(payload.data.currency, 8).toUpperCase() || qrMeta.currency;
    const txHash = sanitizeString(payload.data.hash, 128);
    const fromAccountId = sanitizeString(payload.data.fromAccountId, 120);

    // Strictly verify settled currency and amount match expected order value
    // (Supports valid cross-currency ABA payments, e.g. paying a USD KHQR from a KHR account)
    const minCrossKhrFromUsd = Math.max(100, Math.floor((totalUsd * 3950) / 100) * 100);
    const minCrossUsdFromKhr = Math.max(0.01, Math.round((totalUsd - 0.02) * 100) / 100);
    let amountMatches = false;
    if (Number.isFinite(paidAmount) && paidAmount > 0) {
      if (paidCurrency === qrMeta.currency) {
        amountMatches =
          paidCurrency === 'KHR'
            ? paidAmount >= minExpectedKhr
            : paidAmount >= minExpectedUsd;
      } else if (qrMeta.currency === 'USD' && paidCurrency === 'KHR') {
        amountMatches = paidAmount >= minCrossKhrFromUsd;
      } else if (qrMeta.currency === 'KHR' && paidCurrency === 'USD') {
        amountMatches = paidAmount >= minCrossUsdFromKhr;
      }
    }

    if (!amountMatches) {
      res.status(200).json({
        ok: true,
        configured: true,
        paid: false,
        error: 'Settled amount does not match order total',
      });
      return;
    }

    const verifiedRecord: VerifiedPaymentCache = {
      orderCode,
      txHash,
      amount: paidAmount,
      currency: paidCurrency,
      fromAccountId,
      verifiedAtIso: new Date().toISOString(),
    };
    verifiedPayments.set(md5, verifiedRecord);
    if (verifiedPayments.size > 500) {
      const oldest = verifiedPayments.keys().next().value;
      if (oldest) verifiedPayments.delete(oldest);
    }

    if (title && accountInfo) {
      await sendVerifiedPaidTelegramAlert({
        orderCode,
        title,
        subtitle,
        accountInfo,
        paymentMethod,
        paidAmount,
        paidCurrency,
        txHash,
        fromAccountId,
      });
    }

    res.status(200).json({
      ok: true,
      configured: true,
      paid: true,
      txHash: verifiedRecord.txHash,
      amount: verifiedRecord.amount,
      currency: verifiedRecord.currency,
      fromAccountId: verifiedRecord.fromAccountId,
      verifiedAtIso: verifiedRecord.verifiedAtIso,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    res.status(200).json({
      ok: false,
      configured: true,
      paid: false,
      temporaryError: true,
      bakongStatus: isAbort ? 408 : 0,
      error: isAbort
        ? 'Bakong verification request timed out'
        : 'Could not reach Bakong verification server',
    });
  }
}
