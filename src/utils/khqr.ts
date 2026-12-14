import jsQR from 'jsqr';
import QRCode from 'qrcode';

interface TlvItem {
  tag: string;
  value: string;
}

/**
 * Computes EMVCo / Bakong KHQR CRC-16/CCITT-FALSE checksum (poly 0x1021, init 0xFFFF).
 */
export function crc16CcittFalse(input: string): string {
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

function formatTlv(tag: string, value: string): string {
  const byteLen = new TextEncoder().encode(value).length;
  const lenStr = String(byteLen).padStart(2, '0');
  return `${tag}${lenStr}${value}`;
}

export function parseEmvTlv(raw: string): TlvItem[] | null {
  const cleaned = raw.trim();
  if (cleaned.length < 24 || !cleaned.startsWith('000201')) return null;

  const items: TlvItem[] = [];
  let idx = 0;
  while (idx < cleaned.length) {
    if (idx + 4 > cleaned.length) return null;
    const tag = cleaned.slice(idx, idx + 2);
    const lenStr = cleaned.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) return null;
    const len = parseInt(lenStr, 10);
    const start = idx + 4;
    const end = start + len;
    if (end > cleaned.length) return null;
    const value = cleaned.slice(start, end);
    items.push({ tag, value });
    idx = end;
  }

  return items.length >= 4 ? items : null;
}

export function isValidKhqrPayload(raw: string): boolean {
  const trimmed = raw.trim();
  const items = parseEmvTlv(trimmed);
  if (!items) return false;

  const hasFormat = items.some((i) => i.tag === '00' && i.value === '01');
  const hasMerchantAccount = items.some(
    (i) => i.tag === '29' || i.tag === '30' || (Number(i.tag) >= 26 && Number(i.tag) <= 51)
  );
  const hasCurrency = items.some((i) => i.tag === '53');
  const hasCountry = items.some((i) => i.tag === '58');
  return hasFormat && hasMerchantAccount && hasCurrency && hasCountry;
}

export interface DynamicKhqrResult {
  payload: string;
  currency: 'USD' | 'KHR';
  formattedAmount: string;
}

/**
 * Converts a merchant's static or dynamic Bakong/ABA KHQR string into a valid
 * Dynamic KHQR string with the exact transaction amount pre-filled (Tag 01=12, Tag 54=amount, Tag 63=CRC16).
 */
export function buildDynamicKhqr(
  basePayload: string,
  amountUsd: number,
  khrRate: number
): DynamicKhqrResult | null {
  const items = parseEmvTlv(basePayload);
  if (!items || !isValidKhqrPayload(basePayload)) return null;
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null;

  const currencyTag = items.find((i) => i.tag === '53')?.value || '840';
  const isKhr = currencyTag === '116';

  let amountValue: string;
  let formattedAmount: string;
  if (isKhr) {
    const khr = Math.max(100, Math.round((amountUsd * khrRate) / 100) * 100);
    amountValue = String(khr);
    formattedAmount = `${khr.toLocaleString('en-US')} ៛`;
  } else {
    const usd = Math.max(0.01, Math.round(amountUsd * 100) / 100);
    amountValue = usd.toFixed(2);
    formattedAmount = `$${usd.toFixed(2)}`;
  }

  // Strip old initiation method, amount, stale timestamp (99), and CRC (63)
  const preserved = items.filter(
    (i) => i.tag !== '00' && i.tag !== '01' && i.tag !== '54' && i.tag !== '63' && i.tag !== '99'
  );

  const rebuilt: TlvItem[] = [
    { tag: '00', value: '01' },
    { tag: '01', value: '12' }, // Dynamic QR so banking apps auto-fill Tag 54 amount
  ];

  let amountInserted = false;
  for (const item of preserved) {
    rebuilt.push(item);
    if (item.tag === '53') {
      rebuilt.push({ tag: '54', value: amountValue });
      amountInserted = true;
    }
  }
  if (!amountInserted) {
    rebuilt.push({ tag: '53', value: '840' });
    rebuilt.push({ tag: '54', value: amountValue });
  }

  const body = rebuilt.map((i) => formatTlv(i.tag, i.value)).join('') + '6304';
  const crc = crc16CcittFalse(body);

  return {
    payload: `${body}${crc}`,
    currency: isKhr ? 'KHR' : 'USD',
    formattedAmount,
  };
}

function tryDecodeRegion(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetSize: number,
  highContrast: boolean
): string | null {
  const scale = Math.min(2, targetSize / Math.max(sw, sh));
  const w = Math.max(64, Math.round(sw * scale));
  const h = Math.max(64, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  if (highContrast) {
    const d = imageData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const v = lum > 135 ? 255 : 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
    }
  }

  const decoded = jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
  if (decoded?.data && isValidKhqrPayload(decoded.data)) {
    return decoded.data.trim();
  }
  return null;
}

/**
 * Attempts to decode an EMVCo / Bakong KHQR string from an uploaded QR image or data URL.
 * Tests full image, center crops (for decorated/framed ABA QR screenshots), and high-contrast pass.
 */
export function decodeKhqrFromImageSrc(src: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => resolve(null);
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) {
        resolve(null);
        return;
      }

      const regions: [number, number, number, number][] = [
        [0, 0, w, h],
        [w * 0.1, h * 0.1, w * 0.8, h * 0.8],
        [w * 0.18, h * 0.18, w * 0.64, h * 0.64],
        [w * 0.15, h * 0.25, w * 0.7, h * 0.65],
      ];

      for (const highContrast of [false, true]) {
        for (const [sx, sy, sw, sh] of regions) {
          const hit = tryDecodeRegion(img, sx, sy, sw, sh, 640, highContrast);
          if (hit) {
            resolve(hit);
            return;
          }
        }
      }
      resolve(null);
    };
    img.src = src;
  });
}

export async function generateKhqrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 320,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

/**
 * Generates a clean downloadable KHQR payment card PNG so mobile shoppers can save it
 * to their gallery and import it directly inside ABA / ACLEDA / Wing / Bakong apps.
 */
export async function buildDownloadableKhqrCard(params: {
  qrImageSrc: string;
  accountName: string;
  bankName: string;
  accountNumber: string;
  amountText: string;
  orderId: string;
}): Promise<string> {
  const width = 540;
  const height = 700;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return params.qrImageSrc;

  // White rounded card background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // Classic KHQR crimson header bar
  ctx.fillStyle = '#E11D48';
  ctx.fillRect(0, 0, width, 86);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 30px sans-serif';
  ctx.fillText('KHQR', 36, 54);

  ctx.font = '600 20px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(params.bankName.slice(0, 26), width - 36, 52);

  // Merchant name & amount
  ctx.textAlign = 'left';
  ctx.fillStyle = '#475569';
  ctx.font = '700 20px sans-serif';
  ctx.fillText(params.accountName.toUpperCase().slice(0, 32), 36, 134);

  ctx.fillStyle = '#0F172A';
  ctx.font = '800 44px sans-serif';
  ctx.fillText(params.amountText, 36, 188);

  // Dashed divider
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(36, 214);
  ctx.lineTo(width - 36, 214);
  ctx.stroke();
  ctx.setLineDash([]);

  // Draw QR image centered
  await new Promise<void>((resolve) => {
    const qrImg = new Image();
    qrImg.crossOrigin = 'anonymous';
    qrImg.onload = () => {
      const qrSize = 360;
      const x = Math.round((width - qrSize) / 2);
      const y = 242;
      ctx.drawImage(qrImg, x, y, qrSize, qrSize);
      resolve();
    };
    qrImg.onerror = () => resolve();
    qrImg.src = params.qrImageSrc;
  });

  // Footer info
  ctx.textAlign = 'center';
  ctx.fillStyle = '#334155';
  ctx.font = '600 18px sans-serif';
  ctx.fillText(`${params.bankName} · ${params.accountNumber}`, width / 2, 640);
  ctx.fillStyle = '#64748B';
  ctx.font = '500 16px sans-serif';
  ctx.fillText(`Order: ${params.orderId}`, width / 2, 672);

  return canvas.toDataURL('image/png');
}
