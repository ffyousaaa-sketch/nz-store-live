import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Loader2,
  MessageCircle,
  RefreshCw,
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
  const [payCurrency, setPayCurrency] = useState<'USD' | 'KHR'>('USD');

  // Track per-order persistence and stable KHQR generation
  const savedOrderRef = useRef<string | null>(null);
  const savePromiseRef = useRef<Promise<OrderRecord | null> | null>(null);
  const builtQrOrderRef = useRef<string | null>(null);
  const qrCacheRef = useRef<
    Map<string, { payload: string; dataUrl: string; formattedAmount: string }>
  >(new Map());
  const inFlightCheckRef = useRef(false);
  const autoPollStoppedRef = useRef(false);
  const autoCheckCountRef = useRef(0);
  const consecutiveNetErrorsRef = useRef(0);
  const hiddenAtRef = useRef<number | null>(null);
  const cooldownSecRef = useRef(0);
  cooldownSecRef.current = cooldownSec;
  const autoRedirectedOrderRef = useRef<string | null>(null);
  const [autoRedirectSec, setAutoRedirectSec] = useState<number | null>(null);
  const [autoRedirectPaused, setAutoRedirectPaused] = useState(false);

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
        const payload = {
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
        };

        try {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              await setDoc(doc(db, 'orders', order.id), payload);
              savedOrderRef.current = order.id;
              onOrderCreated(order, silent);
              return order;
            } catch (err) {
              console.error(`Order save attempt ${attempt + 1} failed:`, err);
              if (attempt < 2) {
                await new Promise((resolve) => setTimeout(resolve, 900 * (attempt + 1)));
              }
            }
          }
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

  // Reset checkout state when a new KHQR Checkout opens (only persist once paid or confirmed)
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
    setPayCurrency('USD');
    savedOrderRef.current = null;
    qrCacheRef.current.clear();
    builtQrOrderRef.current = null;
    inFlightCheckRef.current = false;
    autoPollStoppedRef.current = false;
    autoCheckCountRef.current = 0;
    consecutiveNetErrorsRef.current = 0;
    hiddenAtRef.current = null;
    autoRedirectedOrderRef.current = null;
    setAutoRedirectSec(null);
    setAutoRedirectPaused(false);
  }, [checkout]);

  // Build unique EMVCo Dynamic KHQR per orderId + selected currency (USD $ or KHR ៛)
  useEffect(() => {
    if (!checkout) {
      builtQrOrderRef.current = null;
      setDynamicQrPayload(null);
      setDynamicQrDataUrl(null);
      setDynamicAmountText(null);
      return;
    }

    const qrKey = `${checkout.orderId}:${payCurrency}`;
    const cachedQr = qrCacheRef.current.get(qrKey);
    if (cachedQr) {
      builtQrOrderRef.current = qrKey;
      setDynamicQrPayload(cachedQr.payload);
      setDynamicQrDataUrl(cachedQr.dataUrl);
      setDynamicAmountText(cachedQr.formattedAmount);
      return;
    }
    if (builtQrOrderRef.current === qrKey) {
      return;
    }

    let cancelled = false;

    const resolveDynamicQr = async () => {
      try {
        const khrBase = (ownerQr.khrKhqrPayload || '').trim();
        let usdBase = (ownerQr.khqrPayload || '').trim();
        if (!isValidKhqrPayload(usdBase) && ownerQr.qrImageDataUrl) {
          const decoded = await decodeKhqrFromImageSrc(ownerQr.qrImageDataUrl);
          if (decoded) {
            usdBase = decoded;
          }
        }

        const chosenBase =
          payCurrency === 'KHR'
            ? isValidKhqrPayload(khrBase)
              ? khrBase
              : usdBase
            : isValidKhqrPayload(usdBase)
              ? usdBase
              : khrBase;

        if (!isValidKhqrPayload(chosenBase)) {
          if (!cancelled) {
            setDynamicQrPayload(null);
            setDynamicQrDataUrl(null);
            setDynamicAmountText(null);
          }
          return;
        }

        const targetAcc =
          payCurrency === 'KHR'
            ? ownerQr.khrAccountNumber || '013 621 139'
            : ownerQr.accountNumber;

        const built = buildDynamicKhqr(
          chosenBase,
          checkout.totalUsd,
          ownerQr.khrRate,
          checkout.orderId,
          payCurrency,
          targetAcc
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
        qrCacheRef.current.set(qrKey, {
          payload: built.payload,
          dataUrl: qrUrl,
          formattedAmount: built.formattedAmount,
        });
        if (!cancelled) {
          builtQrOrderRef.current = qrKey;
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

    void resolveDynamicQr();
    return () => {
      cancelled = true;
    };
  }, [
    checkout,
    payCurrency,
    ownerQr.khqrPayload,
    ownerQr.qrImageDataUrl,
    ownerQr.khrKhqrPayload,
    ownerQr.khrAccountNumber,
    ownerQr.accountNumber,
    ownerQr.khrRate,
  ]);

  const MESSENGER_PAGE_ID = '235929066276677';
  const MESSENGER_PAGE_NAME = 'Eiisa Gaming';

  const buildReceiptMessage = useCallback(
    (order: OrderRecord, paidInfo: VerifiedPaymentInfo | null) =>
      [
        paidInfo ? '✅ PAID (Verified by Bakong)' : '⏳ Pending ABA Check',
        `Order: ${order.id}`,
        `Item: ${order.title}`,
        `Account: ${order.accountInfo}`,
        `Amount: ${formatUsd(order.totalUsd)} (${formatKhr(order.totalUsd, ownerQr.khrRate)})`,
        paidInfo?.txHash ? `Bakong Ref: ${paidInfo.txHash.slice(0, 18)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    [ownerQr.khrRate]
  );

  const buildMessengerHref = useCallback(
    (order: OrderRecord, paidInfo: VerifiedPaymentInfo | null) => {
      const msg = buildReceiptMessage(order, paidInfo);
      return `https://m.me/${MESSENGER_PAGE_ID}?text=${encodeURIComponent(msg)}`;
    },
    [buildReceiptMessage]
  );

  const runBakongCheck = useCallback(
    async (silent: boolean, isCooldownRetry: boolean = false) => {
      if (!checkout || !dynamicQrPayload || confirmedOrder) return;
      if (inFlightCheckRef.current) return;
      if (!silent && !isCooldownRetry && cooldownSecRef.current > 0) return;
      if (silent && autoPollStoppedRef.current) return;

      inFlightCheckRef.current = true;
      if (!silent) {
        setCheckingBakong(true);
        setVerifyNotice(null);
      }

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
          notFound?: boolean;
          temporaryError?: boolean;
          tokenInvalid?: boolean;
          txHash?: string;
          amount?: number;
          currency?: string;
          fromAccountId?: string;
          verifiedAtIso?: string;
          error?: string;
        };

        consecutiveNetErrorsRef.current = 0;

        if (data.configured === false) {
          autoPollStoppedRef.current = true;
          if (!silent) {
            setConfirmStep(true);
          } else {
            setVerifyNotice(
              lang === 'km'
                ? `ប្រព័ន្ធពិនិត្យអូតូមិនទាន់បើក — សូមផ្ញើវិក្កយបត្រ ABA ទៅឆាតផេក ${MESSENGER_PAGE_NAME} ផ្ទាល់។`
                : `Auto-verification is offline — please send your ABA slip to ${MESSENGER_PAGE_NAME} Messenger.`
            );
          }
          return;
        }

        if (data.paid === true) {
          autoPollStoppedRef.current = true;
          const saved = await persistOrderOnce(checkout, false);
          const finalOrder = saved || buildOrderRecord(checkout);
          if (!saved) {
            onOrderCreated(finalOrder, false);
          }
          const verifiedAtText = new Date(data.verifiedAtIso || Date.now()).toLocaleString(
            lang === 'km' ? 'km-KH' : 'en-US',
            { dateStyle: 'medium', timeStyle: 'short' }
          );
          const paidInfo: VerifiedPaymentInfo = {
            txHash: data.txHash || '',
            amount: Number(data.amount) || checkout.totalUsd,
            currency: data.currency || 'USD',
            fromAccountId: data.fromAccountId || '',
            verifiedAtText,
          };

          // Best-effort clipboard copy so receipt details are always ready inside Messenger chat
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard
              .writeText(buildReceiptMessage(finalOrder, paidInfo))
              .catch(() => {
                // Clipboard may be blocked on some webviews; ?text= param still prefills chat
              });
          }

          setVerifiedPayment(paidInfo);
          setConfirmedOrder(finalOrder);
          onToast(
            lang === 'km'
              ? `បង់ប្រាក់ជោគជ័យ! កំពុងលោតវិក្កយបត្រចូលឆាត ${MESSENGER_PAGE_NAME} អូតូ ✅`
              : `Payment verified! Opening ${MESSENGER_PAGE_NAME} chat with receipt ✅`
          );
          return;
        }

        if (data.tokenInvalid) {
          autoPollStoppedRef.current = true;
          setVerifyNotice(
            lang === 'km'
              ? `ប្រព័ន្ធពិនិត្យអូតូកំពុងបច្ចុប្បន្នភាព — សូមផ្ញើវិក្កយបត្រ ABA ទៅឆាតផេក ${MESSENGER_PAGE_NAME} ផ្ទាល់។`
              : `Auto-verification is updating — please send your ABA slip directly to ${MESSENGER_PAGE_NAME} Messenger.`
          );
          if (!silent) {
            setFailedChecks((prev) => prev + 1);
            setCooldownSec(4);
          }
          return;
        }

        // If hit per-MD5 cooldown right after a background poll, quietly wait and re-check once
        if (data.cooldown && !silent && !isCooldownRetry) {
          await new Promise((resolve) => setTimeout(resolve, 3600));
          inFlightCheckRef.current = false;
          await runBakongCheck(false, true);
          return;
        }

        if (data.temporaryError) {
          if (!silent) {
            setCooldownSec(3);
            setFailedChecks((prev) => prev + 1);
            setVerifyNotice(
              lang === 'km'
                ? 'ប្រព័ន្ធធនាគារកំពុងយឺតបន្តិច — សូមចុចពិនិត្យម្តងទៀត ឬផ្ញើវិក្កយបត្រទៅឆាតផេកផ្ទាល់។'
                : 'Bakong server is momentarily slow — please retry or send your slip directly to chat.'
            );
          }
          return;
        }

        if (!silent) {
          setFailedChecks((prev) => prev + 1);
          setCooldownSec(4);
          setVerifyNotice(
            lang === 'km'
              ? 'រកមិនទាន់ឃើញលុយចូលទេ! សូមស្កេនបង់ប្រាក់តាម KHQR ខាងលើជាមុនសិន រួចរង់ចាំ 5 វិនាទី ហើយចុចពិនិត្យម្តងទៀត។'
              : 'Payment not detected yet! Please scan and pay the KHQR above first, wait 5 seconds, then check again.'
          );
        }
      } catch {
        // On mobile, switching back from ABA often triggers 1 transient fetch error while network wakes up.
        // Do NOT kill auto-polling on a single blip!
        consecutiveNetErrorsRef.current += 1;
        if (silent) {
          if (consecutiveNetErrorsRef.current >= 5) {
            autoPollStoppedRef.current = true;
          }
        } else {
          setConfirmStep(true);
        }
      } finally {
        inFlightCheckRef.current = false;
        if (!silent) {
          setCheckingBakong(false);
        }
      }
    },
    [
      buildOrderRecord,
      buildReceiptMessage,
      checkout,
      confirmedOrder,
      dynamicQrPayload,
      lang,
      onOrderCreated,
      onToast,
      ownerQr.khrRate,
      persistOrderOnce,
    ]
  );

  // Automatically jump straight into Eiisa Gaming Messenger chat once receipt is ready
  // (runs once per order; customer can tap Pause if they want to save the PNG receipt first)
  useEffect(() => {
    if (!confirmedOrder || autoRedirectPaused) {
      setAutoRedirectSec(null);
      return;
    }
    if (autoRedirectedOrderRef.current === confirmedOrder.id) {
      return;
    }

    setAutoRedirectSec(2);
    const t1 = window.setTimeout(() => setAutoRedirectSec(1), 1000);
    const t2 = window.setTimeout(() => {
      autoRedirectedOrderRef.current = confirmedOrder.id;
      setAutoRedirectSec(null);
      const href = buildMessengerHref(confirmedOrder, verifiedPayment);
      window.location.href = href;
    }, 2000);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [autoRedirectPaused, buildMessengerHref, confirmedOrder, verifiedPayment]);

  // Instant Bakong auto-detection:
  // 1) Immediately checks whenever customer returns from ABA / Bakong app (visibilitychange / pageshow / focus)
  //    plus a second check 4.5s later in case mobile data or Bakong indexing took a moment
  // 2) Gently polls every 6s (up to 35 checks ≈ 3.5 min) while KHQR is visible so receipt pops up & opens chat automatically
  useEffect(() => {
    if (!checkout || confirmedOrder || confirmStep || !dynamicQrPayload) return;

    const MAX_AUTO_CHECKS = 35;
    let returnTimer1: ReturnType<typeof setTimeout> | null = null;
    let returnTimer2: ReturnType<typeof setTimeout> | null = null;
    let lastReturnCheckAt = 0;

    const triggerSilentCheck = () => {
      if (autoPollStoppedRef.current) return;
      if (autoCheckCountRef.current >= MAX_AUTO_CHECKS) {
        return;
      }
      if (document.visibilityState !== 'visible') return;
      autoCheckCountRef.current += 1;
      void runBakongCheck(true);
    };

    const scheduleReturnCheck = (minAwayMs: number) => {
      if (autoPollStoppedRef.current) return;
      const now = Date.now();
      if (now - lastReturnCheckAt < 3000) return;
      if (hiddenAtRef.current) {
        const awayMs = now - hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (awayMs < minAwayMs) return;
      }
      lastReturnCheckAt = now;
      if (returnTimer1) clearTimeout(returnTimer1);
      if (returnTimer2) clearTimeout(returnTimer2);
      returnTimer1 = setTimeout(() => {
        void runBakongCheck(true);
      }, 1500);
      returnTimer2 = setTimeout(() => {
        void runBakongCheck(true);
      }, 5000);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        scheduleReturnCheck(1500);
      }
    };

    const onWindowReturn = () => {
      if (document.visibilityState === 'visible') {
        scheduleReturnCheck(1500);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowReturn);
    window.addEventListener('pageshow', onWindowReturn);
    const interval = setInterval(triggerSilentCheck, 6_000);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowReturn);
      window.removeEventListener('pageshow', onWindowReturn);
      clearInterval(interval);
      if (returnTimer1) clearTimeout(returnTimer1);
      if (returnTimer2) clearTimeout(returnTimer2);
    };
  }, [checkout, confirmedOrder, confirmStep, dynamicQrPayload, runBakongCheck]);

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
  const activeAccountNumber =
    payCurrency === 'KHR' ? ownerQr.khrAccountNumber || '013 621 139' : ownerQr.accountNumber;
  const activeAmountText =
    dynamicAmountText ||
    (payCurrency === 'KHR'
      ? formatKhr(checkout.totalUsd, ownerQr.khrRate)
      : formatUsd(checkout.totalUsd));

  const handleSelectCurrency = (next: 'USD' | 'KHR') => {
    if (next === payCurrency) return;
    setPayCurrency(next);
    setDynamicQrPayload(null);
    setDynamicQrDataUrl(null);
    setDynamicAmountText(null);
    setVerifyNotice(null);
    setFailedChecks(0);
    setCooldownSec(0);
    inFlightCheckRef.current = false;
    autoPollStoppedRef.current = false;
    autoCheckCountRef.current = 0;
  };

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
        bankName: `${methodObj?.name || ownerQr.bankName} (${payCurrency})`,
        accountNumber: activeAccountNumber,
        amountText: activeAmountText,
        orderId: checkout.orderId,
      });
      const link = document.createElement('a');
      link.href = cardUrl;
      link.download = `NZ-STORE-KHQR-${payCurrency}-${checkout.orderId}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      onToast(
        lang === 'km'
          ? `បានទាញយករូប KHQR (${payCurrency}) រួចរាល់ — អាចបើកស្កេនក្នុង ABA / ធនាគារបាន`
          : `KHQR (${payCurrency}) saved — upload it inside your banking app to pay`
      );
    } catch {
      onToast(lang === 'km' ? 'មិនអាចទាញយករូប QR បានទេ' : 'Could not download QR image');
    } finally {
      setSavingQrCard(false);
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
      if (!saved) {
        onOrderCreated(finalOrder, false);
      }

      setVerifiedPayment(null);
      setConfirmedOrder(finalOrder);
      sendTelegramAlert(finalOrder, 'confirmed');
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(buildReceiptMessage(finalOrder, null)).catch(() => {
          // best-effort clipboard backup
        });
      }
      onToast(
        lang === 'km'
          ? `កំពុងលោតវិក្កយបត្រចូលឆាត ${MESSENGER_PAGE_NAME} អូតូ...`
          : `Opening ${MESSENGER_PAGE_NAME} chat with receipt...`
      );
    } catch {
      onToast(
        lang === 'km'
          ? 'មានបញ្ហាអ៊ីនធឺណិត — សូមផ្ញើវិក្កយបត្រទៅឆាតផេក Eiisa Gaming ផ្ទាល់។'
          : 'Network error — please send your receipt directly to Eiisa Gaming Messenger.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Manual verification button action — triggers the same Bakong check immediately
   * or falls back to manual Pending confirmation if dynamic KHQR is unavailable.
   */
  const handleVerifyPayment = async () => {
    if (checkingBakong || cooldownSec > 0) return;

    if (!dynamicQrPayload) {
      setConfirmStep(true);
      return;
    }

    await runBakongCheck(false);
  };

  const handleMessengerClick = (order: OrderRecord, paidInfo: VerifiedPaymentInfo | null) => {
    autoRedirectedOrderRef.current = order.id;
    setAutoRedirectSec(null);
    const msg = buildReceiptMessage(order, paidInfo);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(msg).catch(() => {
        // Clipboard write is best-effort backup if Messenger doesn't prefill ?text=
      });
    }
    onToast(
      lang === 'km'
        ? `កំពុងបើកឆាតផេក ${MESSENGER_PAGE_NAME} (បានចម្លងវិក្កយបត្រទុកស្រាប់) ✅`
        : `Opening ${MESSENGER_PAGE_NAME} Messenger (receipt copied) ✅`
    );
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
              {autoRedirectSec !== null && !autoRedirectPaused ? (
                <div className="rounded-xl bg-[#0084FF]/20 border-2 border-[#0084FF]/70 px-4 py-3 text-center space-y-2">
                  <p className="inline-flex items-center justify-center gap-2 text-[13px] font-extrabold text-white">
                    <Loader2 className="w-4 h-4 animate-spin text-[#38bdf8]" aria-hidden="true" />
                    <span>
                      {lang === 'km'
                        ? `កំពុងលោតវិក្កយបត្រចូលឆាត ${MESSENGER_PAGE_NAME} អូតូក្នុង ${autoRedirectSec} វិនាទី...`
                        : `Opening ${MESSENGER_PAGE_NAME} chat in ${autoRedirectSec}s...`}
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={() => setAutoRedirectPaused(true)}
                    className="text-[11px] font-semibold text-cyan-200 hover:text-white underline underline-offset-2 cursor-pointer"
                  >
                    {lang === 'km' ? 'ផ្អាកសិន (ដើម្បីទាញយកវិក្កយបត្រ PNG)' : 'Stay here to download receipt PNG'}
                  </button>
                </div>
              ) : (
                <p className="text-[12.5px] font-bold text-white leading-[1.75] bg-emerald-500/15 border border-emerald-400/50 rounded-xl px-4 py-2.5 text-center">
                  {lang === 'km'
                    ? `បង់ប្រាក់ជោគជ័យហើយ! ចុចប៊ូតុងពណ៌ខៀវខាងក្រោម វានឹងលោតចូលឆាតផេក ${MESSENGER_PAGE_NAME} អូតូ គ្រាន់ផ្ញើមកក្រុមការងារនឹងដាក់ជូនភ្លាម ✅`
                    : `Payment confirmed! Tap the button below to message ${MESSENGER_PAGE_NAME} on Messenger — receipt details are ready to send ✅`}
                </p>
              )}
              <a
                href={buildMessengerHref(confirmedOrder, verifiedPayment)}
                onClick={() => handleMessengerClick(confirmedOrder, verifiedPayment)}
                className="w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-xl text-sm font-extrabold text-white bg-[#0084FF] hover:bg-[#0070DB] shadow-lg shadow-[#0084FF]/30 transition-colors"
              >
                <MessageCircle className="w-4 h-4" aria-hidden="true" />
                <span>
                  {lang === 'km'
                    ? `ផ្ញើវិក្កយបត្រទៅឆាតផេក (${MESSENGER_PAGE_NAME})`
                    : `Send Verified Receipt to ${MESSENGER_PAGE_NAME}`}
                </span>
              </a>

              <button
                type="button"
                onClick={handleDownloadOfficialReceipt}
                className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{lang === 'km' ? 'ទាញយកវិក្កយបត្រទុក (PNG)' : 'Download Official Receipt'}</span>
              </button>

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
                  ? `សំណើនេះមិនទាន់បានបញ្ជាក់ថាបង់ប្រាក់រួចទេ។ សូមផ្ញើរូបវិក្កយបត្រ ABA ទៅឆាតផេក ${MESSENGER_PAGE_NAME} ខាងក្រោម ដើម្បីឱ្យម្ចាស់ហាងពិនិត្យលុយចូល និងបញ្ចូលជូនភ្លាមៗ!`
                  : `This order is NOT confirmed paid yet. Please send your ABA payment slip screenshot to ${MESSENGER_PAGE_NAME} Messenger below so Admin can verify and deliver.`}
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
              {autoRedirectSec !== null && !autoRedirectPaused ? (
                <div className="rounded-xl bg-[#0084FF]/20 border-2 border-[#0084FF]/70 px-4 py-3 text-center space-y-2">
                  <p className="inline-flex items-center justify-center gap-2 text-[13px] font-extrabold text-white">
                    <Loader2 className="w-4 h-4 animate-spin text-[#38bdf8]" aria-hidden="true" />
                    <span>
                      {lang === 'km'
                        ? `កំពុងលោតវិក្កយបត្រចូលឆាត ${MESSENGER_PAGE_NAME} អូតូក្នុង ${autoRedirectSec} វិនាទី...`
                        : `Opening ${MESSENGER_PAGE_NAME} chat in ${autoRedirectSec}s...`}
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={() => setAutoRedirectPaused(true)}
                    className="text-[11px] font-semibold text-cyan-200 hover:text-white underline underline-offset-2 cursor-pointer"
                  >
                    {lang === 'km' ? 'ផ្អាកសិន' : 'Stay on this screen'}
                  </button>
                </div>
              ) : (
                <p className="text-[13px] font-bold text-white leading-[1.8] bg-[#ff1e8a]/15 border-2 border-[#ff4da6]/80 shadow-[0_0_18px_rgba(255,30,138,0.22)] rounded-xl px-4 py-3 text-center">
                  {lang === 'km'
                    ? `បងៗផេលុយបញ្ជាទិញរួចសូមថតវិក័យប័ត្រទុក និងចុចប៊ូតុងពណ៌ខៀវខាងក្រោម វានឹងលោតចូលឆាតផេក ${MESSENGER_PAGE_NAME} អូតូ គ្រាន់ផ្ញើមកក្រុមការងារយើងនឹងដាក់ជូនភ្លាម ✅`
                    : `After paying, please save a screenshot of your receipt and tap the blue button below to open ${MESSENGER_PAGE_NAME} Messenger — send it for instant top-up ✅`}
                </p>
              )}
              <a
                href={buildMessengerHref(confirmedOrder, null)}
                onClick={() => handleMessengerClick(confirmedOrder, null)}
                className="w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-xl text-sm font-extrabold text-white bg-[#0084FF] hover:bg-[#0070DB] shadow-lg shadow-[#0084FF]/30 transition-colors"
              >
                <MessageCircle className="w-4 h-4" aria-hidden="true" />
                <span>
                  {lang === 'km'
                    ? `ផ្ញើវិក្កយបត្រទៅឆាតផេក (${MESSENGER_PAGE_NAME})`
                    : `Send Receipt to ${MESSENGER_PAGE_NAME}`}
                </span>
              </a>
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

            {/* USD / KHR Currency Switcher */}
            <div className="space-y-1.5 max-w-xs mx-auto">
              <p className="text-[11px] font-semibold text-slate-300 text-center">
                {lang === 'km'
                  ? 'ជ្រើសរើសរូបិយប័ណ្ណសម្រាប់បង់ប្រាក់៖'
                  : 'Choose payment currency:'}
              </p>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#090710] border border-white/10">
                <button
                  type="button"
                  onClick={() => handleSelectCurrency('USD')}
                  className={`min-h-10 px-3 py-2 rounded-lg text-xs font-extrabold font-mono-num transition-all cursor-pointer ${
                    payCurrency === 'USD'
                      ? 'bg-[#22d3ee] text-[#090710] shadow-md shadow-cyan-500/25'
                      : 'text-slate-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  $ USD · {formatUsd(checkout.totalUsd)}
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectCurrency('KHR')}
                  className={`min-h-10 px-3 py-2 rounded-lg text-xs font-extrabold font-mono-num transition-all cursor-pointer ${
                    payCurrency === 'KHR'
                      ? 'bg-[#E11D48] text-white shadow-md shadow-rose-500/25'
                      : 'text-slate-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  ៛ KHR · {formatKhr(checkout.totalUsd, ownerQr.khrRate)}
                </button>
              </div>
            </div>

            <div className="rounded-2xl bg-white text-slate-900 overflow-hidden shadow-xl max-w-xs mx-auto">
              <div className="bg-[#E11D48] px-5 py-2.5 flex items-center justify-between">
                <span className="text-xs font-extrabold tracking-wider text-white">
                  KHQR · {payCurrency}
                </span>
                <span className="text-xs font-semibold text-white/90">
                  {methodObj?.name || ownerQr.bankName}
                </span>
              </div>
              <div className="px-5 pt-4 pb-2 border-b border-dashed border-slate-200">
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                  {ownerQr.accountName}
                </p>
                <p className="text-2xl font-extrabold text-slate-950 font-mono-num mt-0.5">
                  {activeAmountText}
                </p>
              </div>
              <div className="p-5 flex flex-col items-center justify-center">
                {displayQrSrc ? (
                  <img
                    src={displayQrSrc}
                    alt={`${ownerQr.storeName} KHQR ${payCurrency} Payment`}
                    className="w-52 h-52 object-contain rounded-lg"
                  />
                ) : (
                  <DefaultKhqrSvg seed={`${activeAccountNumber}-${checkout.orderId}`} />
                )}

                {isDynamicActive && (
                  <p className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {lang === 'km'
                        ? `ស្កេនលោតទឹកប្រាក់អូតូ (${activeAmountText})`
                        : `Auto-fills ${activeAmountText} when scanned`}
                    </span>
                  </p>
                )}

                <p className="text-[11px] text-slate-500 mt-1.5 text-center font-mono-num">
                  {ownerQr.bankName} ({payCurrency}) · {activeAccountNumber}
                </p>
              </div>
            </div>

            <div className="space-y-2.5 text-center">
              <p className="text-xs font-bold text-[#ff70b8] bg-[#ff1e8a]/12 border border-[#ff4da6]/40 rounded-xl px-4 py-2.5 leading-relaxed whitespace-pre-line">
                {lang === 'km'
                  ? 'សូមសេវយកKhqrទៅស្គេនបង់ប្រាក់សិន\nរួចខាងយើងនិងចេញវិក័យបត្រដាក់ជូនបង🙏'
                  : 'Please save the KHQR to scan and pay first,\nthen we will issue your receipt right away 🙏'}
              </p>

              {displayQrSrc && (
                <div className="flex justify-center">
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
                </div>
              )}
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#090710] border border-white/10">
                <div className="min-w-0">
                  <p className="text-xs text-slate-400">
                    {ownerQr.bankName} ({payCurrency}) · {ownerQr.accountName}
                  </p>
                  <p className="text-sm font-bold text-white font-mono-num">
                    {activeAccountNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(activeAccountNumber, 'acc')}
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
                        ? `តើអ្នកពិតជាបានស្កេនផ្ទេរប្រាក់ ${activeAmountText} ចូល ABA រួចរាល់ហើយមែនទេ? (បើមិនទាន់បង់លុយ ហាងនឹងមិនបញ្ចូលពេជ្រជូនទេ)`
                        : `Have you already transferred ${activeAmountText} via ABA? Unpaid orders will not be delivered.`}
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
                      ? 'បង់ប្រាក់រួច វិក្កយបត្រនឹងលោតចេញអូតូភ្លាម! (ឬចុចប៊ូតុងខាងក្រោមដើម្បីពិនិត្យភ្លាមៗ)'
                      : 'Receipt pops up automatically once paid! (Or tap below to check right away)'}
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

                  {failedChecks >= 1 && (
                    <button
                      type="button"
                      onClick={() => setConfirmStep(true)}
                      className="w-full text-center text-[12px] font-bold text-[#38bdf8] hover:text-cyan-200 underline underline-offset-2 pt-1 cursor-pointer"
                    >
                      {lang === 'km'
                        ? `បានបង់លុយរួចហើយ? ចុចផ្ញើវិក្កយបត្រចូលឆាត ${MESSENGER_PAGE_NAME} ភ្លាម`
                        : `Already paid? Tap to send receipt straight to ${MESSENGER_PAGE_NAME}`}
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
