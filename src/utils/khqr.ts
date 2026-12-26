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

export function parseSubTlv(raw: string): TlvItem[] | null {
  const cleaned = raw.trim();
  if (!cleaned) return [];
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
    items.push({ tag, value: cleaned.slice(start, end) });
    idx = end;
  }
  return items;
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
 * Dynamic KHQR string with exact transaction amount (Tag 01=12, Tag 54=amount),
 * unique Bill Number (Tag 62 sub-tag 01), Bakong timestamp (Tag 99 sub-tag 00),
 * and CRC16 (Tag 63) so every checkout order has a unique MD5 hash for Bakong Open API.
 */
export function buildDynamicKhqr(
  basePayload: string,
  amountUsd: number,
  khrRate: number,
  orderId?: string,
  targetCurrency?: 'USD' | 'KHR',
  targetAccountNumber?: string
): DynamicKhqrResult | null {
  const items = parseEmvTlv(basePayload);
  if (!items || !isValidKhqrPayload(basePayload)) return null;
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null;

  const baseCurrencyTag = items.find((i) => i.tag === '53')?.value || '840';
  const isKhr = targetCurrency ? targetCurrency === 'KHR' : baseCurrencyTag === '116';
  const currencyTag = isKhr ? '116' : '840';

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

  const existingTag62 = items.find((i) => i.tag === '62')?.value || '';
  const cleanTargetAcc = (targetAccountNumber || '').replace(/[^0-9]/g, '');

  // Strip old initiation method, amount, additional data (rebuilt below), stale timestamp (99), and CRC (63)
  const preserved = items.filter(
    (i) =>
      i.tag !== '00' &&
      i.tag !== '01' &&
      i.tag !== '54' &&
      i.tag !== '62' &&
      i.tag !== '63' &&
      i.tag !== '99'
  );

  const rebuilt: TlvItem[] = [
    { tag: '00', value: '01' },
    { tag: '01', value: '12' }, // Dynamic QR so banking apps auto-fill Tag 54 amount
  ];

  let amountInserted = false;
  for (const item of preserved) {
    if (item.tag === '29' && cleanTargetAcc) {
      const subItems = parseSubTlv(item.value);
      if (subItems && subItems.some((s) => s.tag === '01')) {
        const nextSub = subItems.map((s) =>
          s.tag === '01' ? formatTlv('01', cleanTargetAcc) : formatTlv(s.tag, s.value)
        );
        rebuilt.push({ tag: '29', value: nextSub.join('') });
        continue;
      }
    }
    if (item.tag === '53') {
      rebuilt.push({ tag: '53', value: currencyTag });
      rebuilt.push({ tag: '54', value: amountValue });
      amountInserted = true;
      continue;
    }
    rebuilt.push(item);
  }
  if (!amountInserted) {
    rebuilt.push({ tag: '53', value: currencyTag });
    rebuilt.push({ tag: '54', value: amountValue });
  }

  // Embed unique Bill Number in Tag 62 (sub-tag 01) while keeping any other existing sub-tags
  const cleanBill = (orderId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 25);
  if (cleanBill) {
    const existingSubItems = existingTag62 ? parseSubTlv(existingTag62) : [];
    const keptSubTags = (existingSubItems || []).filter((s) => s.tag !== '01');
    const tag62Value = [
      formatTlv('01', cleanBill),
      ...keptSubTags.map((s) => formatTlv(s.tag, s.value)),
    ].join('');
    rebuilt.push({ tag: '62', value: tag62Value });
  } else if (existingTag62) {
    rebuilt.push({ tag: '62', value: existingTag62 });
  }

  // Embed Bakong Tag 99 creation timestamp (sub-tag 00 = 13-digit epoch ms) so every QR MD5 is unique
  const createdMs = String(Date.now());
  rebuilt.push({ tag: '99', value: formatTlv('00', createdMs) });

  const body = rebuilt.map((i) => formatTlv(i.tag, i.value)).join('') + '6304';
  const crc = crc16CcittFalse(body);

  return {
    payload: `${body}${crc}`,
    currency: isKhr ? 'KHR' : 'USD',
    formattedAmount,
  };
}

async function tryDecodeRegion(
  jsQR: (typeof import('jsqr'))['default'],
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetSize: number,
  highContrast: boolean
): Promise<string | null> {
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
 * Lazily imports jsqr so normal checkout loads without the QR image decoder bundle.
 */
export async function decodeKhqrFromImageSrc(src: string): Promise<string | null> {
  const { default: jsQR } = await import('jsqr');
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => resolve(null);
    img.onload = async () => {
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
          const hit = await tryDecodeRegion(jsQR, img, sx, sy, sw, sh, 640, highContrast);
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

/**
 * Generates an official downloadable Paid Receipt PNG only after Bakong confirms payment.
 */
export function buildDownloadableReceiptCard(params: {
  storeName: string;
  orderId: string;
  itemTitle: string;
  accountInfo: string;
  paidAmountText: string;
  txHash: string;
  paidAtText: string;
}): string {
  const width = 600;
  const height = 740;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Dark premium card background
  ctx.fillStyle = '#0B0914';
  ctx.fillRect(0, 0, width, height);

  // Emerald verified header bar
  ctx.fillStyle = '#059669';
  ctx.fillRect(0, 0, width, 118);

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = '800 28px sans-serif';
  ctx.fillText('OFFICIAL PAID RECEIPT', width / 2, 56);
  ctx.font = '600 18px sans-serif';
  ctx.fillStyle = '#D1FAE5';
  ctx.fillText(`${params.storeName.toUpperCase()} · VERIFIED BY BAKONG`, width / 2, 90);

  // Amount highlight box
  ctx.fillStyle = '#141126';
  ctx.fillRect(36, 150, width - 72, 116);
  ctx.strokeStyle = '#10B981';
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 150, width - 72, 116);

  ctx.fillStyle = '#6EE7B7';
  ctx.font = '700 16px sans-serif';
  ctx.fillText('AMOUNT PAID', width / 2, 186);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 44px sans-serif';
  ctx.fillText(params.paidAmountText, width / 2, 240);

  // Detail rows
  const rows: [string, string][] = [
    ['STATUS', 'PAID · VERIFIED'],
    ['ORDER ID', params.orderId],
    ['ITEM', params.itemTitle.slice(0, 32)],
    ['ACCOUNT', params.accountInfo.slice(0, 32)],
    ['BAKONG REF', params.txHash ? `${params.txHash.slice(0, 22)}...` : 'BAKONG-OK'],
    ['PAID TIME', params.paidAtText],
  ];

  let y = 320;
  for (const [label, value] of rows) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94A3B8';
    ctx.font = '600 16px sans-serif';
    ctx.fillText(label, 42, y);

    ctx.textAlign = 'right';
    ctx.fillStyle = label === 'STATUS' ? '#34D399' : '#F8FAFC';
    ctx.font = '700 17px sans-serif';
    ctx.fillText(value, width - 42, y);

    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(42, y + 18);
    ctx.lineTo(width - 42, y + 18);
    ctx.stroke();

    y += 56;
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 15px sans-serif';
  ctx.fillText('Thank you for shopping at salech.store', width / 2, 696);

  return canvas.toDataURL('image/png');
}

