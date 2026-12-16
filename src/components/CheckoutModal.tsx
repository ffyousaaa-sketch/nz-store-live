import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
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
  buildDownloadableReceiptCard,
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

interface VerifiedPaymentInfo {
  txHash: string;
  amount: number;
  currency: string;
  fromAccountId: string;
  verifiedAtText: string;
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
  const [verifiedPayment, setVerifiedPayment] = useState<VerifiedPaymentInfo | null>(null);
  const [confirmStep, setConfirmStep] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkingBakong, setCheckingBakong] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [failedChecks, setFailedChecks] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [savingQrCard, setSavingQrCard] = useState(false);
  const [bakongDeepLink, setBakongDeepLink] = useState<string | null>(null);
  const [loadingDeepLink, setLoadingDeepLink] = useState(false);
  const [deepLinkNotice, setDeepLinkNotice] = useState<string | null>(null);

  // Track per-order persistence, Telegram alerts, and stable KHQR generation
  const savedOrderRef = useRef<string | null>(null);
  const alertedCreatedRef = useRef<string | null>(null);
  const savePromiseRef = useRef<Promise<OrderRecord | null> | null>(null);
  const builtQrOrderRef = useRef<string | null>(null);

  // Dynamic auto-amount KHQR state (stable per orderId so Bakong MD5 never changes mid-scan)
  const [dynamicQrPayload, setDynamicQrPayload] = useState<string | null>(null);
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

  // Cooldown timer between Bakong checks (preserves NBC's 100 req/day quota)
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = setTimeout(() => setCooldownSec((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldownSec]);

  // Immediately record the order + alert Telegram as soon as KHQR Checkout opens
  useEffect(() => {
    if (!checkout) return;
    setConfirmedOrder(null);
    setVerifiedPayment(null);
    setConfirmStep(false);
    setCopiedField(null);
    setSubmitting(false);
    setCheckingBakong(false);
    setVerifyNotice(null);
    setFailedChecks(0);
    setCooldownSec(0);
    setBakongDeepLink(null);
    setLoadingDeepLink(false);
    setDeepLinkNotice(null);

    const docId = checkout.orderId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (alertedCreatedRef.current !== docId) {
      alertedCreatedRef.current = docId;
      const previewOrder = buildOrderRecord(checkout);
      sendTelegramAlert(previewOrder, 'created');
      void persistOrderOnce(checkout, true);
    }
  }, [checkout, buildOrderRecord, persistOrderOnce, sendTelegramAlert]);

  // Build unique EMVCo Dynamic KHQR once per orderId (with Tag 62 Bill Number + Tag 99 Timestamp)
  useEffect(() => {
    if (!checkout) {
      builtQrOrderRef.current = null;
      setDynamicQrPayload(null);
      setDynamicQrDataUrl(null);
      setDynamicAmountText(null);
      return;
    }

    if (builtQrOrderRef.current === checkout.orderId) {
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
            setDynamicQrPayload(null);
            setDynamicQrDataUrl(null);
            setDynamicAmountText(null);
          }
          return;
        }

        const built = buildDynamicKhqr(
          basePayload,
          checkout.totalUsd,
          ownerQr.khrRate,
          checkout.orderId
        );
        if (!built) {
          if (!cancelled) {
            setDynamicQrPayload(null);
            setDynamicQrDataUrl(null);
            setDynamicAmountText(null);
          }
          return;
        }

        const qrUrl = await generateKhqrDataUrl(built.payload);
        if (!cancelled) {
          builtQrOrderRef.current = checkout.orderId;
          setDynamicQrPayload(built.payload);
          setDynamicQrDataUrl(qrUrl);
          setDynamicAmountText(built.formattedAmount);
        }
      } catch {
        if (!cancelled) {
          setDynamicQrPayload(null);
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
  const isDynamicActive = Boolean(dynamicQrDataUrl && dynamicAmountText && dynamicQrPayload);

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

  const isSafeBakongLink = (rawUrl: string): boolean => {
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
  };

  const launchExternalLink = (href: string) => {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  const handleOpenBakongApp = async () => {
    if (!dynamicQrPayload || loadingDeepLink) return;
    if (bakongDeepLink && isSafeBakongLink(bakongDeepLink)) {
      launchExternalLink(bakongDeepLink);
      return;
    }

    setLoadingDeepLink(true);
    setDeepLinkNotice(null);

    try {
      const res = await fetch('/api/bakong-deeplink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ khqrPayload: dynamicQrPayload }),
      });

      const data = (await res.json()) as {
        ok?: boolean;
        configured?: boolean;
        shortLink?: string;
        tokenInvalid?: boolean;
      };

      if (data.ok && data.shortLink && isSafeBakongLink(data.shortLink)) {
        setBakongDeepLink(data.shortLink);
        launchExternalLink(data.shortLink);
        onToast(
          lang === 'km'
            ? 'កំពុងបើកកម្មវិធី Bakong — បង់រួចសូមត្រឡប់មកចុចពិនិត្យលុយចូល ✅'
            : 'Opening Bakong App — return here to verify payment ✅'
        );
        return;
      }

      if (data.configured === false) {
        setDeepLinkNotice(
          lang === 'km'
            ? 'មុខងារបើក Bakong ផ្ទាល់មិនទាន់បើកដំណើរការទេ — សូមទាញយករូប KHQR ទុកស្កេនជំនួស។'
            : 'Direct Bakong link is not configured yet — please save and scan the KHQR image.'
        );
      } else {
        setDeepLinkNotice(
          lang === 'km'
            ? 'មិនអាចបើក Bakong ផ្ទាល់បានភ្លាមទេ — សូមទាញយករូប KHQR ទៅស្កេនក្នុង ABA ឬ Bakong ផ្ទាល់។'
            : 'Could not open Bakong link right now — please save the KHQR image to scan in ABA or Bakong.'
        );
      }
    } catch {
      setDeepLinkNotice(
        lang === 'km'
          ? 'មិនអាចភ្ជាប់ទៅ Bakong បានទេ — សូមទាញយករូប KHQR ទុកស្កេនជំនួស។'
          : 'Could not connect to Bakong — please save the KHQR image to scan.'
      );
    } finally {
      setLoadingDeepLink(false);
    }
  };

  const handleDownloadOfficialReceipt = () => {
    if (!confirmedOrder || !verifiedPayment) return;
    const paidAmountText =
      verifiedPayment.currency === 'KHR'
        ? `${Math.round(verifiedPayment.amount).toLocaleString('en-US')} KHR`
        : `$${verifiedPayment.amount.toFixed(2)} USD`;

    const receiptUrl = buildDownloadableReceiptCard({
      storeName: ownerQr.storeName || 'NZ STORE',
      orderId: confirmedOrder.id,
      itemTitle: confirmedOrder.title,
      accountInfo: confirmedOrder.accountInfo,
      paidAmountText,
      txHash: verifiedPayment.txHash,
      paidAtText: verifiedPayment.verifiedAtText,
    });
    if (!receiptUrl) return;

    const link = document.createElement('a');
    link.href = receiptUrl;
    link.download = `RECEIPT-${confirmedOrder.id}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    onToast(lang === 'km' ? 'បានទាញយកវិក្កយបត្រផ្លូវការរួចរាល់ ✅' : 'Official receipt saved ✅');
  };

  const handleManualPendingConfirm = async () => {
    setSubmitting(true);
    try {
      const saved = await persistOrderOnce(checkout, false);
      const finalOrder = saved || buildOrderRecord(checkout);

      setVerifiedPayment(null);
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

  /**
   * Primary verification action:
   * - Queries /api/check-bakong with the unique dynamic KHQR payload.
   * - ONLY unlocks the official Paid Receipt if Bakong confirms payment (paid: true).
   * - If Bakong confirms unpaid (paid: false), keeps the buyer on the KHQR screen (no receipt).
   * - If BAKONG_API_TOKEN is not yet configured on Vercel (configured: false), falls back
   *   gracefully to the safe 2-step manual Pending Verification flow.
   */
  const handleVerifyPayment = async () => {
    if (checkingBakong || cooldownSec > 0) return;

    if (!dynamicQrPayload) {
      setConfirmStep(true);
      return;
    }

    setCheckingBakong(true);
    setVerifyNotice(null);

    try {
      const docId = checkout.orderId.replace(/[^a-zA-Z0-9_-]/g, '');
      const res = await fetch('/api/check-bakong', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          khqrPayload: dynamicQrPayload,
          orderCode: docId,
          title: checkout.title,
          subtitle: checkout.subtitle,
          accountInfo: checkout.accountInfo,
          paymentMethod: checkout.paymentMethod,
          totalUsd: checkout.totalUsd,
          khrRate: ownerQr.khrRate,
        }),
      });

      const data = (await res.json()) as {
        ok?: boolean;
        configured?: boolean;
        paid?: boolean;
        cooldown?: boolean;
        tokenInvalid?: boolean;
        txHash?: string;
        amount?: number;
        currency?: string;
        fromAccountId?: string;
        verifiedAtIso?: string;
        error?: string;
      };

      // Bakong API token not added to Vercel yet -> safe manual Pending flow (never fake Paid)
      if (data.configured === false) {
        setConfirmStep(true);
        return;
      }

      if (data.paid === true) {
        const saved = await persistOrderOnce(checkout, false);
        const finalOrder = saved || buildOrderRecord(checkout);
        const verifiedAtText = new Date(data.verifiedAtIso || Date.now()).toLocaleString(
          lang === 'km' ? 'km-KH' : 'en-US',
          { dateStyle: 'medium', timeStyle: 'short' }
        );

        setVerifiedPayment({
          txHash: data.txHash || '',
          amount: Number(data.amount) || checkout.totalUsd,
          currency: data.currency || 'USD',
          fromAccountId: data.fromAccountId || '',
          verifiedAtText,
        });
        setConfirmedOrder(finalOrder);
        onOrderCreated(finalOrder, false);
        onToast(
          lang === 'km'
            ? 'បង់ប្រាក់ជោគជ័យ! ប្រព័ន្ធបានបញ្ជាក់លុយចូល ABA/Bakong រួចរាល់ ✅'
            : 'Payment verified via Bakong ✅'
        );
        return;
      }

      // Not paid yet -> keep on KHQR screen, DO NOT show receipt
      setFailedChecks((prev) => prev + 1);
      setCooldownSec(5);

      if (data.tokenInvalid) {
        setVerifyNotice(
          lang === 'km'
            ? 'ប្រព័ន្ធពិនិត្យអូតូកំពុងបច្ចុប្បន្នភាព — សូមផ្ញើវិក្កយបត្រ ABA ទៅ Telegram ម្ចាស់ហាងផ្ទាល់។'
            : 'Auto-verification is updating — please send your ABA slip directly to Admin on Telegram.'
        );
      } else {
        setVerifyNotice(
          lang === 'km'
            ? 'រកមិនទាន់ឃើញលុយចូលទេ! សូមស្កេនបង់ប្រាក់តាម KHQR ខាងលើជាមុនសិន រួចរង់ចាំ 5 វិនាទី ហើយចុចពិនិត្យម្តងទៀត។'
            : 'Payment not detected yet! Please scan and pay the KHQR above first, wait 5 seconds, then check again.'
        );
      }
    } catch {
      // Network/local dev fallback when /api/check-bakong is unreachable
      setConfirmStep(true);
    } finally {
      setCheckingBakong(false);
    }
  };

  const telegramHandle = ownerQr.telegram.trim().replace(/^@/, '');
  const buildTelegramHref = (order: OrderRecord, paidInfo: VerifiedPaymentInfo | null) => {
    if (!telegramHandle) return null;
    const msg = [
      paidInfo ? '✅ PAID (Verified by Bakong)' : '⏳ Pending ABA Check',
      `Order: ${order.id}`,
      `Item: ${order.title}`,
      `Account: ${order.accountInfo}`,
      `Amount: ${formatUsd(order.totalUsd)} (${formatKhr(order.totalUsd, ownerQr.khrRate)})`,
      paidInfo?.txHash ? `Bakong Ref: ${paidInfo.txHash.slice(0, 18)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return `https://t.me/${encodeURIComponent(telegramHandle)}?text=${encodeURIComponent(msg)}`;
  };

  const formattedVerifiedAmount = verifiedPayment
    ? verifiedPayment.currency === 'KHR'
      ? `${Math.round(verifiedPayment.amount).toLocaleString('en-US')} ៛`
      : `$${verifiedPayment.amount.toFixed(2)}`
    : '';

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
                ? verifiedPayment
                  ? lang === 'km'
                    ? 'វិក្កយបត្របង់ប្រាក់ជោគជ័យ'
                    : 'Official Paid Receipt'
                  : lang === 'km'
                    ? 'រង់ចាំពិនិត្យការទូទាត់ (Pending)'
                    : 'Pending Payment Verification'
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

        {confirmedOrder && verifiedPayment ? (
          /* OFFICIAL GREEN PAID RECEIPT — UNLOCKED ONLY AFTER BAKONG VERIFIES PAYMENT */
          <div className="p-6 space-y-5">
            <div className="text-center space-y-2.5 py-1">
              <div className="w-16 h-16 rounded-full bg-emerald-500/15 border border-emerald-400/45 flex items-center justify-center mx-auto shadow-lg shadow-emerald-500/15">
                <CheckCircle2 className="w-9 h-9 text-emerald-400" />
              </div>
              <h3 className="text-xl font-extrabold text-white">
                {lang === 'km' ? 'បង់ប្រាក់ជោគជ័យ 100%!' : 'Payment Verified!'}
              </h3>
              <p className="text-xs font-semibold text-emerald-300 inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>
                  {lang === 'km'
                    ? 'បញ្ជាក់លុយចូលស្វ័យប្រវត្តិដោយប្រព័ន្ធ Bakong'
                    : 'Automatically verified via Bakong Network'}
                </span>
              </p>
            </div>

            <div className="rounded-xl bg-[#090710] border border-emerald-400/30 p-4 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/10">
                <span className="text-slate-400">{lang === 'km' ? 'ស្ថានភាព' : 'Status'}</span>
                <span className="text-xs font-bold text-emerald-400">
                  {lang === 'km' ? '✅ បានទូទាត់រួចរាល់ (PAID)' : '✅ PAID · VERIFIED'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{lang === 'km' ? 'លេខកូដវិក្កយបត្រ' : 'Order ID'}</span>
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
                <span className="text-slate-400">{lang === 'km' ? 'គណនីហ្គេម' : 'Account'}</span>
                <span className="font-mono-num text-slate-200 text-right">
                  {confirmedOrder.accountInfo}
                </span>
              </div>
              {verifiedPayment.txHash && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">{lang === 'km' ? 'លេខយោង Bakong' : 'Bakong Ref'}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(verifiedPayment.txHash, 'tx-hash')}
                    className="inline-flex items-center gap-1.5 font-mono-num text-xs text-slate-300 hover:text-white cursor-pointer"
                  >
                    <span>{verifiedPayment.txHash.slice(0, 14)}...</span>
                    {copiedField === 'tx-hash' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">{lang === 'km' ? 'ម៉ោងទូទាត់' : 'Paid Time'}</span>
                <span className="text-xs text-slate-300 font-mono-num">
                  {verifiedPayment.verifiedAtText}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-white/10">
                <span className="text-slate-400">{lang === 'km' ? 'ទឹកប្រាក់បានបង់' : 'Amount Paid'}</span>
                <span className="font-mono-num text-base font-extrabold text-emerald-400">
                  {formattedVerifiedAmount}
                </span>
              </div>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={handleDownloadOfficialReceipt}
                className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{lang === 'km' ? 'ទាញយកវិក្កយបត្រទុក (PNG)' : 'Download Official Receipt'}</span>
              </button>

              {buildTelegramHref(confirmedOrder, verifiedPayment) && (
                <a
                  href={buildTelegramHref(confirmedOrder, verifiedPayment) || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] transition-colors"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {lang === 'km'
                      ? `ផ្ញើវិក្កយបត្រទៅ Telegram Admin (${ownerQr.telegram})`
                      : `Message Admin on Telegram (${ownerQr.telegram})`}
                  </span>
                </a>
              )}

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-white/10 hover:bg-white/15 cursor-pointer"
              >
                {lang === 'km' ? 'រួចរាល់ — ត្រឡប់ទៅហាងវិញ' : 'Done — Return to Store'}
              </button>
            </div>
          </div>
        ) : confirmedOrder ? (
          /* PENDING VERIFICATION FALLBACK — WHEN MANUAL CHECK IS NEEDED */
          <div className="p-6 space-y-6">
            <div className="text-center space-y-3 py-2">
              <div className="w-14 h-14 rounded-full bg-amber-500/15 border border-amber-400/40 flex items-center justify-center mx-auto">
                <Clock className="w-8 h-8 text-amber-300" />
              </div>
              <h3 className="text-xl font-bold text-white">
                {lang === 'km'
                  ? 'កំពុងរង់ចាំពិនិត្យលុយចូល ABA'
                  : 'Waiting for ABA Payment Verification'}
              </h3>
              <p className="text-sm text-slate-300 leading-[1.7] max-w-sm mx-auto">
                {lang === 'km'
                  ? 'សំណើនេះមិនទាន់បានបញ្ជាក់ថាបង់ប្រាក់រួចទេ។ សូមផ្ញើរូបវិក្កយបត្រ ABA ទៅ Telegram ខាងក្រោម ដើម្បីឱ្យម្ចាស់ហាងពិនិត្យលុយចូល និងបញ្ចូលជូនភ្លាមៗ!'
                  : 'This order is NOT confirmed paid yet. Please send your ABA payment slip screenshot on Telegram below so Admin can verify and deliver.'}
              </p>
            </div>

            <div className="rounded-xl bg-[#090710] border border-white/10 p-4 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                <span className="text-slate-400">{lang === 'km' ? 'ស្ថានភាព' : 'Status'}</span>
                <span className="text-xs font-bold text-amber-300">
                  {lang === 'km' ? '⏳ រង់ចាំពិនិត្យលុយចូល ABA' : '⏳ Pending ABA Check'}
                </span>
              </div>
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
              {buildTelegramHref(confirmedOrder, null) && (
                <>
                  <p className="text-[13px] font-bold text-white leading-[1.8] bg-[#ff1e8a]/15 border-2 border-[#ff4da6]/80 shadow-[0_0_18px_rgba(255,30,138,0.22)] rounded-xl px-4 py-3 text-center">
                    {lang === 'km'
                      ? 'បងៗផេលុយបញ្ជាទិញរួចសូមថតវិក័យប័ត្រទុកនិង ចុចផ្ញេីវិក្កយបត្រទៅ Telegramប្រអប់ពណ៍ខៀវនិងAUTOមកAdminគ្រាន់Sendមកក្រុមការងាយើងនិងដាក់ជូនភ្លាម✅'
                      : 'After paying, please save a screenshot of your receipt and tap the blue Telegram button below — it auto-fills to Admin, just hit Send for instant top-up ✅'}
                  </p>
                  <a
                    href={buildTelegramHref(confirmedOrder, null) || '#'}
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
          /* KHQR SCAN & VERIFY SCREEN */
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

            {(displayQrSrc || isDynamicActive) && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {isDynamicActive && (
                    bakongDeepLink ? (
                      <a
                        href={bakongDeepLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#E11D48] hover:bg-[#be123c] border border-rose-400/40 shadow-md shadow-rose-500/20 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {lang === 'km' ? 'បើក Bakong បង់ផ្ទាល់' : 'Pay in Bakong App'}
                        </span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled={loadingDeepLink}
                        onClick={handleOpenBakongApp}
                        className="inline-flex items-center justify-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#E11D48] hover:bg-[#be123c] border border-rose-400/40 shadow-md shadow-rose-500/20 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {loadingDeepLink ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {loadingDeepLink
                            ? lang === 'km'
                              ? 'កំពុងបើក Bakong...'
                              : 'Opening Bakong...'
                            : lang === 'km'
                              ? 'បើក Bakong បង់ផ្ទាល់'
                              : 'Pay in Bakong App'}
                        </span>
                      </button>
                    )
                  )}

                  {displayQrSrc && (
                    <button
                      type="button"
                      disabled={savingQrCard}
                      onClick={handleDownloadQr}
                      className="inline-flex items-center justify-center gap-2 min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-[#22d3ee] bg-[#22d3ee]/10 hover:bg-[#22d3ee]/20 border border-[#22d3ee]/30 transition-colors cursor-pointer disabled:opacity-50"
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
                  )}
                </div>

                {deepLinkNotice && (
                  <p className="text-[11px] text-amber-300 text-center leading-relaxed px-2">
                    {deepLinkNotice}
                  </p>
                )}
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

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-[#120e22]/95 backdrop-blur-md border-t border-white/10 space-y-2.5">
              {verifyNotice && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-500/12 border border-rose-400/40 px-3 py-2.5 text-xs text-rose-200 leading-[1.6]">
                  <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{verifyNotice}</span>
                </div>
              )}

              {confirmStep ? (
                <div className="space-y-2.5">
                  <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 border border-amber-400/35 px-3 py-2 text-xs text-amber-200 leading-[1.6]">
                    <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {lang === 'km'
                        ? `តើអ្នកពិតជាបានស្កេនផ្ទេរប្រាក់ ${formatUsd(checkout.totalUsd)} ចូល ABA រួចរាល់ហើយមែនទេ? (បើមិនទាន់បង់លុយ ហាងនឹងមិនបញ្ចូលពេជ្រជូនទេ)`
                        : `Have you already transferred ${formatUsd(checkout.totalUsd)} via ABA? Unpaid orders will not be delivered.`}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setConfirmStep(false)}
                      className="min-h-11 px-3 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-200 bg-white/10 hover:bg-white/15 cursor-pointer"
                    >
                      {lang === 'km' ? 'មិនទាន់បានបង់' : 'Not Paid Yet'}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleManualPendingConfirm}
                      className="min-h-11 px-3 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer disabled:opacity-50 shadow-lg shadow-[#ff1e8a]/25"
                    >
                      {submitting
                        ? lang === 'km'
                          ? 'កំពុងផ្ញើ...'
                          : 'Sending...'
                        : lang === 'km'
                          ? 'បាទ/ចាស បានបង់ហើយ'
                          : 'Yes, I Paid'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-[11px] text-amber-300 text-center font-medium">
                    {lang === 'km'
                      ? 'វិក្កយបត្រនឹងចេញឱ្យភ្លាមៗ បន្ទាប់ពីបងស្កេនបង់ប្រាក់រួចរាល់!'
                      : 'Your official receipt unlocks automatically once payment is confirmed!'}
                  </p>
                  <button
                    type="button"
                    disabled={checkingBakong || cooldownSec > 0}
                    onClick={handleVerifyPayment}
                    className="w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer disabled:opacity-60 shadow-lg shadow-[#ff1e8a]/25"
                  >
                    {checkingBakong ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>
                          {lang === 'km'
                            ? 'កំពុងពិនិត្យលុយចូល ABA / Bakong...'
                            : 'Checking Bakong Payment...'}
                        </span>
                      </>
                    ) : cooldownSec > 0 ? (
                      <>
                        <RefreshCw className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {lang === 'km'
                            ? `រង់ចាំ ${cooldownSec} វិនាទី ដើម្បីពិនិត្យម្តងទៀត`
                            : `Wait ${cooldownSec}s to check again`}
                        </span>
                      </>
                    ) : (
                      <span>
                        {lang === 'km'
                          ? 'ខ្ញុំបានស្កេនបង់ប្រាក់រួចហើយ — ពិនិត្យលុយចូល'
                          : 'I Have Paid — Verify & Get Receipt'}
                      </span>
                    )}
                  </button>

                  {failedChecks >= 2 && (
                    <button
                      type="button"
                      onClick={() => setConfirmStep(true)}
                      className="w-full text-center text-[11px] font-medium text-cyan-300 hover:text-cyan-200 underline underline-offset-2 pt-1 cursor-pointer"
                    >
                      {lang === 'km'
                        ? 'បានផ្ទេរតាមលេខគណនីរួចហើយ? ផ្ញើវិក្កយបត្រ ABA ទៅ Telegram Admin'
                        : 'Transferred via account number? Send ABA slip to Admin'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
