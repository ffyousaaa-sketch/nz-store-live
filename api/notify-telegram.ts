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

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_IP = 6;
const ipHits = new Map<string, { count: number; resetAt: number }>();
const recentOrders = new Set<string>();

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

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed' });
    return;
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!botToken || !chatId) {
    res.status(200).json({ ok: false, configured: false });
    return;
  }

  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({ ok: false, error: 'Too many requests' });
    return;
  }

  let parsedBody: Record<string, unknown>;
  try {
    if (typeof req.body === 'string') {
      parsedBody = JSON.parse(req.body) as Record<string, unknown>;
    } else if (req.body && typeof req.body === 'object') {
      parsedBody = req.body as Record<string, unknown>;
    } else {
      res.status(400).json({ ok: false, error: 'Invalid request body' });
      return;
    }
  } catch {
    res.status(400).json({ ok: false, error: 'Malformed JSON body' });
    return;
  }

  const orderCode = sanitizeString(parsedBody.orderCode, 32);
  const orderType = sanitizeString(parsedBody.orderType, 16);
  const title = sanitizeString(parsedBody.title, 120);
  const subtitle = sanitizeString(parsedBody.subtitle, 120);
  const accountInfo = sanitizeString(parsedBody.accountInfo, 160);
  const paymentMethod = sanitizeString(parsedBody.paymentMethod, 16);
  const totalUsd = Number(parsedBody.totalUsd);
  const khrRate = Number(parsedBody.khrRate) || 4100;
  const isTest = parsedBody.isTest === true;
  const rawStage = sanitizeString(parsedBody.stage, 16);
  const stage: 'created' | 'confirmed' = rawStage === 'created' ? 'created' : 'confirmed';

  if (!/^NZ-[a-zA-Z0-9_-]{3,28}$/.test(orderCode)) {
    res.status(400).json({ ok: false, error: 'Invalid order code' });
    return;
  }
  if (orderType !== 'topup' && orderType !== 'shop') {
    res.status(400).json({ ok: false, error: 'Invalid order type' });
    return;
  }
  if (!title || !accountInfo) {
    res.status(400).json({ ok: false, error: 'Missing required order fields' });
    return;
  }
  if (!['khqr', 'aba', 'acleda', 'wing'].includes(paymentMethod)) {
    res.status(400).json({ ok: false, error: 'Invalid payment method' });
    return;
  }
  if (!Number.isFinite(totalUsd) || totalUsd <= 0 || totalUsd > 10000) {
    res.status(400).json({ ok: false, error: 'Invalid total amount' });
    return;
  }

  if (!isTest) {
    const dedupKey = `${orderCode}:${stage}`;
    if (recentOrders.has(dedupKey)) {
      res.status(200).json({ ok: true, duplicate: true });
      return;
    }
    recentOrders.add(dedupKey);
    if (recentOrders.size > 500) {
      const oldest = recentOrders.values().next().value;
      if (oldest) recentOrders.delete(oldest);
    }
  }

  const safeRate = Math.min(10000, Math.max(1000, khrRate));
  const khrAmount = Math.round((totalUsd * safeRate) / 100) * 100;
  const headerLine = isTest
    ? '🧪 <b>សាកល្បងការជូនដំណឹង NZ STORE</b>'
    : stage === 'created'
      ? '🛒 <b>មានភ្ញៀវបើក QR ទូទាត់ថ្មី NZ STORE!</b>'
      : '✅ <b>ភ្ញៀវចុចបញ្ជាក់ថាបានបង់ប្រាក់ហើយ! NZ STORE</b>';

  const footerNote = isTest
    ? ''
    : stage === 'created'
      ? '⏳ <i>សូមពិនិត្យលុយចូល ABA — បើលុយចូលត្រឹមត្រូវ អាចបញ្ចូលពេជ្រជូនភ្ញៀវភ្លាម!</i>'
      : '💎 <i>ភ្ញៀវបានចុចបញ្ជាក់លើវេបសាយរួចរាល់!</i>';

  const lines = [
    headerLine,
    '',
    `🧾 <b>លេខកូដ៖</b> <code>${escapeHtml(orderCode)}</code>`,
    `🎮 <b>ផលិតផល៖</b> ${escapeHtml(title)}`,
    subtitle ? `📦 <b>ប្រភេទ៖</b> ${escapeHtml(subtitle)}` : '',
    `👤 <b>គណនី៖</b> <code>${escapeHtml(accountInfo)}</code>`,
    `💵 <b>ទឹកប្រាក់៖</b> <b>$${totalUsd.toFixed(2)}</b> (${khrAmount.toLocaleString('en-US')} ៛)`,
    `🏦 <b>ធនាគារ៖</b> ${escapeHtml(paymentMethod.toUpperCase())}`,
    footerNote ? '' : '',
    footerNote,
  ].filter(Boolean);

  try {
    const telegramUrl = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
    const tgRes = await fetch(telegramUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join('\n'),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });

    if (!tgRes.ok) {
      res.status(502).json({ ok: false, error: 'Telegram API rejected message' });
      return;
    }

    res.status(200).json({ ok: true, configured: true });
  } catch {
    res.status(502).json({ ok: false, error: 'Failed to reach Telegram API' });
  }
}
