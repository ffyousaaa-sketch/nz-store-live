import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, Download, Send, Sparkles, X } from 'lucide-react';
import { User } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import {
  formatKhr,
  formatUsd,
  Lang,
  OrderRecord,
  OwnerQrConfig,
  PAYMENT_METHODS,
  PaymentMethodId,
} from '../data/storeData';
import {
  buildDownloadableKhqrCard,
  buildDynamicKhqr,
  decodeKhqrFromImageSrc,
  generateKhqrDataUrl,
  isValidKhqrPayload,
} from '../utils/khqr';

export interface PendingCheckout {
  orderId: string;
  type: 'topup' | 'shop';
  title: string;
  subtitle: string;
  accountInfo: string;
  customerContact: string;
  paymentMethod: PaymentMethodId;
  totalUsd: number;
}

interface CheckoutModalProps {
  checkout: PendingCheckout | null;
  lang: Lang;
  ownerQr: OwnerQrConfig;
  user: User | null;
  onSignIn: () => Promise<void>;
  onClose: () => void;
  onOrderCreated: (order: OrderRecord, silent?: boolean) => void;
  onToast: (message: string) => void;
}

function DefaultKhqrSvg({ seed }: { seed: string }) {
  const size = 15;
  const cells: { x: number; y: number }[] = [];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 999983;
  }

  const isFinder = (x: number, y: number) =>
    (x < 4 && y < 4) || (x >= size - 4 && y < 4) || (x < 4 && y >= size - 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isFinder(x, y)) continue;
      if (x >= 6 && x <= 8 && y >= 6 && y <= 8) continue;
      const val = (hash + x * 17 + y * 37 + x * y * 7) % 11;
      if (val % 2 === 0 || val === 3) {
        cells.push({ x, y });
      }
    }
  }

  return (
    <svg viewBox="0 0 170 170" className="w-44 h-44" role="img" aria-label="KHQR Payment Code">
      <rect width="170" height="170" rx="10" fill="#FFFFFF" />
      <g transform="translate(10,10)">
        {[
          [0, 0],
          [110, 0],
          [0, 110],
        ].map(([fx, fy], idx) => (
          <g key={idx} transform={`translate(${fx},${fy})`}>
            <rect width="40" height="40" rx="6" fill="#0F172A" />
            <rect x="6" y="6" width="28" height="28" rx="3" fill="#FFFFFF" />
            <rect x="12" y="12" width="16" height="16" rx="2" fill="#0F172A" />
          </g>
        ))}

        {cells.map((c, idx) => (
          <rect
            key={idx}
            x={c.x * 10}
            y={c.y * 10}
            width="8.5"
            height="8.5"
            rx="1.5"
            fill="#0F172A"
          />
        ))}

        <rect x="57" y="57" width="36" height="36" rx="8" fill="#E11D48" />
        <text
          x="75"
          y="79"
          textAnchor="middle"
          fill="#FFFFFF"
          fontSize="12"
          fontWeight="800"
          fontFamily="Plus Jakarta Sans, sans-serif"
        >
          NZ
        </text>
      </g>
    </svg>
  );
}

export function CheckoutModal({
  checkout,
  lang,
  ownerQr,
  user,
  onClose,
  onOrderCreated,
  onToast,
}: CheckoutModalProps) {
  const [confirmedOrder, setConfirmedOrder] = useState<OrderRecord | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [savingQrCard, setSavingQrCard] = useState(false);

  // Track which checkout orderId has already been auto-saved to Firestore / alerted to Telegram
  const savedOrderRef = useRef<string | null>(null);
  const alertedCreatedRef = useRef<string | null>(null);
  const savePromiseRef = useRef<Promise<OrderRecord | null> | null>(null);

  // Dynamic auto-amount KHQR state
  const [dynamicQrDataUrl, setDynamicQrDataUrl] = useState<string | null>(null);
  const [dynamicAmountText, setDynamicAmountText] = useState<string | null>(null);

  const buildOrderRecord = useCallback(
    (item: PendingCheckout): OrderRecord => {
      const docId = item.orderId.replace(/[^a-zA-Z0-9_-]/g, '');
      const isSignedInVerified = Boolean(user && user.emailVerified);
      const customerUid = isSignedInVerified && user ? user.uid : 'guest';
      const customerEmail = isSignedInVerified && user ? (user.email || '').slice(0, 160) : '';
      return {
        id: docId,
        orderCode: docId,
        customerUid,
        customerEmail,
        customerContact: item.customerContact,
        createdAt: new Date().toLocaleString(lang === 'km' ? 'km-KH' : 'en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
        type: item.type,
        title: item.title,
        subtitle: item.subtitle,
        accountInfo: item.accountInfo,
        paymentMethod: item.paymentMethod,
        totalUsd: item.totalUsd,
        status: 'pending',
        hasSlip: false,
        adminNote: '',
      };
    },
    [lang, user]
  );

  const sendTelegramAlert = useCallback(
    (order: OrderRecord, stage: 'created' | 'confirmed') => {
      void fetch('/api/notify-telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderCode: order.id,
          orderType: order.type,
          title: order.title,
          subtitle: order.subtitle,
          accountInfo: order.accountInfo,
          paymentMethod: order.paymentMethod,
          totalUsd: order.totalUsd,
          khrRate: ownerQr.khrRate,
          stage,
        }),
      }).catch(() => {
        // Never disrupt customer checkout if Telegram alert is offline
      });
    },
    [ownerQr.khrRate]
  );

  const persistOrderOnce = useCallback(
    async (item: PendingCheckout, silent: boolean): Promise<OrderRecord | null> => {
      const order = buildOrderRecord(item);
      if (savedOrderRef.current === order.id) {
        return order;
      }
      if (savePromiseRef.current) {
        return savePromiseRef.current;
      }

      const task = (async () => {
        try {
          await setDoc(doc(db, 'orders', order.id), {
            orderCode: order.id.slice(0, 32),
            customerUid: order.customerUid || 'guest',
            customerEmail: order.customerEmail || '',
            customerContact: (order.customerContact || '').slice(0, 80),
            orderType: order.type,
            title: order.title.slice(0, 120),
            subtitle: order.subtitle.slice(0, 120),
            accountInfo: order.accountInfo.slice(0, 160),
            paymentMethod: order.paymentMethod,
            totalUsd: Math.round(order.totalUsd * 100) / 100,
            status: 'pending',
            hasSlip: false,
            adminNote: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          savedOrderRef.current = order.id;
          onOrderCreated(order, silent);
          return order;
        } catch (err) {
          console.error('Order save failed:', err);
          return null;
        } finally {
          savePromiseRef.current = null;
        }
      })();

      savePromiseRef.current = task;
      return task;
    },
    [buildOrderRecord, onOrderCreated]
  );

  // Immediately record the order + alert Telegram as soon as KHQR Checkout opens
  // so even if the buyer pays in ABA and forgets to tap the confirm button, the owner still receives the order!
  useEffect(() => {
    if (!checkout) return;
    setConfirmedOrder(null);
    setCopiedField(null);
    setSubmitting(false);

    const docId = checkout.orderId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (alertedCreatedRef.current !== docId) {
      alertedCreatedRef.current = docId;
      const previewOrder = buildOrderRecord(checkout);
      sendTelegramAlert(previewOrder, 'created');
      void persistOrderOnce(checkout, true);
    }
  }, [checkout, buildOrderRecord, persistOrderOnce, sendTelegramAlert]);

  // Build real EMVCo Dynamic KHQR (auto-filling exact order amount in ABA/ACLEDA/Wing/Bakong)
  useEffect(() => {
    if (!checkout) {
      setDynamicQrDataUrl(null);
      setDynamicAmountText(null);
      return;
    }

    let cancelled = false;

    const resolveDynamicQr = async () => {
      try {
        let basePayload = (ownerQr.khqrPayload || '').trim();
        if (!isValidKhqrPayload(basePayload) && ownerQr.qrImageDataUrl) {
          const decoded = await decodeKhqrFromImageSrc(ownerQr.qrImageDataUrl);
          if (decoded) {
            basePayload = decoded;
          }
        }

        if (!isValidKhqrPayload(basePayload)) {
          if (!cancelled) {
            setDynamicQrDataUrl(null);
            setDynamicAmountText(null);
          }
          return;
        }

        const built = buildDynamicKhqr(basePayload, checkout.totalUsd, ownerQr.khrRate);
        if (!built) {
          if (!cancelled) {
            setDynamicQrDataUrl(null);
            setDynamicAmountText(null);
          }
          return;
        }

        const qrUrl = await generateKhqrDataUrl(built.payload);
        if (!cancelled) {
          setDynamicQrDataUrl(qrUrl);
          setDynamicAmountText(built.formattedAmount);
        }
      } catch {
        if (!cancelled) {
          setDynamicQrDataUrl(null);
          setDynamicAmountText(null);
        }
      }
    };

    resolveDynamicQr();
    return () => {
      cancelled = true;
    };
  }, [checkout, ownerQr.khqrPayload, ownerQr.qrImageDataUrl, ownerQr.khrRate]);

  useEffect(() => {
    if (!checkout) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [checkout, onClose]);

  if (!checkout) return null;

  const methodObj = PAYMENT_METHODS.find((m) => m.id === checkout.paymentMethod);
  const displayQrSrc = dynamicQrDataUrl || ownerQr.qrImageDataUrl;
  const isDynamicActive = Boolean(dynamicQrDataUrl && dynamicAmountText);

  const handleCopy = async (value: string, fieldKey: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(fieldKey);
      onToast(lang === 'km' ? 'បានចម្លងរួចរាល់' : 'Copied to clipboard');
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      onToast(value);
    }
  };

  const handleDownloadQr = async () => {
    if (!displayQrSrc) return;
    setSavingQrCard(true);
    try {
      const cardUrl = await buildDownloadableKhqrCard({
        qrImageSrc: displayQrSrc,
        accountName: ownerQr.accountName,
        bankName: methodObj?.name || ownerQr.bankName,
        accountNumber: ownerQr.accountNumber,
        amountText: dynamicAmountText || formatUsd(checkout.totalUsd),
        orderId: checkout.orderId,
      });
      const link = document.createElement('a');
      link.href = cardUrl;
      link.download = `NZ-STORE-KHQR-${checkout.orderId}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      onToast(
        lang === 'km'
          ? 'បានទាញយករូប KHQR រួចរាល់ — អាចបើកស្កេនក្នុង ABA / ធនាគារបាន'
          : 'KHQR saved — upload it inside your banking app to pay'
      );
    } catch {
      onToast(lang === 'km' ? 'មិនអាចទាញយករូប QR បានទេ' : 'Could not download QR image');
    } finally {
      setSavingQrCard(false);
    }
  };

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const saved = await persistOrderOnce(checkout, false);
      const finalOrder = saved || buildOrderRecord(checkout);

      setConfirmedOrder(finalOrder);
      onOrderCreated(finalOrder, false);
      sendTelegramAlert(finalOrder, 'confirmed');
    } catch {
      onToast(
        lang === 'km'
          ? 'មានបញ្ហាអ៊ីនធឺណិត — សូមផ្ញើវិក្កយបត្រទៅ Telegram ម្ចាស់ហាងផ្ទាល់។'
          : 'Network error — please send your receipt directly on Telegram.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const telegramHandle = ownerQr.telegram.trim().replace(/^@/, '');
  const buildTelegramHref = (order: OrderRecord) => {
    if (!telegramHandle) return null;
    const msg = [
      `Order: ${order.id}`,
      `Item: ${order.title}`,
      `Account: ${order.accountInfo}`,
      `Amount: ${formatUsd(order.totalUsd)} (${formatKhr(order.totalUsd, ownerQr.khrRate)})`,
    ].join('\n');
    return `https://t.me/${encodeURIComponent(telegramHandle)}?text=${encodeURIComponent(msg)}`;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkout-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-[#120e22] border border-white/15 rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-4 px-6 py-4 bg-[#120e22]/95 border-b border-white/10">
          <div>
            <h2 id="checkout-modal-title" className="text-base font-bold text-white">
              {confirmedOrder
                ? lang === 'km'
                  ? 'វិក្កយបត្របញ្ជាក់ការបញ្ជាទិញ'
                  : 'Order Submitted Receipt'
                : lang === 'km'
                  ? 'ស្កេន KHQR ដើម្បីទូទាត់ប្រាក់'
                  : 'Scan KHQR to Complete Payment'}
            </h2>
            <p className="text-xs text-slate-400 font-mono-num">{checkout.orderId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {confirmedOrder ? (
          <div className="p-6 space-y-6">
            <div className="text-center space-y-3 py-2">
              <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8 text-emerald-400" />
              </div>
              <h3 className="text-xl font-bold text-white">
                {lang === 'km' ? 'បានផ្ញើការបញ្ជាទិញទៅកាន់ហាងរួចរាល់!' : 'Order Sent to NZ STORE!'}
              </h3>
              <p className="text-sm text-slate-300 leading-[1.7] max-w-sm mx-auto">
                {confirmedOrder.type === 'topup'
                  ? lang === 'km'
                    ? 'ម្ចាស់ហាងកំពុងពិនិត្យការទូទាត់ និងបញ្ចូលពេជ្រចូលគណនីអ្នកក្នុង ១ – ៣ នាទី។'
                    : 'The store owner is reviewing your payment and will top up your account in 1–3 minutes.'
                  : lang === 'km'
                    ? 'យើងបានទទួលការបញ្ជាទិញទំនិញរបស់អ្នកហើយ ហើយនឹងទាក់ទងដើម្បីដឹកជញ្ជូនភ្លាមៗ។'
                    : 'We have received your order and will contact you shortly for delivery.'}
              </p>
            </div>

            <div className="rounded-xl bg-[#090710] border border-white/10 p-4 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{lang === 'km' ? 'លេខកូដបញ្ជាទិញ' : 'Order ID'}</span>
                <button
                  type="button"
                  onClick={() => handleCopy(confirmedOrder.id, 'receipt-id')}
                  className="inline-flex items-center gap-1.5 font-mono-num font-semibold text-[#22d3ee] cursor-pointer"
                >
                  <span>{confirmedOrder.id}</span>
                  {copiedField === 'receipt-id' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{lang === 'km' ? 'ផលិតផល' : 'Item'}</span>
                <span className="font-semibold text-white text-right">{confirmedOrder.title}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{lang === 'km' ? 'គណនី' : 'Account'}</span>
                <span className="font-mono-num text-slate-200 text-right">
                  {confirmedOrder.accountInfo}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
                <span className="text-slate-400">{lang === 'km' ? 'ទឹកប្រាក់ត្រូវបង់' : 'Amount'}</span>
                <span className="font-mono-num font-bold text-white">
                  {formatUsd(confirmedOrder.totalUsd)} ({formatKhr(confirmedOrder.totalUsd, ownerQr.khrRate)})
                </span>
              </div>
            </div>

            <div className="space-y-2.5">
              {buildTelegramHref(confirmedOrder) && (
                <>
                  <p className="text-xs text-cyan-100/95 leading-[1.7] bg-[#22d3ee]/10 border border-[#22d3ee]/25 rounded-xl px-3.5 py-2.5 text-center">
                    {lang === 'km'
                      ? 'បងៗផេលុយបញ្ជាទិញរួចសូមថតវិក័យប័ត្រទុកនិង ចុចផ្ញេីវិក្កយបត្រទៅ Telegramប្រអប់ពណ៍ខៀវនិងAUTOមកAdminគ្រាន់Sendមកក្រុមការងាយើងនិងដាក់ជូនភ្លាម✅'
                      : 'After paying, please save a screenshot of your receipt and tap the blue Telegram button below — it auto-fills to Admin, just hit Send for instant top-up ✅'}
                  </p>
                  <a
                    href={buildTelegramHref(confirmedOrder) || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] transition-colors"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {lang === 'km'
                        ? `ផ្ញើវិក្កយបត្រទៅ Telegram (${ownerQr.telegram})`
                        : `Send Receipt on Telegram (${ownerQr.telegram})`}
                    </span>
                  </a>
                </>
              )}
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer"
              >
                {lang === 'km' ? 'រួចរាល់ — ត្រឡប់ទៅហាងវិញ' : 'Done — Return to Store'}
              </button>
            </div>
          </div>
        ) : (
          <div className="p-6 space-y-5">
            <div className="flex items-center justify-between gap-4 p-4 rounded-xl bg-[#090710] border border-white/10">
              <div className="min-w-0">
                <p className="text-xs text-slate-400">{checkout.subtitle}</p>
                <p className="text-sm font-bold text-white truncate">{checkout.title}</p>
                <p className="text-xs text-slate-300 font-mono-num truncate mt-0.5">
                  {checkout.accountInfo}
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-xl font-extrabold text-[#22d3ee] font-mono-num">
                  {formatUsd(checkout.totalUsd)}
                </p>
                <p className="text-xs text-slate-400 font-mono-num">
                  {formatKhr(checkout.totalUsd, ownerQr.khrRate)}
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-white text-slate-900 overflow-hidden shadow-xl max-w-xs mx-auto">
              <div className="bg-[#E11D48] px-5 py-2.5 flex items-center justify-between">
                <span className="text-xs font-extrabold tracking-wider text-white">KHQR</span>
                <span className="text-xs font-semibold text-white/90">
                  {methodObj?.name || ownerQr.bankName}
                </span>
              </div>
              <div className="px-5 pt-4 pb-2 border-b border-dashed border-slate-200">
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                  {ownerQr.accountName}
                </p>
                <p className="text-2xl font-extrabold text-slate-950 font-mono-num mt-0.5">
                  {dynamicAmountText || formatUsd(checkout.totalUsd)}
                </p>
              </div>
              <div className="p-5 flex flex-col items-center justify-center">
                {displayQrSrc ? (
                  <img
                    src={displayQrSrc}
                    alt={`${ownerQr.storeName} KHQR Payment`}
                    className="w-52 h-52 object-contain rounded-lg"
                  />
                ) : (
                  <DefaultKhqrSvg seed={`${ownerQr.accountNumber}-${checkout.orderId}`} />
                )}

                {isDynamicActive && (
                  <p className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {lang === 'km'
                        ? `ស្កេនលោតទឹកប្រាក់អូតូ (${dynamicAmountText})`
                        : `Auto-fills ${dynamicAmountText} when scanned`}
                    </span>
                  </p>
                )}

                <p className="text-[11px] text-slate-500 mt-1.5 text-center">
                  {ownerQr.bankName} · {ownerQr.accountNumber}
                </p>
              </div>
            </div>

            {displayQrSrc && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={savingQrCard}
                  onClick={handleDownloadQr}
                  className="inline-flex items-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-[#22d3ee] bg-[#22d3ee]/10 hover:bg-[#22d3ee]/20 border border-[#22d3ee]/30 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {savingQrCard
                      ? lang === 'km'
                        ? 'កំពុងបង្កើតរូប QR...'
                        : 'Preparing QR...'
                      : lang === 'km'
                        ? 'ទាញយករូប KHQR ទុកស្កេន'
                        : 'Save KHQR Image'}
                  </span>
                </button>
              </div>
            )}

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#090710] border border-white/10">
                <div className="min-w-0">
                  <p className="text-xs text-slate-400">
                    {ownerQr.bankName} · {ownerQr.accountName}
                  </p>
                  <p className="text-sm font-bold text-white font-mono-num">
                    {ownerQr.accountNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(ownerQr.accountNumber, 'acc')}
                  className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-white/10 hover:bg-white/20 cursor-pointer shrink-0"
                >
                  {copiedField === 'acc' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{lang === 'km' ? 'ចម្លងលេខ' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-[#120e22]/95 backdrop-blur-md border-t border-white/10 space-y-2">
              <p className="text-[11px] text-amber-300 text-center font-medium">
                {lang === 'km'
                  ? 'បន្ទាប់ពីស្កេនបង់ប្រាក់ក្នុង ABA រួច សូមចុចប៊ូតុងខាងក្រោមដើម្បីបញ្ជាក់!'
                  : 'After scanning and paying in ABA, tap the button below to confirm!'}
              </p>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="w-full min-h-12 px-5 py-3 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer disabled:opacity-50 shadow-lg shadow-[#ff1e8a]/25"
              >
                {submitting
                  ? lang === 'km'
                    ? 'កំពុងបញ្ជាក់ការទូទាត់...'
                    : 'Confirming Payment...'
                  : lang === 'km'
                    ? 'ខ្ញុំបានបង់ប្រាក់រួចរាល់ — បញ្ជាក់ការទូទាត់'
                    : 'I Have Paid — Confirm Payment'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
