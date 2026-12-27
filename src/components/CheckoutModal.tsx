import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  MessageCircle,
  MousePointerClick,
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
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [checkingBakong, setCheckingBakong] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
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
    setCopiedField(null);
    setCheckingBakong(false);
    setVerifyNotice(null);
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
    (order: OrderRecord, paidInfo: VerifiedPaymentInfo) =>
      [
        '✅ PAID (Verified by Bakong)',
        `Order: ${order.id}`,
        `Item: ${order.title}`,
        `Account: ${order.accountInfo}`,
        `Amount: ${formatUsd(order.totalUsd)} (${formatKhr(order.totalUsd, ownerQr.khrRate)})`,
        paidInfo.txHash ? `Bakong Ref: ${paidInfo.txHash.slice(0, 18)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    [ownerQr.khrRate]
  );

  const buildMessengerHref = useCallback(
    (order: OrderRecord, paidInfo: VerifiedPaymentInfo) => {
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
          bakongStatus?: number;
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
          setVerifyNotice(
            lang === 'km'
              ? 'ប្រព័ន្ធពិនិត្យលុយចូលអូតូមិនទាន់បើកដំណើរការទេ។ សូមព្យាយាមម្តងទៀតពេលក្រោយ។'
              : 'Automatic payment verification is currently offline. Please try again later.'
          );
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
              ? `បង់ប្រាក់ជោគជ័យ! ចុចប៊ូតុងពណ៌ខៀវផ្ញើវិក្កយបត្រចូលឆាត ${MESSENGER_PAGE_NAME} ✅`
              : `Payment verified! Tap the blue button to open ${MESSENGER_PAGE_NAME} chat ✅`
          );
          return;
        }

        if (data.tokenInvalid) {
          autoPollStoppedRef.current = true;
          setVerifyNotice(
            lang === 'km'
              ? 'ប្រព័ន្ធពិនិត្យលុយចូលកំពុងបច្ចុប្បន្នភាព។ សូមរង់ចាំបន្តិច ហើយព្យាយាមម្តងទៀត។'
              : 'Payment verification is updating. Please wait a moment and try again.'
          );
          if (!silent) {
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
            const codeHint =
              typeof data.bakongStatus === 'number' && data.bakongStatus > 0
                ? ` (${data.bakongStatus})`
                : data.bakongStatus === 0
                  ? ' (NET)'
                  : '';
            setVerifyNotice(
              lang === 'km'
                ? `ប្រព័ន្ធធនាគារ Bakong កំពុងដាច់/ជួសជុលបណ្ដោះអាសន្ន${codeHint}។ សូមរង់ចាំបន្តិច ហើយចុចពិនិត្យលុយចូលម្តងទៀត។`
                : `Bakong verification server is temporarily unavailable${codeHint}. Please wait a moment and check again.`
            );
          }
          return;
        }

        if (!silent) {
          setCooldownSec(4);
          setVerifyNotice(
            lang === 'km'
              ? 'មិនទាន់ឃើញលុយចូលទេ! សូមស្កេនបង់ប្រាក់តាម KHQR ខាងលើសិន ពេលលុយចូលវិក្កយបត្រ និងប៊ូតុងចូលផេកនឹងលោតឡើង Auto ភ្លាមៗ។'
              : 'Payment not received yet! Please scan and pay the KHQR above first — your receipt and chat button will unlock automatically once paid.'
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
          setVerifyNotice(
            lang === 'km'
              ? 'មិនអាចភ្ជាប់ទៅប្រព័ន្ធពិនិត្យបានទេ។ សូមពិនិត្យអ៊ីនធឺណិត ហើយចុចពិនិត្យម្តងទៀត។'
              : 'Could not reach verification server. Please check your connection and retry.'
          );
        }
      } finally {
        inFlightCheckRef.current = false;
        if (!silent) {
          setCheckingBakong(false);
        }
      }
    },
    [
      buildMessengerHref,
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

  // Instant Bakong auto-detection:
  // 1) Immediately checks whenever customer returns from ABA / Bakong app (visibilitychange / pageshow / focus)
  //    plus a second check 4.3s later (clears server 3.5s cooldown) in case mobile data or Bakong indexing took a moment
  // 2) Gently polls every 4.5s (up to 35 checks ≈ 2.6 min) while KHQR is visible so receipt pops up automatically
  useEffect(() => {
    if (!checkout || confirmedOrder || !dynamicQrPayload) return;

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
      }, 600);
      returnTimer2 = setTimeout(() => {
        void runBakongCheck(true);
      }, 4300);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        scheduleReturnCheck(1200);
      }
    };

    const onWindowReturn = () => {
      if (document.visibilityState === 'visible') {
        scheduleReturnCheck(1200);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onWindowReturn);
    window.addEventListener('pageshow', onWindowReturn);
    const interval = setInterval(triggerSilentCheck, 4_500);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowReturn);
      window.removeEventListener('pageshow', onWindowReturn);
      clearInterval(interval);
      if (returnTimer1) clearTimeout(returnTimer1);
      if (returnTimer2) clearTimeout(returnTimer2);
    };
  }, [checkout, confirmedOrder, dynamicQrPayload, runBakongCheck]);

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

  /**
   * Manual verification button action — triggers Bakong verification immediately.
   * Never unlocks Messenger chat unless Bakong confirms real payment.
   */
  const handleVerifyPayment = async () => {
    if (checkingBakong || cooldownSec > 0) return;

    if (!dynamicQrPayload) {
      setVerifyNotice(
        lang === 'km'
          ? 'កំពុងរៀបចំកូដ KHQR សូមរង់ចាំបន្តិច...'
          : 'Preparing dynamic KHQR, please wait a moment...'
      );
      return;
    }

    await runBakongCheck(false);
  };

  const handleMessengerClick = (order: OrderRecord, paidInfo: VerifiedPaymentInfo) => {
    autoRedirectedOrderRef.current = order.id;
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
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[85dvh] sm:max-h-[90vh] flex flex-col overflow-hidden bg-[#120e22] border border-white/15 rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header (solid & outside scroll container so iOS Safari never overlaps content) */}
        <div className="shrink-0 flex items-center justify-between gap-4 px-5 sm:px-6 py-4 bg-[#120e22] border-b border-white/10">
          <div className="min-w-0">
            <h2 id="checkout-modal-title" className="text-base font-bold text-white truncate">
              {confirmedOrder && verifiedPayment
                ? lang === 'km'
                  ? 'វិក្កយបត្របង់ប្រាក់ជោគជ័យ'
                  : 'Official Paid Receipt'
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
            className="shrink-0 w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {confirmedOrder && verifiedPayment ? (
          /* OFFICIAL GREEN PAID RECEIPT — UNLOCKED ONLY AFTER BAKONG VERIFIES PAYMENT */
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] space-y-5">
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

            <div className="space-y-3 pt-1">
              <div className="rounded-2xl bg-emerald-500/18 border-2 border-emerald-400/75 px-4 py-3.5 text-center space-y-1.5">
                <p className="text-base sm:text-lg font-extrabold text-white leading-[1.65]">
                  {lang === 'km'
                    ? `✅ បង់ប្រាក់ជោគជ័យហើយ!`
                    : `✅ Payment Confirmed!`}
                </p>
                <p className="text-sm sm:text-base font-bold text-emerald-100 leading-[1.75]">
                  {lang === 'km'
                    ? `សូមចុចប៊ូតុងពណ៌ខៀវខាងក្រោមដើម្បីផ្ញើវិក្កយបត្រចូលផេក ${MESSENGER_PAGE_NAME} ក្រុមការងារដាក់ជូនភ្លាម!`
                    : `Tap the big blue button below to open ${MESSENGER_PAGE_NAME} Messenger and send your receipt!`}
                </p>
                <div className="flex items-center justify-center gap-1.5 text-amber-300 font-extrabold text-sm pt-0.5 animate-bounce">
                  <ArrowDown className="w-5 h-5" aria-hidden="true" />
                  <span>{lang === 'km' ? 'ចុចប៊ូតុងខាងក្រោមនេះ!' : 'TAP HERE BELOW!'}</span>
                  <ArrowDown className="w-5 h-5" aria-hidden="true" />
                </div>
              </div>
              <a
                href={buildMessengerHref(confirmedOrder, verifiedPayment)}
                onClick={() => handleMessengerClick(confirmedOrder, verifiedPayment)}
                className="w-full inline-flex items-center justify-center gap-2.5 min-h-14 px-5 py-3.5 rounded-2xl text-base sm:text-lg font-extrabold text-white bg-[#0084FF] hover:bg-[#0070DB] border-2 border-sky-200/80 shadow-[0_0_26px_rgba(0,132,255,0.55)] transition-transform active:scale-[0.98]"
              >
                <MessageCircle className="w-6 h-6 shrink-0" aria-hidden="true" />
                <span className="text-center leading-snug">
                  {lang === 'km'
                    ? `សូមចុចនៅទីនេះបន្តទៀត ${MESSENGER_PAGE_NAME}`
                    : `Tap Here to Continue — ${MESSENGER_PAGE_NAME}`}
                </span>
                <MousePointerClick className="w-5 h-5 shrink-0 text-amber-200" aria-hidden="true" />
              </a>

              <button
                type="button"
                onClick={handleDownloadOfficialReceipt}
                className="w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors cursor-pointer"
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
        ) : (
          /* KHQR SCAN & VERIFY SCREEN — MESSENGER CHAT IS STRICTLY LOCKED UNTIL BAKONG VERIFIES PAID */
          <>
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-5">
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

            <div className="flex items-start gap-2.5 rounded-xl bg-rose-500/14 border border-rose-400/45 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-rose-100 leading-[1.6]">
              <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {lang === 'km'
                  ? 'ប្រព័ន្ធធនាគារ Bakong កំពុងដាច់/ជួសជុលបណ្ដោះអាសន្ន (503)។ សូមរង់ចាំបន្តិចហើយចុចពិនិត្យម្តងទៀត — បើបានផ្ទេរលុយ ABA រួចហើយ សូមផ្ញើរូបស្គ្រីនទៅផេក Eiisa Gaming។'
                  : 'Bakong bank system is temporarily unavailable (503). Please wait a moment and check again — if you already transferred via ABA, send your slip screenshot to Eiisa Gaming.'}
              </span>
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

          </div>

          <div className="shrink-0 px-5 sm:px-6 pt-3.5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] bg-[#120e22] border-t border-white/10 space-y-2.5">
              {verifyNotice && (
                <div className="flex items-start gap-2.5 rounded-xl bg-rose-500/14 border border-rose-400/45 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-rose-100 leading-[1.6]">
                  <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{verifyNotice}</span>
                </div>
              )}

              <p className="text-xs text-amber-300 text-center font-bold leading-snug">
                {lang === 'km'
                  ? 'ស្កេនបង់ប្រាក់រួច វិក្កយបត្រ & ប៊ូតុងចូលផេកនឹងលោតឡើង Auto ភ្លាមៗ!'
                  : 'Once paid, your receipt & chat button will pop up automatically!'}
              </p>
              <button
                type="button"
                disabled={checkingBakong || cooldownSec > 0}
                onClick={handleVerifyPayment}
                className="w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-2xl text-sm sm:text-base font-extrabold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer disabled:opacity-60 shadow-lg shadow-[#ff1e8a]/25"
              >
                {checkingBakong ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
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
                      ? 'ពិនិត្យលុយចូល (ក្រោយបង់ប្រាក់រួច)'
                      : 'Verify Payment (After Paying)'}
                  </span>
                )}
              </button>
          </div>
          </>
        )}
      </div>
    </div>
  );
}
