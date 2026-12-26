import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Gem,
  Globe,
  History,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  UserCheck,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  ADMIN_EMAIL,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import { BackgroundMusicPlayer } from './components/BackgroundMusicPlayer';
import type { PendingCheckout } from './components/CheckoutModal';
import { Navbar } from './components/Navbar';
import { SafeImage } from './components/SafeImage';
import { ShopCatalog } from './components/ShopCatalog';
import { SnowfallOverlay } from './components/SnowfallOverlay';
import {
  ActiveTab,
  CartItem,
  DEFAULT_OWNER_QR,
  DiamondPackage,
  formatKhr,
  formatUsd,
  GameId,
  GAMES,
  generateMockNickname,
  Lang,
  ONLINE_PRODUCTS,
  OrderRecord,
  OrderStatus,
  OwnerQrConfig,
  PAYMENT_METHODS,
  PaymentMethodId,
  ShopProduct,
} from './data/storeData';
import santaClausImg from './assets/images/snowman_icy_cute_opt.jpg';
import userFreefireIcon from './assets/images/user_freefire_icon.webp';
import userMlbbIcon from './assets/images/user_mlbb_icon.webp';
import userRobloxIcon from './assets/images/user_roblox_icon.jpg';
import userCapcutIcon from './assets/images/user_capcut_icon.jpg';
import userHaydayIcon from './assets/images/user_hayday_icon.jpg';
import userHeroBanner from './assets/images/user_hero_banner.jpg';

const AdminPanelModal = lazy(() =>
  import('./components/AdminPanelModal').then((m) => ({ default: m.AdminPanelModal }))
);
const CheckoutModal = lazy(() =>
  import('./components/CheckoutModal').then((m) => ({ default: m.CheckoutModal }))
);
const OrderHistoryModal = lazy(() =>
  import('./components/OrderHistoryModal').then((m) => ({ default: m.OrderHistoryModal }))
);

interface ToastItem {
  id: number;
  message: string;
}

const DEFAULT_PACKAGES_BY_GAME: Record<GameId, DiamondPackage[]> = {
  freefire: GAMES.freefire.packages,
  mlbb: GAMES.mlbb.packages,
  roblox: GAMES.roblox.packages,
  capcut: GAMES.capcut.packages,
  hayday: GAMES.hayday.packages,
};

const EMPTY_PACKAGES_BY_GAME: Record<GameId, DiamondPackage[]> = {
  freefire: [],
  mlbb: [],
  roblox: [],
  capcut: [],
  hayday: [],
};

const CATALOG_CACHE_KEY = 'nz_live_catalog_v1';

interface CachedCatalog {
  storeConfig?: OwnerQrConfig;
  packagesByGame: Record<GameId, DiamondPackage[]>;
  shopProducts?: ShopProduct[];
  savedAt: number;
}

const VALID_GAME_IDS: GameId[] = ['freefire', 'mlbb', 'roblox', 'capcut', 'hayday'];

function readCachedCatalog(): CachedCatalog | null {
  try {
    const raw = localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCatalog>;
    if (!parsed || typeof parsed !== 'object' || !parsed.packagesByGame) return null;
    const pkgs = parsed.packagesByGame;
    const hasAnyPackage = VALID_GAME_IDS.some(
      (gId) => Array.isArray(pkgs[gId]) && pkgs[gId].length > 0
    );
    if (!hasAnyPackage) return null;
    return {
      storeConfig: parsed.storeConfig,
      packagesByGame: {
        freefire: Array.isArray(pkgs.freefire) ? pkgs.freefire : [],
        mlbb: Array.isArray(pkgs.mlbb) ? pkgs.mlbb : [],
        roblox: Array.isArray(pkgs.roblox) ? pkgs.roblox : [],
        capcut: Array.isArray(pkgs.capcut) ? pkgs.capcut : [],
        hayday: Array.isArray(pkgs.hayday) ? pkgs.hayday : [],
      },
      shopProducts: Array.isArray(parsed.shopProducts) ? parsed.shopProducts : undefined,
      savedAt: Number(parsed.savedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

function writeCachedCatalog(data: CachedCatalog): void {
  try {
    const safeStoreConfig = data.storeConfig
      ? {
          ...data.storeConfig,
          qrImageDataUrl:
            data.storeConfig.qrImageDataUrl && data.storeConfig.qrImageDataUrl.length < 40000
              ? data.storeConfig.qrImageDataUrl
              : null,
        }
      : undefined;
    localStorage.setItem(
      CATALOG_CACHE_KEY,
      JSON.stringify({
        storeConfig: safeStoreConfig,
        packagesByGame: data.packagesByGame,
        shopProducts: data.shopProducts,
        savedAt: data.savedAt,
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

export default function App() {
  const [lang, setLang] = useState<Lang>('km');
  const [activeTab, setActiveTab] = useState<ActiveTab>('freefire');
  const activeTabRef = useRef<ActiveTab>('freefire');
  activeTabRef.current = activeTab;

  // Auth state
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  // Instant cache hydration from the last verified live Firestore snapshot (never old hardcoded defaults)
  const [initialCache] = useState<CachedCatalog | null>(() => readCachedCatalog());
  const [storeConfig, setStoreConfig] = useState<OwnerQrConfig>(
    () => initialCache?.storeConfig || DEFAULT_OWNER_QR
  );
  const [packagesByGame, setPackagesByGame] = useState<Record<GameId, DiamondPackage[]>>(
    () => initialCache?.packagesByGame || EMPTY_PACKAGES_BY_GAME
  );
  const [shopProducts, setShopProducts] = useState<ShopProduct[]>(
    () => initialCache?.shopProducts || ONLINE_PRODUCTS
  );
  // Checkout stays locked until live Firestore prices are confirmed on this visit
  const [pricesVerified, setPricesVerified] = useState(false);
  const [pricesLoading, setPricesLoading] = useState(true);
  const [pricesError, setPricesError] = useState(false);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [guestOrders, setGuestOrders] = useState<OrderRecord[]>(() => {
    try {
      const saved = localStorage.getItem('nz_guest_orders_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.slice(0, 25);
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });

  // Top-up form state
  const [playerId, setPlayerId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [serverRegion, setServerRegion] = useState('SG / KH');
  const [verifiedName, setVerifiedName] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [selectedPackageId, setSelectedPackageId] = useState<string>(
    () =>
      initialCache?.packagesByGame?.freefire?.[2]?.id ||
      initialCache?.packagesByGame?.freefire?.[0]?.id ||
      ''
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodId>('aba');

  // Online shop cart state
  const [cart, setCart] = useState<CartItem[]>([]);

  // Modals & Toasts
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminGateOpen, setAdminGateOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<PendingCheckout | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const footerTapRef = useRef<{ count: number; lastTap: number }>({ count: 0, lastTap: 0 });
  const storeConfigRef = useRef<OwnerQrConfig>(storeConfig);
  storeConfigRef.current = storeConfig;
  const shopProductsRef = useRef<ShopProduct[]>(shopProducts);
  shopProductsRef.current = shopProducts;

  const pushToast = useCallback((message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  // Load public catalog & store config from Firestore independently so live prices unlock immediately
  const loadPublicCatalog = useCallback(async () => {
    setPricesLoading(true);
    setPricesError(false);

    const packagesTask = getDocs(query(collection(db, 'packages'), limit(100)))
      .then((pkgSnap) => {
        let nextPackages: Record<GameId, DiamondPackage[]> = DEFAULT_PACKAGES_BY_GAME;

        if (!pkgSnap.empty) {
          const grouped: Record<GameId, (DiamondPackage & { sortOrder: number })[]> = {
            freefire: [],
            mlbb: [],
            roblox: [],
            capcut: [],
            hayday: [],
          };
          pkgSnap.docs.forEach((docSnap) => {
            const d = docSnap.data();
            const gId = d.gameId as GameId;
            if (
              gId !== 'freefire' &&
              gId !== 'mlbb' &&
              gId !== 'roblox' &&
              gId !== 'capcut' &&
              gId !== 'hayday'
            )
              return;
            if (d.active === false) return;
            grouped[gId].push({
              id: docSnap.id,
              title: String(d.title || ''),
              bonus: d.bonus ? String(d.bonus) : undefined,
              priceUsd: Number(d.priceUsd || 0),
              tag:
                gId === 'roblox'
                  ? { km: 'កញ្ចប់លក់ដាច់ខ្លាំង', en: 'Best Seller' }
                  : d.tagKm || d.tagEn
                    ? {
                        km:
                          String(d.tagKm || d.tagEn).trim() === 'ពេញនិយម'
                            ? 'កញ្ចប់លក់ដាច់ខ្លាំង'
                            : String(d.tagKm || d.tagEn),
                        en:
                          String(d.tagEn || d.tagKm).trim() === 'Popular'
                            ? 'Best Seller'
                            : String(d.tagEn || d.tagKm),
                      }
                    : undefined,
              active: d.active !== false,
              sortOrder: Number(d.sortOrder ?? 999),
            });
          });

          nextPackages = {
            freefire:
              grouped.freefire.length > 0
                ? grouped.freefire.sort((a, b) => a.sortOrder - b.sortOrder)
                : GAMES.freefire.packages,
            mlbb:
              grouped.mlbb.length > 0
                ? grouped.mlbb.sort((a, b) => a.sortOrder - b.sortOrder)
                : GAMES.mlbb.packages,
            roblox:
              grouped.roblox.length > 0
                ? grouped.roblox.sort((a, b) => a.sortOrder - b.sortOrder)
                : GAMES.roblox.packages,
            capcut:
              grouped.capcut.length > 0
                ? grouped.capcut.sort((a, b) => a.sortOrder - b.sortOrder)
                : GAMES.capcut.packages,
            hayday:
              grouped.hayday.length > 0
                ? grouped.hayday.sort((a, b) => a.sortOrder - b.sortOrder)
                : GAMES.hayday.packages,
          };
        }

        setPackagesByGame(nextPackages);
        const currentTab = activeTabRef.current;
        const gId: GameId = currentTab === 'shop' ? 'freefire' : currentTab;
        const liveList = nextPackages[gId];
        if (liveList.length > 0) {
          setSelectedPackageId((prevId) =>
            liveList.some((p) => p.id === prevId)
              ? prevId
              : liveList[2]?.id || liveList[0]?.id || ''
          );
        }

        writeCachedCatalog({
          storeConfig: storeConfigRef.current,
          packagesByGame: nextPackages,
          shopProducts: shopProductsRef.current,
          savedAt: Date.now(),
        });

        setPricesVerified(true);
        setPricesError(false);
        setPricesLoading(false);

        // Warm up CheckoutModal chunk in background so tapping Pay opens instantly
        window.setTimeout(() => {
          void import('./components/CheckoutModal');
        }, 1000);
        return nextPackages;
      })
      .catch((err) => {
        console.warn('Could not load live packages:', err);
        setPricesVerified(false);
        setPricesError(true);
        setPricesLoading(false);
        return null;
      });

    const configTask = getDoc(doc(db, 'storeConfig', 'public'))
      .then((cfgSnap) => {
        if (!cfgSnap.exists()) return null;
        const d = cfgSnap.data();
        const rawPhone = d.phone !== undefined ? String(d.phone).trim() : DEFAULT_OWNER_QR.phone;
        const resolvedPhone = rawPhone === '012 998 450' ? DEFAULT_OWNER_QR.phone : rawPhone;
        const nextStoreConfig: OwnerQrConfig = {
          storeName: String(d.storeName || DEFAULT_OWNER_QR.storeName),
          bankName: String(d.bankName || DEFAULT_OWNER_QR.bankName),
          accountName: String(d.accountName || DEFAULT_OWNER_QR.accountName),
          accountNumber: String(d.accountNumber || DEFAULT_OWNER_QR.accountNumber),
          telegram: d.telegram !== undefined ? String(d.telegram) : DEFAULT_OWNER_QR.telegram,
          phone: resolvedPhone,
          khrRate: Number(d.khrRate) || 4100,
          qrImageDataUrl: d.qrImageUrl ? String(d.qrImageUrl) : null,
          khqrPayload: d.khqrPayload ? String(d.khqrPayload) : '',
          khrAccountNumber: d.khrAccountNumber
            ? String(d.khrAccountNumber)
            : DEFAULT_OWNER_QR.khrAccountNumber,
          khrKhqrPayload: d.khrKhqrPayload
            ? String(d.khrKhqrPayload)
            : DEFAULT_OWNER_QR.khrKhqrPayload,
        };
        setStoreConfig(nextStoreConfig);
        return nextStoreConfig;
      })
      .catch((err) => {
        console.warn('Could not load storeConfig/public:', err);
        return null;
      });

    // Non-blocking background refresh for Online Shop products
    void getDocs(query(collection(db, 'products'), limit(50)))
      .then((prodSnap) => {
        if (prodSnap.empty) return;
        const loadedProducts = prodSnap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              name: { km: String(d.nameKm || ''), en: String(d.nameEn || '') },
              category: { km: String(d.categoryKm || ''), en: String(d.categoryEn || '') },
              description: {
                km: String(d.descriptionKm || ''),
                en: String(d.descriptionEn || ''),
              },
              priceUsd: Number(d.priceUsd || 0),
              stockText: { km: String(d.stockTextKm || ''), en: String(d.stockTextEn || '') },
              iconKey: (d.iconKey as ShopProduct['iconKey']) || 'cooler',
              sortOrder: Number(d.sortOrder ?? 999),
              active: d.active !== false,
            };
          })
          .filter((p) => p.active)
          .sort((a, b) => a.sortOrder - b.sortOrder);
        if (loadedProducts.length > 0) {
          setShopProducts(loadedProducts);
        }
      })
      .catch((err) => {
        console.warn('Could not load products:', err);
      });

    const [loadedPkgs, loadedCfg] = await Promise.all([packagesTask, configTask]);
    if (loadedPkgs && loadedCfg) {
      writeCachedCatalog({
        storeConfig: loadedCfg,
        packagesByGame: loadedPkgs,
        shopProducts: shopProductsRef.current,
        savedAt: Date.now(),
      });
    }
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (nextUser && nextUser.emailVerified) {
        if (nextUser.email === ADMIN_EMAIL) {
          setIsAdmin(true);
        } else {
          try {
            const adminDoc = await getDoc(doc(db, 'admins', nextUser.uid));
            setIsAdmin(adminDoc.exists());
          } catch {
            setIsAdmin(false);
          }
        }
      } else {
        setIsAdmin(false);
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Initial public catalog load
  useEffect(() => {
    loadPublicCatalog();
  }, [loadPublicCatalog]);

  // Live customer orders listener (only when authenticated)
  const uid = user?.uid;
  useEffect(() => {
    if (!authReady || !uid) {
      setOrders([]);
      return;
    }
    const path = 'orders';
    const q = query(
      collection(db, path),
      where('customerUid', '==', uid),
      limit(30)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const mapped = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            const ts = d.createdAt?.toDate ? d.createdAt.toDate() : new Date();
            return {
              createdMs: ts.getTime(),
              record: {
                id: docSnap.id,
                orderCode: String(d.orderCode || docSnap.id),
                customerUid: String(d.customerUid || ''),
                customerEmail: String(d.customerEmail || ''),
                customerContact: String(d.customerContact || ''),
                createdAt: ts.toLocaleString(lang === 'km' ? 'km-KH' : 'en-US', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
                type: d.orderType === 'shop' ? 'shop' : 'topup',
                title: String(d.title || ''),
                subtitle: String(d.subtitle || ''),
                accountInfo: String(d.accountInfo || ''),
                paymentMethod: d.paymentMethod || 'khqr',
                totalUsd: Number(d.totalUsd || 0),
                status: (d.status as OrderStatus) || 'pending',
                hasSlip: Boolean(d.hasSlip),
                adminNote: String(d.adminNote || ''),
              } as OrderRecord,
            };
          })
          .sort((a, b) => b.createdMs - a.createdMs)
          .map((item) => item.record);
        setOrders(mapped);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, path);
      }
    );
    return unsub;
  }, [authReady, uid, lang]);

  useEffect(() => {
    document.title = `${storeConfig.storeName} | ហាងលក់ពេជ្រហ្គេមអនឡាញ Free Fire, Mobile Legends & Roblox`;
  }, [storeConfig.storeName]);

  const clearAdminHash = useCallback(() => {
    if (window.location.hash === '#admin') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  // Discreet owner-only access via #admin URL hash
  useEffect(() => {
    if (!authReady) return;
    const checkHash = () => {
      if (window.location.hash === '#admin') {
        if (isAdmin) {
          setAdminGateOpen(false);
          setAdminOpen(true);
          clearAdminHash();
        } else {
          setAdminGateOpen(true);
        }
      }
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);
    return () => window.removeEventListener('hashchange', checkHash);
  }, [authReady, isAdmin, clearAdminHash]);

  const handleGoogleSignIn = async () => {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      let hasAdminAccess =
        Boolean(result.user.emailVerified) && result.user.email === ADMIN_EMAIL;

      if (!hasAdminAccess && result.user.emailVerified) {
        try {
          const adminDoc = await getDoc(doc(db, 'admins', result.user.uid));
          hasAdminAccess = adminDoc.exists();
        } catch {
          hasAdminAccess = false;
        }
      }

      if (hasAdminAccess) {
        setIsAdmin(true);
        setAdminGateOpen(false);
        setAdminOpen(true);
        clearAdminHash();
        pushToast(
          lang === 'km'
            ? 'បានចូលជាម្ចាស់ហាង (Admin) រួចរាល់!'
            : 'Signed in as Store Admin!'
        );
      } else {
        await signOut(auth);
        setIsAdmin(false);
        pushToast(
          lang === 'km'
            ? 'គណនីនេះមិនមែនជាម្ចាស់ហាងទេ។ មានតែម្ចាស់ហាងប៉ុណ្ណោះដែលអាចចូលបាន។'
            : 'Access restricted to the store owner only.'
        );
      }
    } catch {
      pushToast(
        lang === 'km'
          ? 'ការចូលគណនីត្រូវបានបោះបង់ ឬរងការរារាំង Popup។'
          : 'Sign-in was cancelled or blocked.'
      );
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAdminOpen(false);
    setAdminGateOpen(false);
    pushToast(lang === 'km' ? 'បានចាកចេញពីគណនី' : 'Signed out');
  };

  const handleNavbarPrimaryAction = () => {
    if (isAdmin) {
      setAdminOpen(true);
    }
  };

  // Discreet 3-tap trigger on Footer copyright for store owner
  const handleSecretFooterTap = () => {
    const now = Date.now();
    if (now - footerTapRef.current.lastTap > 1800) {
      footerTapRef.current.count = 1;
    } else {
      footerTapRef.current.count += 1;
    }
    footerTapRef.current.lastTap = now;

    if (footerTapRef.current.count >= 3) {
      footerTapRef.current.count = 0;
      if (isAdmin) {
        setAdminOpen(true);
      } else {
        handleGoogleSignIn();
      }
    }
  };

  const currentGameId: GameId = activeTab === 'shop' ? 'freefire' : activeTab;
  const currentGame = GAMES[currentGameId];
  const currentPackages = packagesByGame[currentGameId];
  const selectedPackage: DiamondPackage | undefined =
    currentPackages.find((p) => p.id === selectedPackageId) || currentPackages[0];
  const isCheckoutLocked = !pricesVerified || !selectedPackage;

  const handleSelectTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    setAccountError(null);
    setVerifiedName(null);
    if (tab !== 'shop') {
      const nextPkgs = packagesByGame[tab];
      setSelectedPackageId(nextPkgs[2]?.id || nextPkgs[0]?.id || '');
      setPlayerId('');
      setZoneId('');
    }
  };

  const handleVerifyAccount = () => {
    const trimmed = playerId.trim();
    if (!trimmed) {
      setAccountError(
        lang === 'km'
          ? 'សូមបញ្ចូល Player ID ឬឈ្មោះគណនីជាមុនសិន។'
          : 'Please enter your Player ID or username first.'
      );
      setVerifiedName(null);
      return;
    }

    if (!currentGame.isUsername && !/^\d{5,14}$/.test(trimmed)) {
      setAccountError(
        lang === 'km'
          ? 'លេខ UID ត្រូវតែជាលេខចន្លោះពី ៥ ដល់ ១៤ ខ្ទង់។'
          : 'Player ID must be 5 to 14 digits.'
      );
      setVerifiedName(null);
      return;
    }

    if (currentGame.requiresZone && !/^\d{3,6}$/.test(zoneId.trim())) {
      setAccountError(
        lang === 'km'
          ? 'សូមបញ្ចូលលេខ Zone ID (៣ ដល់ ៦ ខ្ទង់) សម្រាប់ Mobile Legends។'
          : 'Please enter a valid 3–6 digit Zone ID for Mobile Legends.'
      );
      setVerifiedName(null);
      return;
    }

    const nick = generateMockNickname(currentGameId, trimmed);
    setVerifiedName(nick);
    setAccountError(null);
    pushToast(lang === 'km' ? `រកឃើញគណនី៖ ${nick}` : `Account verified: ${nick}`);
  };

  const handleProceedTopupCheckout = () => {
    if (!pricesVerified || !selectedPackage) {
      pushToast(
        lang === 'km'
          ? 'សូមរង់ចាំបន្តិច! កំពុងទាញយកតម្លៃពេជ្រថ្មីបំផុត...'
          : 'Please wait while we load the latest live prices...'
      );
      return;
    }
    const trimmed = playerId.trim();
    if (!trimmed) {
      setAccountError(
        lang === 'km'
          ? 'សូមបញ្ចូលលេខ ID គណនីហ្គេមមុនពេលទូទាត់ប្រាក់។'
          : 'Please enter your game account ID before checkout.'
      );
      return;
    }
    if (!currentGame.isUsername && !/^\d{5,14}$/.test(trimmed)) {
      setAccountError(
        lang === 'km'
          ? 'លេខ UID មិនត្រឹមត្រូវទេ (ត្រូវមាន ៥–១៤ ខ្ទង់)។'
          : 'Invalid Player UID (must be 5–14 digits).'
      );
      return;
    }
    if (currentGame.requiresZone && !/^\d{3,6}$/.test(zoneId.trim())) {
      setAccountError(
        lang === 'km' ? 'សូមបញ្ចូល Zone ID ឱ្យបានត្រឹមត្រូវ។' : 'Please enter a valid Zone ID.'
      );
      return;
    }

    const accountLabel = currentGame.requiresZone
      ? `${trimmed} (${zoneId.trim()})${verifiedName ? ` · ${verifiedName}` : ''}`
      : `${trimmed}${verifiedName ? ` · ${verifiedName}` : ''}`;

    const orderNum = `NZ-${Math.floor(100000 + Math.random() * 900000)}`;
    setAccountError(null);
    setPendingCheckout({
      orderId: orderNum,
      type: 'topup',
      title: `${currentGame.name} · ${selectedPackage.title}`,
      subtitle: selectedPackage.bonus
        ? `${currentGame.currencyName[lang]} (${selectedPackage.bonus})`
        : currentGame.currencyName[lang],
      accountInfo: accountLabel,
      customerContact: '',
      paymentMethod,
      totalUsd: selectedPackage.priceUsd,
    });
  };

  const handleAddToCart = (product: ShopProduct) => {
    setCart((prev) => {
      const exists = prev.find((c) => c.product.id === product.id);
      if (exists) {
        return prev.map((c) =>
          c.product.id === product.id ? { ...c, quantity: c.quantity + 1 } : c
        );
      }
      return [...prev, { product, quantity: 1 }];
    });
    pushToast(
      lang === 'km'
        ? `បានបន្ថែម "${product.name.km}" ចូលកន្ត្រក`
        : `Added "${product.name.en}" to cart`
    );
  };

  const handleUpdateQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) =>
          item.product.id === productId
            ? { ...item, quantity: item.quantity + delta }
            : item
        )
        .filter((item) => item.quantity > 0)
    );
  };

  const handleRemoveItem = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const handleCheckoutCart = () => {
    if (cart.length === 0) return;
    const subtotal = cart.reduce((sum, item) => sum + item.product.priceUsd * item.quantity, 0);
    const shipping = subtotal >= 20 ? 0 : 1.5;
    const itemCount = cart.reduce((sum, item) => sum + item.quantity, 0);
    const orderNum = `NZ-SHP-${Math.floor(10000 + Math.random() * 90000)}`;

    setPendingCheckout({
      orderId: orderNum,
      type: 'shop',
      title:
        cart.length === 1
          ? cart[0].product.name[lang]
          : lang === 'km'
            ? `ទំនិញអនឡាញ (${itemCount} មុខ)`
            : `Online Store Order (${itemCount} items)`,
      subtitle:
        shipping === 0
          ? lang === 'km'
            ? 'ដឹកជញ្ជូនឥតគិតថ្លៃ'
            : 'Free delivery included'
          : lang === 'km'
            ? 'រួមបញ្ចូលថ្លៃដឹកជញ្ជូន $1.50'
            : 'Includes $1.50 delivery',
      accountInfo: user?.email || storeConfig.phone,
      customerContact: '',
      paymentMethod,
      totalUsd: subtotal + shipping,
    });
  };

  const handleOrderCreated = useCallback(
    (order: OrderRecord, silent: boolean = false) => {
      if (!silent && order.type === 'shop') {
        setCart([]);
      }
      if (order.customerUid === 'guest') {
        setGuestOrders((prev) => {
          const next = [order, ...prev.filter((item) => item.id !== order.id)].slice(0, 25);
          try {
            localStorage.setItem('nz_guest_orders_v1', JSON.stringify(next));
          } catch {
            // ignore storage quota errors
          }
          return next;
        });
      }
      if (!silent) {
        pushToast(
          lang === 'km' ? `ផ្ញើការបញ្ជាទិញជោគជ័យ (${order.id})` : `Order submitted (${order.id})`
        );
      }
    },
    [lang, pushToast]
  );

  const cartItemCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <div id="top" className="min-h-screen flex flex-col relative">
      {/* Gentle Creamy-Winter Falling Snow Overlay */}
      <SnowfallOverlay />

      {/* Toast Notifications */}
      <div
        aria-live="polite"
        className="fixed top-20 right-4 z-50 flex flex-col gap-2 max-w-xs w-full pointer-events-none"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl bg-[#18122b] border border-[#22d3ee]/40 text-sm font-medium text-white shadow-xl"
          >
            <CheckCircle2 className="w-4 h-4 text-[#22d3ee] shrink-0" aria-hidden="true" />
            <span>{toast.message}</span>
          </div>
        ))}
      </div>

      {/* Strict 3-zone Top Navigation Bar */}
      <Navbar
        storeName={storeConfig.storeName}
        activeTab={activeTab}
        lang={lang}
        isAdmin={isAdmin}
        onSelectTab={handleSelectTab}
        onPrimaryAction={handleNavbarPrimaryAction}
      />

      <main className="flex-1">
        {/* Storefront Hero Section */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-8 space-y-6">
          {/* Sub-header Utility Strip */}
          <div className="space-y-3">
            <div className="store-marquee-wrap w-full rounded-xl bg-[#120e22]/90 border border-white/10 py-2.5 px-2">
              <div className="store-marquee-track">
                {[0, 1].map((dupIdx) => (
                  <span
                    key={dupIdx}
                    aria-hidden={dupIdx === 1}
                    className="inline-flex items-center whitespace-nowrap pr-14 text-xs sm:text-sm font-medium text-cyan-100"
                  >
                    {lang === 'km'
                      ? 'ហាងលក់ពេជ្រហ្គេមបើកលក់ចាប់ពីម៉ោង 9 ព្រឹក ដល់ម៉ោង 11 យប់ ដាក់ដោយក្រុមការងារ ធានាជូនសុវត្ថិភាព មានបញ្ហាដោះស្រាយជូន បញ្ចូលរហ័ស តម្លៃសមរម្យ · ទូទាត់ KHQR ផ្ទាល់ · បន្ទាប់ពីទូទាត់រួច Bot នឹងនាំអ្នកទៅ Telegram ក្រុមការងារផ្ទាល់ គ្រាន់ដល់ Telegram ចុច Send ទៅក្រុមការងារនឹងធ្វើការដាក់ជូន រួចរាល់នឹងចេញ ✅✅✅ បញ្ជាក់ថាបានដាក់ជូនរួចរាល់'
                      : 'Open daily 9:00 AM – 11:00 PM · Handled by our team with guaranteed safety & issue support · Fast top-up at fair prices · Direct KHQR Payment · After paying, our Bot directs you to our Telegram team — just tap Send and we will top up your order, marked ✅✅✅ once completed'}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setAdminOpen(true)}
                  className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg bg-[#22d3ee]/15 hover:bg-[#22d3ee]/25 border border-[#22d3ee]/40 text-xs font-semibold text-[#22d3ee] cursor-pointer whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{lang === 'km' ? 'កែតម្លៃ & គ្រប់គ្រង' : 'Edit Prices & Orders'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setLang((prev) => (prev === 'km' ? 'en' : 'km'))}
                className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5 text-[#22d3ee]" aria-hidden="true" />
                <span>{lang === 'km' ? 'English' : 'ភាសាខ្មែរ'}</span>
              </button>

              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  <History className="w-3.5 h-3.5 text-[#ff5ca8]" aria-hidden="true" />
                  <span>
                    {lang === 'km' ? 'ប្រវត្តិបញ្ជាទិញ' : 'My Orders'} ({(user ? orders : guestOrders).length})
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => handleSelectTab('shop')}
                className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer whitespace-nowrap"
              >
                <ShoppingBag className="w-3.5 h-3.5 text-[#22d3ee]" aria-hidden="true" />
                <span>
                  {lang === 'km' ? 'កន្ត្រក' : 'Cart'} ({cartItemCount})
                </span>
              </button>

              {user && (
                <button
                  type="button"
                  onClick={handleSignOut}
                  aria-label="Sign out"
                  title={user.email || ''}
                  className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-300 cursor-pointer whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{lang === 'km' ? 'ចាកចេញ' : 'Sign Out'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Featured Storefront Banner */}
          <div className="relative rounded-2xl overflow-hidden border border-white/15 bg-[#0b0817] shadow-xl">
            <div className="relative w-full aspect-[16/9] sm:aspect-auto sm:h-[330px] lg:h-[370px] overflow-hidden bg-[#241028]">
              {/* Seamless ambient backdrop for ultra-wide desktop screens */}
              <img
                src={userHeroBanner}
                alt=""
                aria-hidden="true"
                referrerPolicy="no-referrer"
                className="hidden sm:block absolute inset-0 w-full h-full object-cover opacity-55 blur-xl scale-110 pointer-events-none"
              />

              {/* Crisp unobstructed 16:9 salech.store custom winter banner */}
              <SafeImage
                src={userHeroBanner}
                alt={currentGame.bannerAlt}
                fallbackTitle={storeConfig.storeName}
                fetchPriority="high"
                loading="eager"
                decoding="async"
                className="relative z-10 w-full h-full object-cover sm:object-contain"
              />
            </div>

            {/* Sleek high-contrast storefront caption bar below the artwork */}
            <div className="px-4 sm:px-6 py-3.5 sm:py-4 bg-[#100c1f]/95 border-t border-white/10 space-y-2.5">
              <div className="space-y-0.5">
                <p className="text-[11px] sm:text-xs font-semibold text-[#22d3ee] tracking-wide">
                  {activeTab === 'shop'
                    ? lang === 'km'
                      ? `${storeConfig.storeName} · មិនទាន់មានស្តុក`
                      : `${storeConfig.storeName} · Currently Out of Stock`
                    : `${storeConfig.storeName} · ${currentGame.deliveryTime[lang]}`}
                </p>
                <h1 className="text-base sm:text-xl font-extrabold text-white leading-[1.35]">
                  {activeTab === 'shop'
                    ? lang === 'km'
                      ? 'ទំនិញអនឡាញមិនទាន់មានស្តុក'
                      : 'Online Shop Currently Out of Stock'
                    : activeTab === 'roblox' && lang === 'km'
                      ? 'បញ្ចូល Robux Send និងកាត Roblox រហ័ស តម្លៃសមរម្យ'
                      : activeTab === 'capcut'
                        ? lang === 'km'
                          ? 'លក់គណនី CapCut Pro តម្លៃសមរម្យ ធានាជូន 100%'
                          : 'CapCut Pro Premium Accounts · Fast & Guaranteed'
                        : activeTab === 'hayday'
                          ? lang === 'km'
                            ? 'លក់ពេជ្រ និង Item Hay Day តម្លៃសមរម្យ ធានាសុវត្ថិភាព'
                            : 'Hay Day Diamonds & Items · Safe & Fair Prices'
                          : lang === 'km'
                            ? `បញ្ចូល${currentGame.currencyName.km} រហ័ស និងតម្លៃសមរម្យ`
                            : `Instant ${currentGame.currencyName.en} Top-Up`}
                </h1>
              </div>
              {activeTab === 'roblox' && (
                <p className="text-xs sm:text-sm font-semibold text-amber-200 leading-[1.75] bg-amber-500/15 border border-amber-400/35 rounded-xl px-3.5 py-2.5">
                  {lang === 'km'
                    ? '⚠️ បញ្ជាក់៖ អាខោនជាប់ Unchecked អាខោនជាប់ Kid ជាប់ Select ឬ Limit ពេញហើយ មិនអាចដាក់បានទេ សូមអរគុណ 🙏🥰'
                    : '⚠️ Notice: Accounts with Unchecked status, Kid restriction, Select lock, or full Limit cannot receive Robux. Thank you 🙏🥰'}
                </p>
              )}
              {activeTab === 'hayday' && (
                <p className="text-xs sm:text-sm font-semibold text-amber-200 leading-[1.75] bg-amber-500/15 border border-amber-400/35 rounded-xl px-3.5 py-2.5">
                  {lang === 'km'
                    ? '⚠️ បញ្ជាក់៖ ត្រូវការ Login ចូលអាខោនផ្ទាល់ដាក់បង ការដាក់អាចយូរជាងទំនិញផ្សេងៗ 3-10 នាទី តាមការឆ្លើយតបរបស់អ្នក 🙏🥰'
                    : '⚠️ Notice: Direct account login is required for delivery. Processing may take 3–10 mins (longer than other items) depending on your response 🙏🥰'}
                </p>
              )}
            </div>
          </div>

          {/* 6-Card Festive Category Switcher */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 px-1">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-full overflow-hidden ring-2 ring-cyan-200/85 bg-[#141026] shrink-0 shadow-md shadow-cyan-400/35 festive-santa-bob">
                  <img
                    src={santaClausImg}
                    alt="Snowman"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover scale-[1.28]"
                  />
                </div>
                <p className="text-sm sm:text-base font-extrabold text-white truncate drop-shadow-[0_1px_6px_rgba(40,14,36,0.55)]">
                  {lang === 'km'
                    ? 'រីករាយបុណ្យណូអែល · ជ្រើសរើសហ្គេម'
                    : 'Merry Christmas · Choose Your Game'}
                </p>
              </div>
              <span className="text-xs font-semibold text-cyan-100 whitespace-nowrap shrink-0 drop-shadow-[0_1px_6px_rgba(40,14,36,0.55)]">
                {lang === 'km' ? 'បញ្ចុះតម្លៃពិសេស' : 'Holiday Picks'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 sm:gap-5 px-0.5 py-1 overflow-visible">
              {(
                [
                  {
                    id: 'freefire' as ActiveTab,
                    title: 'Free Fire',
                    sub: lang === 'km' ? 'ពេជ្រ & Membership' : 'Diamonds & Pass',
                    avatar: userFreefireIcon,
                    avatarClass:
                      'w-full h-full object-contain scale-[1.06] drop-shadow-[0_4px_12px_rgba(34,211,238,0.35)]',
                  },
                  {
                    id: 'mlbb' as ActiveTab,
                    title: 'Mobile Legends',
                    sub: lang === 'km' ? 'ពេជ្រ & Weekly Pass' : 'Diamonds & WDP',
                    avatar: userMlbbIcon,
                    avatarClass:
                      'w-full h-full object-contain scale-[1.06] drop-shadow-[0_4px_12px_rgba(34,211,238,0.35)]',
                  },
                  {
                    id: 'roblox' as ActiveTab,
                    title: 'Roblox',
                    sub: lang === 'km' ? 'Robux & Gift Card' : 'Robux & Gift Card',
                    avatar: userRobloxIcon,
                    avatarClass: 'w-full h-full object-cover object-center scale-[1.10]',
                  },
                  {
                    id: 'capcut' as ActiveTab,
                    title: 'CapCut Pro',
                    sub: lang === 'km' ? 'គណនី Pro ធានាពេញ' : 'Pro Account',
                    avatar: userCapcutIcon,
                    avatarClass: 'w-full h-full object-cover object-center',
                  },
                  {
                    id: 'hayday' as ActiveTab,
                    title: 'Hay Day',
                    sub: lang === 'km' ? 'ពេជ្រ & Item' : 'Diamonds & Items',
                    avatar: userHaydayIcon,
                    avatarClass: 'w-full h-full object-cover object-center scale-[1.04]',
                  },
                  {
                    id: 'shop' as ActiveTab,
                    title: lang === 'km' ? 'ទំនិញអនឡាញ' : 'Online Shop',
                    sub: lang === 'km' ? 'មិនទាន់មានស្តុក' : 'Out of Stock',
                    avatar: null,
                    avatarClass: '',
                  },
                ] as const
              ).map(({ id, title, sub, avatar, avatarClass }, idx) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleSelectTab(id)}
                    className={`relative overflow-hidden group flex flex-col sm:flex-row items-start sm:items-center gap-3 sm:gap-4 p-4 sm:p-5 min-h-[132px] sm:min-h-[124px] rounded-[22px] text-left border-2 transition-all cursor-pointer festive-card-sway festive-card-sway-${idx} ${
                      active ? 'festive-card-active' : 'festive-card-idle'
                    }`}
                  >
                    {/* Subtle holiday snow sparkle layer */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 festive-snow-dots opacity-55"
                    />

                    {/* Icon + mobile icy Santa row */}
                    <div className="relative z-10 flex items-center justify-between w-full sm:w-auto gap-2">
                      {avatar ? (
                        id === 'capcut' ? (
                          <div className="w-[60px] h-[60px] sm:w-[68px] sm:h-[68px] rounded-[18px] overflow-hidden bg-[#0b1f4d] ring-2 ring-cyan-200/80 shrink-0 shadow-lg shadow-cyan-400/25 transition-transform group-hover:scale-105">
                            <img
                              src={avatar}
                              alt={title}
                              referrerPolicy="no-referrer"
                              className={avatarClass}
                            />
                          </div>
                        ) : id === 'freefire' || id === 'mlbb' ? (
                          <div className="w-[62px] h-[62px] sm:w-[70px] sm:h-[70px] rounded-full shrink-0 flex items-center justify-center transition-transform group-hover:scale-105">
                            <img
                              src={avatar}
                              alt={title}
                              referrerPolicy="no-referrer"
                              className={avatarClass}
                            />
                          </div>
                        ) : (
                          <div className="w-[60px] h-[60px] sm:w-[68px] sm:h-[68px] rounded-full overflow-hidden ring-2 ring-cyan-200/80 bg-[#0b1f4d] shrink-0 shadow-lg shadow-cyan-400/25 transition-transform group-hover:scale-105">
                            <img
                              src={avatar}
                              alt={title}
                              referrerPolicy="no-referrer"
                              className={avatarClass}
                            />
                          </div>
                        )
                      ) : (
                        <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-[18px] bg-gradient-to-br from-[#ff1e8a]/35 to-[#22d3ee]/30 ring-2 ring-white/20 flex items-center justify-center shrink-0 shadow-lg transition-transform group-hover:scale-105">
                          <ShoppingBag className="w-7 h-7 text-[#ff6db3]" aria-hidden="true" />
                        </div>
                      )}

                      {/* Cute icy Snowman sticker (mobile top-right inside card) */}
                      <div
                        className={`sm:hidden w-11 h-11 rounded-full overflow-hidden bg-[#141026] shrink-0 shadow-md shadow-cyan-400/25 festive-santa-bob ${
                          active
                            ? 'ring-2 ring-cyan-200/95 opacity-100 scale-105'
                            : 'ring-1 ring-cyan-300/50 opacity-90'
                        }`}
                      >
                        <img
                          src={santaClausImg}
                          alt=""
                          aria-hidden="true"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover scale-[1.28]"
                        />
                      </div>
                    </div>

                    {/* Title & Subtitle */}
                    <div className="relative z-10 min-w-0 flex-1 pr-0 sm:pr-12">
                      <p className="text-[15px] sm:text-[17px] font-extrabold text-white leading-tight break-words">
                        {title}
                      </p>
                      <p className="text-xs sm:text-[13px] text-slate-300/90 leading-snug mt-1">
                        {sub}
                      </p>
                    </div>

                    {/* Cute icy Snowman sticker (desktop/tablet right side) */}
                    <div
                      className={`hidden sm:block absolute right-3.5 top-1/2 -translate-y-1/2 w-12 h-12 rounded-full overflow-hidden bg-[#141026] shadow-lg shadow-cyan-400/25 transition-transform duration-200 ${
                        active
                          ? 'ring-2 ring-cyan-200/95 opacity-100 scale-105'
                          : 'ring-1 ring-cyan-300/50 opacity-85 group-hover:opacity-100 group-hover:scale-105'
                      }`}
                    >
                      <img
                        src={santaClausImg}
                        alt=""
                        aria-hidden="true"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover scale-[1.28] festive-santa-bob"
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Main Interactive Storefront Workspace */}
        <section
          id="store-workspace"
          className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pb-16 scroll-mt-20"
        >
          {activeTab === 'shop' ? (
            <ShopCatalog
              lang={lang}
              products={shopProducts}
              khrRate={storeConfig.khrRate}
              cart={cart}
              onAddToCart={handleAddToCart}
              onUpdateQty={handleUpdateQty}
              onRemoveItem={handleRemoveItem}
              onCheckoutCart={handleCheckoutCart}
              onGoTopup={() => handleSelectTab('freefire')}
            />
          ) : (
            <div className="grid lg:grid-cols-12 gap-6 items-start">
              {/* Left 8 Columns */}
              <div className="lg:col-span-8 space-y-6">
                {/* Step 01: Account Details */}
                <div className="surface-panel rounded-2xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-white/10">
                    <h2 className="text-base sm:text-lg font-bold text-white">
                      {lang === 'km'
                        ? `01. បញ្ចូលព័ត៌មានគណនី ${currentGame.name}`
                        : `01. Enter ${currentGame.name} Account Details`}
                    </h2>
                    <span
                      className={`text-xs ${
                        currentGame.id === 'hayday' ? 'text-amber-300 font-semibold' : 'text-slate-400'
                      }`}
                    >
                      {currentGame.id === 'hayday'
                        ? lang === 'km'
                          ? 'ត្រូវការ Login អាខោនផ្ទាល់'
                          : 'Direct account login required'
                        : lang === 'km'
                          ? 'មិនត្រូវការលេខសម្ងាត់'
                          : 'No password needed'}
                    </span>
                  </div>

                  <div className="grid sm:grid-cols-12 gap-3.5">
                    <div className={currentGame.requiresZone ? 'sm:col-span-5' : 'sm:col-span-8'}>
                      <label
                        htmlFor="player-id-input"
                        className="block text-xs font-semibold text-slate-300 mb-1.5"
                      >
                        {currentGame.id === 'capcut'
                          ? lang === 'km'
                            ? 'Telegram ឬ Email សម្រាប់ទទួលគណនី'
                            : 'Telegram or Email for Delivery'
                          : currentGame.id === 'hayday'
                            ? lang === 'km'
                              ? 'Supercell ID (Email) ឬ Farm Tag'
                              : 'Supercell ID (Email) or Farm Tag'
                            : currentGame.isUsername
                              ? lang === 'km'
                                ? 'ឈ្មោះគណនី Roblox'
                                : 'Roblox Username'
                              : 'Player UID'}
                      </label>
                      <input
                        id="player-id-input"
                        type="text"
                        value={playerId}
                        onChange={(e) => {
                          setPlayerId(e.target.value);
                          setVerifiedName(null);
                          setAccountError(null);
                        }}
                        placeholder={currentGame.idPlaceholder[lang]}
                        className="w-full min-h-11 px-4 py-2.5 rounded-xl bg-[#090710] border border-white/15 text-sm text-white font-mono-num placeholder:text-slate-500 placeholder:font-sans focus:outline-none focus:border-[#22d3ee]"
                      />
                    </div>

                    {currentGame.requiresZone ? (
                      <div className="sm:col-span-4">
                        <label
                          htmlFor="zone-id-input"
                          className="block text-xs font-semibold text-slate-300 mb-1.5"
                        >
                          Zone ID
                        </label>
                        <input
                          id="zone-id-input"
                          type="text"
                          value={zoneId}
                          onChange={(e) => {
                            setZoneId(e.target.value);
                            setVerifiedName(null);
                            setAccountError(null);
                          }}
                          placeholder={currentGame.zonePlaceholder?.[lang] || 'Zone ID'}
                          className="w-full min-h-11 px-4 py-2.5 rounded-xl bg-[#090710] border border-white/15 text-sm text-white font-mono-num placeholder:text-slate-500 placeholder:font-sans focus:outline-none focus:border-[#22d3ee]"
                        />
                      </div>
                    ) : (
                      <div className="sm:col-span-4">
                        <label
                          htmlFor="server-region"
                          className="block text-xs font-semibold text-slate-300 mb-1.5"
                        >
                          {lang === 'km' ? 'តំបន់ / Server' : 'Region / Server'}
                        </label>
                        <select
                          id="server-region"
                          value={serverRegion}
                          onChange={(e) => setServerRegion(e.target.value)}
                          className="w-full min-h-11 px-3.5 py-2.5 rounded-xl bg-[#090710] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                        >
                          <option value="SG / KH">Singapore / Cambodia</option>
                        </select>
                      </div>
                    )}

                    <div
                      className={
                        currentGame.requiresZone
                          ? 'sm:col-span-3 flex items-end'
                          : 'sm:col-span-12 flex items-center justify-between flex-wrap gap-3 pt-1'
                      }
                    >
                      {!currentGame.requiresZone && (
                        <p className="text-xs text-slate-400 leading-[1.6] max-w-md">
                          {currentGame.helperText[lang]}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={handleVerifyAccount}
                        className="inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2.5 rounded-xl text-sm font-semibold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] transition-colors cursor-pointer whitespace-nowrap w-full sm:w-auto"
                      >
                        <UserCheck className="w-4 h-4" aria-hidden="true" />
                        <span>{lang === 'km' ? 'ពិនិត្យឈ្មោះ' : 'Verify ID'}</span>
                      </button>
                    </div>
                  </div>

                  {currentGame.requiresZone && (
                    <p className="text-xs text-slate-400 leading-[1.6]">
                      {currentGame.helperText[lang]}
                    </p>
                  )}

                  {currentGame.id === 'roblox' && (
                    <p className="text-xs font-medium text-amber-200 leading-[1.65] bg-amber-500/10 border border-amber-400/30 rounded-xl px-3.5 py-2.5">
                      {lang === 'km'
                        ? '⚠️ បញ្ជាក់៖ អាខោនជាប់ Unchecked អាខោនជាប់ Kid ជាប់ Select ឬ Limit ពេញហើយ មិនអាចដាក់បានទេ សូមអរគុណ 🙏🥰'
                        : '⚠️ Notice: Accounts with Unchecked status, Kid restriction, Select lock, or full Limit cannot receive Robux. Thank you 🙏🥰'}
                    </p>
                  )}

                  {currentGame.id === 'capcut' && (
                    <p className="text-xs font-medium text-cyan-100 leading-[1.65] bg-[#22d3ee]/10 border border-[#22d3ee]/30 rounded-xl px-3.5 py-2.5">
                      {currentGame.helperText[lang]}
                    </p>
                  )}

                  {currentGame.id === 'hayday' && (
                    <p className="text-xs font-semibold text-amber-200 leading-[1.7] bg-amber-500/15 border border-amber-400/35 rounded-xl px-3.5 py-2.5">
                      {lang === 'km'
                        ? '⚠️ បញ្ជាក់៖ ត្រូវការ Login ចូលអាខោនផ្ទាល់ដាក់បង ការដាក់អាចយូរជាងទំនិញផ្សេងៗ 3-10 នាទី តាមការឆ្លើយតបរបស់អ្នក 🙏🥰'
                        : '⚠️ Notice: Direct account login is required for delivery. Processing may take 3–10 mins (longer than other items) depending on your response 🙏🥰'}
                    </p>
                  )}

                  {accountError && (
                    <p role="alert" className="text-xs font-medium text-rose-400">
                      {accountError}
                    </p>
                  )}

                  {verifiedName && (
                    <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-sm">
                      <div className="flex items-center gap-2 text-emerald-300 font-medium">
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>
                          {lang === 'km' ? 'ឈ្មោះគណនី៖' : 'Player Nickname:'}{' '}
                          <strong className="text-white font-semibold">{verifiedName}</strong>
                        </span>
                      </div>
                      <span className="text-xs text-emerald-300/90 font-mono-num">
                        {currentGame.requiresZone ? `${playerId} (${zoneId})` : playerId}
                      </span>
                    </div>
                  )}
                </div>

                {/* Step 02: Select Package */}
                <div className="surface-panel rounded-2xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-white/10">
                    <h2 className="text-base sm:text-lg font-bold text-white">
                      {currentGame.id === 'roblox'
                        ? lang === 'km'
                          ? '02. ជ្រើសរើសកញ្ចប់ Robux Send'
                          : '02. Select Robux Send Package'
                        : currentGame.id === 'capcut'
                          ? lang === 'km'
                            ? '02. ជ្រើសរើសកញ្ចប់ CapCut Pro'
                            : '02. Select CapCut Pro Plan'
                          : currentGame.id === 'hayday'
                            ? lang === 'km'
                              ? '02. ជ្រើសរើសកញ្ចប់ ពេជ្រ & Item Hay Day'
                              : '02. Select Hay Day Diamonds & Items'
                            : lang === 'km'
                              ? '02. ជ្រើសរើសកញ្ចប់បញ្ចូល'
                              : '02. Select Top-Up Package'}
                    </h2>
                    <div className="flex items-center gap-3">
                      {pricesVerified || currentPackages.length > 0 ? (
                        <span className="text-xs text-slate-400 font-mono-num">
                          1 USD = {storeConfig.khrRate.toLocaleString('en-US')} KHR
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs text-cyan-200/80">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          {lang === 'km' ? 'កំពុងទាញតម្លៃ...' : 'Loading prices...'}
                        </span>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => setAdminOpen(true)}
                          className="text-xs font-semibold text-[#22d3ee] hover:underline cursor-pointer"
                        >
                          {lang === 'km' ? 'កែតម្លៃ' : 'Edit Prices'}
                        </button>
                      )}
                    </div>
                  </div>

                  {pricesError && !pricesVerified && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-400/35 bg-rose-500/12 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-2.5 text-sm text-rose-100">
                        <AlertCircle className="w-5 h-5 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
                        <p className="leading-relaxed">
                          {lang === 'km'
                            ? 'មិនអាចទាញយកតម្លៃថ្មីពីហាងបានទេ។ ដើម្បីការពារការបង់លុយខុសតម្លៃ សូមចុចព្យាយាមម្តងទៀត។'
                            : 'Could not load the latest store prices. Checkout is paused to prevent wrong payments — please retry.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={loadPublicCatalog}
                        disabled={pricesLoading}
                        className="shrink-0 inline-flex items-center justify-center gap-1.5 min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] disabled:opacity-60 transition-colors cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${pricesLoading ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{lang === 'km' ? 'ព្យាយាមម្តងទៀត' : 'Retry'}</span>
                      </button>
                    </div>
                  )}

                  {!pricesVerified && pricesLoading && currentPackages.length > 0 && (
                    <div className="flex items-center gap-2 rounded-xl bg-cyan-500/10 border border-cyan-300/25 px-3.5 py-2.5 text-xs font-medium text-cyan-100">
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-[#22d3ee]" aria-hidden="true" />
                      <span>
                        {lang === 'km'
                          ? 'កំពុងផ្ទៀងផ្ទាត់តម្លៃថ្មីបំផុតពីហាង... សូមរង់ចាំបន្តិចមុនបង់ប្រាក់'
                          : 'Verifying latest live prices from the store before checkout...'}
                      </span>
                    </div>
                  )}

                  {!pricesVerified && currentPackages.length === 0 ? (
                    pricesError ? null : (
                      <div className="space-y-4">
                        <div className="flex items-center gap-2 text-xs sm:text-sm font-medium text-cyan-100">
                          <Loader2 className="w-4 h-4 animate-spin text-[#22d3ee] shrink-0" aria-hidden="true" />
                          <span>
                            {lang === 'km'
                              ? 'កំពុងទាញយកតម្លៃពេជ្រថ្មីបំផុតពីហាង... សូមរង់ចាំបន្តិច'
                              : 'Loading the latest live prices from the store...'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                          {Array.from({ length: 8 }).map((_, idx) => (
                            <div
                              key={idx}
                              aria-hidden="true"
                              className="rounded-xl p-4 border border-white/10 bg-[#0f0b1f]/80 space-y-3 animate-pulse"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="w-5 h-5 rounded-md bg-white/15" />
                                <div className="h-3 w-12 rounded bg-white/10" />
                              </div>
                              <div className="space-y-2">
                                <div className="h-4 w-3/4 rounded bg-white/15" />
                                <div className="h-3 w-1/2 rounded bg-white/10" />
                              </div>
                              <div className="pt-2.5 border-t border-white/10 space-y-1.5">
                                <div className="h-5 w-16 rounded bg-[#22d3ee]/20" />
                                <div className="h-3 w-20 rounded bg-white/10" />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  ) : (
                  <div
                    className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5 transition-opacity ${
                      !pricesVerified ? 'opacity-70 pointer-events-none select-none' : ''
                    }`}
                  >
                    {currentPackages.map((pkg) => {
                      const isSelected = selectedPackage?.id === pkg.id;
                      return (
                        <button
                          key={pkg.id}
                          type="button"
                          disabled={!pricesVerified}
                          onClick={() => setSelectedPackageId(pkg.id)}
                          className={`group rounded-xl p-4 text-left border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                            isSelected
                              ? 'package-active'
                              : 'bg-[#0f0b1f] border-white/10 hover:border-white/25 hover:-translate-y-0.5'
                          }`}
                        >
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              {currentGame.id === 'roblox' ? (
                                <svg
                                  viewBox="0 0 24 24"
                                  className={`w-5 h-5 shrink-0 ${
                                    isSelected ? 'text-[#22d3ee]' : 'text-[#c9739c]'
                                  }`}
                                  fill="none"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M12 2L20.66 7V17L12 22L3.34 17V7L12 2Z"
                                    stroke="currentColor"
                                    strokeWidth="2.4"
                                    strokeLinejoin="round"
                                  />
                                  <rect
                                    x="8.7"
                                    y="8.7"
                                    width="6.6"
                                    height="6.6"
                                    rx="1.4"
                                    fill="currentColor"
                                  />
                                </svg>
                              ) : currentGame.id === 'capcut' ? (
                                <svg
                                  viewBox="0 0 24 24"
                                  className={`w-4.5 h-4.5 shrink-0 ${
                                    isSelected ? 'text-[#22d3ee]' : 'text-white'
                                  }`}
                                  fill="none"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M4.5 7.5L19.5 16.5M19.5 7.5L4.5 16.5"
                                    stroke="currentColor"
                                    strokeWidth="2.2"
                                    strokeLinecap="round"
                                  />
                                  <path
                                    d="M4.5 7.5V6C4.5 5.2 5.2 4.5 6 4.5H14.5C15.3 4.5 16 5.2 16 6V7"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                  />
                                  <path
                                    d="M4.5 16.5V18C4.5 18.8 5.2 19.5 6 19.5H14.5C15.3 19.5 16 18.8 16 18V17"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                  />
                                </svg>
                              ) : currentGame.id === 'hayday' && /farm\s*path/i.test(pkg.title) ? (
                                <div className="w-9 h-9 rounded-lg overflow-hidden bg-[#fef3c7] ring-1 ring-amber-200/45 shrink-0 shadow-sm">
                                  <img
                                    src="/assets/aistudio/Screenshot_20261215_191905_Chrome_082ce86a.jpg"
                                    alt={pkg.title}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover object-center scale-[1.28] origin-[47%_53%]"
                                  />
                                </div>
                              ) : currentGame.id === 'hayday' && /(titch|ditch)/i.test(pkg.title) ? (
                                <div className="w-9 h-9 rounded-lg overflow-hidden bg-[#fef3c7] ring-1 ring-amber-200/45 shrink-0 shadow-sm">
                                  <img
                                    src="/assets/aistudio/Screenshot_20261215_191838_Chrome_4edba44e.jpg"
                                    alt={pkg.title}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover object-center scale-[1.28] origin-[51%_53%]"
                                  />
                                </div>
                              ) : (
                                <Gem
                                  className={`w-4 h-4 shrink-0 ${
                                    isSelected ? 'text-[#22d3ee]' : 'text-[#ff5ca8]'
                                  }`}
                                  aria-hidden="true"
                                />
                              )}
                              {(currentGame.id === 'roblox' || pkg.tag) && (
                                <span className="text-[10px] sm:text-[11px] font-semibold text-[#ff5ca8] text-right leading-tight">
                                  {currentGame.id === 'roblox'
                                    ? lang === 'km'
                                      ? 'កញ្ចប់លក់ដាច់ខ្លាំង'
                                      : 'Best Seller'
                                    : pkg.tag?.[lang]}
                                </span>
                              )}
                            </div>
                            <p className="text-sm font-bold text-white leading-snug break-words">
                              {pkg.title}
                            </p>
                            {pkg.bonus && (
                              <p className="text-xs text-slate-400 break-words leading-relaxed">
                                {pkg.bonus}
                              </p>
                            )}
                          </div>

                          <div className="pt-2.5 border-t border-white/10">
                            <p className="text-base font-extrabold text-[#22d3ee] font-mono-num">
                              {formatUsd(pkg.priceUsd)}
                            </p>
                            <p className="text-[11px] text-slate-400 font-mono-num">
                              {formatKhr(pkg.priceUsd, storeConfig.khrRate)}
                            </p>
                          </div>
                        </button>
                      );
                    })}

                    {currentGame.id === 'hayday' && (
                      <div className="rounded-xl p-4 border-2 border-[#ff4da6]/75 bg-gradient-to-br from-[#ff1e8a]/15 via-[#18102b] to-[#ff4da6]/10 shadow-[0_0_20px_rgba(255,30,138,0.18)] flex flex-col justify-between gap-3 overflow-hidden min-w-0">
                        <div className="space-y-2.5 min-w-0">
                          <div className="store-marquee-wrap w-full rounded-lg bg-[#0f0b1f]/90 border border-[#ff4da6]/50 py-1.5 px-1">
                            <div className="store-marquee-track-fast">
                              {[0, 1].map((dupIdx) => (
                                <span
                                  key={dupIdx}
                                  aria-hidden={dupIdx === 1}
                                  className="inline-flex items-center whitespace-nowrap pr-8 text-xs font-extrabold text-[#ff70b8]"
                                >
                                  {lang === 'km'
                                    ? '✨ item ផ្សេងៗនឹងមកដល់ឆាប់ៗនេះ · ទាក់ទងមកក្រុមការងារពួកយើងបាន ប្រសិនបើអ្នកចង់បាន item ផ្សេងៗទៀត ដោយសារតែពួកយើងមិនទាន់ដាក់វានៅក្នុង Website អស់ 😋'
                                    : '✨ More items coming soon · Contact our team if you need other Hay Day items not yet listed on the website 😋'}
                                </span>
                              ))}
                            </div>
                          </div>

                          <p className="text-sm font-extrabold text-[#ff70b8] leading-snug">
                            {lang === 'km'
                              ? 'item ផ្សេងៗនឹងមកដល់ឆាប់ៗនេះ'
                              : 'More Items Coming Soon'}
                          </p>
                          <p className="text-xs font-medium text-pink-200 leading-relaxed break-words">
                            {lang === 'km'
                              ? 'ទាក់ទងមកក្រុមការងារពួកយើងបាន ប្រសិនបើអ្នកចង់បាន item ផ្សេងៗទៀត ដោយសារតែពួកយើងមិនទាន់ដាក់វានៅក្នុង Website អស់ 😋'
                              : 'Contact our team anytime if you want other Hay Day items we haven’t listed on the website yet 😋'}
                          </p>
                        </div>

                        {storeConfig.telegram && (
                          <div className="pt-2.5 border-t border-[#ff4da6]/30">
                            <a
                              href={`https://t.me/${storeConfig.telegram.replace(/^@/, '').trim()}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="w-full inline-flex items-center justify-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors"
                            >
                              <span>{lang === 'km' ? 'ទាក់ទងក្រុមការងារ' : 'Contact Team'}</span>
                              <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            </a>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  )}
                </div>

                {/* Step 03: Payment Method */}
                <div className="surface-panel rounded-2xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-white/10">
                    <h2 className="text-base sm:text-lg font-bold text-white">
                      {lang === 'km' ? '03. ជ្រើសរើសវិធីទូទាត់ប្រាក់' : '03. Select Payment Method'}
                    </h2>
                    <span className="text-xs text-slate-400">
                      {storeConfig.bankName}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3">
                    {PAYMENT_METHODS.map((method) => {
                      const active = paymentMethod === method.id;
                      return (
                        <button
                          key={method.id}
                          type="button"
                          onClick={() => setPaymentMethod(method.id)}
                          className={`flex items-center justify-between gap-3 p-4 rounded-xl border text-left transition-all cursor-pointer ${
                            active
                              ? 'pay-active'
                              : 'bg-[#0f0b1f] border-white/10 hover:border-white/25'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-white">{method.name}</p>
                            <p className="text-xs text-slate-400 mt-0.5 truncate">
                              {method.subtitle[lang]}
                            </p>
                          </div>
                          <span
                            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                              active ? 'border-[#ff1e8a] bg-[#ff1e8a]' : 'border-slate-600'
                            }`}
                          >
                            {active && <span className="w-2 h-2 rounded-full bg-white" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Right 4 Columns: Sticky Contiguous Checkout Summary */}
              <aside className="lg:col-span-4 lg:sticky lg:top-24 surface-panel rounded-2xl p-6 space-y-5">
                <div className="pb-4 border-b border-white/10 space-y-1">
                  <p className="text-xs font-semibold text-[#22d3ee]">
                    {lang === 'km' ? 'សង្ខេបការបញ្ជាទិញ' : 'Order Summary'}
                  </p>
                  <h3 className="text-lg font-bold text-white">{currentGame.name}</h3>
                </div>

                <dl className="space-y-3 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">{lang === 'km' ? 'កញ្ចប់' : 'Package'}</dt>
                    <dd className="font-semibold text-white text-right">
                      {selectedPackage
                        ? selectedPackage.title
                        : pricesError
                          ? '—'
                          : lang === 'km'
                            ? 'កំពុងទាញយក...'
                            : 'Loading...'}
                    </dd>
                  </div>
                  {selectedPackage?.bonus && (
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-slate-400">{lang === 'km' ? 'បន្ថែមជូន' : 'Bonus'}</dt>
                      <dd className="text-[#22d3ee] font-medium text-right">
                        {selectedPackage.bonus}
                      </dd>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">{lang === 'km' ? 'គណនី' : 'Account'}</dt>
                    <dd className="font-mono-num text-slate-200 text-right truncate max-w-[180px]">
                      {playerId.trim()
                        ? currentGame.requiresZone && zoneId.trim()
                          ? `${playerId.trim()} (${zoneId.trim()})`
                          : playerId.trim()
                        : lang === 'km'
                          ? 'មិនទាន់បញ្ចូល'
                          : 'Not entered'}
                    </dd>
                  </div>
                  {verifiedName && (
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-slate-400">{lang === 'km' ? 'ឈ្មោះ' : 'Nickname'}</dt>
                      <dd className="font-semibold text-emerald-400 text-right">{verifiedName}</dd>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">{lang === 'km' ? 'ទូទាត់តាម' : 'Payment'}</dt>
                    <dd className="font-medium text-white text-right">
                      {PAYMENT_METHODS.find((m) => m.id === paymentMethod)?.name}
                    </dd>
                  </div>
                </dl>

                <div className="pt-4 border-t border-white/10 flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-200">
                    {lang === 'km' ? 'សរុបត្រូវបង់' : 'Total Amount'}
                  </span>
                  <div className="text-right">
                    {pricesVerified && selectedPackage ? (
                      <>
                        <p className="text-2xl font-extrabold text-white font-mono-num">
                          {formatUsd(selectedPackage.priceUsd)}
                        </p>
                        <p className="text-xs text-slate-400 font-mono-num">
                          {formatKhr(selectedPackage.priceUsd, storeConfig.khrRate)}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-xl font-extrabold text-slate-400 font-mono-num">
                          —
                        </p>
                        <p className="text-xs text-cyan-200/80">
                          {pricesError
                            ? lang === 'km'
                              ? 'រង់ចាំទាញយកតម្លៃ'
                              : 'Waiting for prices'
                            : lang === 'km'
                              ? 'កំពុងផ្ទៀងផ្ទាត់តម្លៃ...'
                              : 'Verifying live price...'}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {pricesError && !pricesVerified ? (
                  <button
                    type="button"
                    onClick={loadPublicCatalog}
                    disabled={pricesLoading}
                    className="w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-xl text-sm font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${pricesLoading ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {lang === 'km' ? 'ទាញយកតម្លៃថ្មីម្តងទៀត' : 'Retry Loading Prices'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isCheckoutLocked}
                    onClick={handleProceedTopupCheckout}
                    className={`w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 py-3 rounded-xl text-sm font-bold transition-colors ${
                      isCheckoutLocked
                        ? 'bg-white/10 text-slate-300 border border-white/15 cursor-not-allowed'
                        : 'text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer'
                    }`}
                  >
                    {isCheckoutLocked ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[#22d3ee]" aria-hidden="true" />
                        <span>
                          {lang === 'km'
                            ? 'កំពុងទាញយកតម្លៃថ្មី...'
                            : 'Loading live prices...'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>{lang === 'km' ? 'ទូទាត់ប្រាក់ឥឡូវនេះ' : 'Proceed to Payment'}</span>
                        <ArrowRight className="w-4 h-4" aria-hidden="true" />
                      </>
                    )}
                  </button>
                )}

                <div className="flex items-start gap-2.5 text-xs text-slate-400 leading-[1.6]">
                  <ShieldCheck className="w-4 h-4 text-[#22d3ee] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {lang === 'km'
                      ? `ធានាសុវត្ថិភាព ១០០% · មានបញ្ហាទាក់ទង ${[storeConfig.telegram, storeConfig.phone].filter(Boolean).join(' ឬ ')}`
                      : `100% Safe & Direct Top-Up · Support via ${[storeConfig.telegram, storeConfig.phone].filter(Boolean).join(' or ')}`}
                  </span>
                </div>
              </aside>
            </div>
          )}
        </section>

        {/* Simple Trust & How-It-Works Strip */}
        <section className="border-t border-white/10 bg-[#0d0919]/80">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
            <div className={`grid ${isAdmin ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-8`}>
              <div className="space-y-2">
                <p className="text-xs font-mono-num font-semibold text-[#22d3ee]">01.</p>
                <h3 className="text-base font-bold text-white">
                  {lang === 'km' ? 'ជ្រើសរើសហ្គេម និងបញ្ចូល ID' : 'Choose Game & Enter ID'}
                </h3>
                <p className="text-sm text-slate-400 leading-[1.75]">
                  {lang === 'km'
                    ? 'ជ្រើសរើស Free Fire, Mobile Legends ឬ Roblox ហើយពិនិត្យឈ្មោះគណនីឱ្យច្បាស់មុនបង់ប្រាក់។'
                    : 'Pick Free Fire, Mobile Legends, or Roblox and verify your Player ID in seconds.'}
                </p>
              </div>
              <div className="space-y-2">
                <p className="text-xs font-mono-num font-semibold text-[#ff5ca8]">02.</p>
                <h3 className="text-base font-bold text-white">
                  {lang === 'km' ? 'ស្កេន KHQR បានគ្រប់ធនាគារ' : 'Pay Easily via KHQR'}
                </h3>
                <p className="text-sm text-slate-400 leading-[1.75]">
                  {lang === 'km'
                    ? 'គាំទ្រ ABA, ACLEDA, Wing និងធនាគារបាគងទាំងអស់ ដោយគ្មានថ្លៃសេវាបន្ថែម។'
                    : 'Supports ABA, ACLEDA, Wing, and all Bakong KHQR apps with zero hidden fees.'}
                </p>
              </div>
              {isAdmin && (
                <div className="space-y-2">
                  <p className="text-xs font-mono-num font-semibold text-[#22d3ee]">03.</p>
                  <h3 className="text-base font-bold text-white">
                    {lang === 'km' ? 'តាមដានការបញ្ចូលពេជ្រផ្ទាល់' : 'Live Delivery Tracking'}
                  </h3>
                  <p className="text-sm text-slate-400 leading-[1.75]">
                    {lang === 'km'
                      ? 'រាល់ការបញ្ជាទិញត្រូវបានរក្សាទុកក្នុងប្រព័ន្ធ Cloud ហើយអ្នកអាចមើលស្ថានភាពបញ្ចូលពេជ្របានភ្លាមៗ។'
                      : 'Every order is saved securely in the cloud with real-time delivery status updates.'}
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-pink-200/20 bg-[#28162f]/90">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-400">
          <div className="space-y-1">
            <p className="text-sm font-extrabold text-white">{storeConfig.storeName}</p>
            <p>
              {storeConfig.telegram && <>Telegram: {storeConfig.telegram}</>}
              {storeConfig.telegram && storeConfig.phone && ' · '}
              {storeConfig.phone && (
                <>
                  Tel: <span className="font-mono-num">{storeConfig.phone}</span>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            {isAdmin && (
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="text-slate-300 hover:text-white cursor-pointer"
              >
                {lang === 'km' ? 'ប្រវត្តិការបញ្ជាទិញ' : 'My Orders'}
              </button>
            )}
            <span
              onClick={handleSecretFooterTap}
              className="select-none"
            >
              © {new Date().getFullYear()} {storeConfig.storeName}
            </span>
          </div>
        </div>
      </footer>

      {/* Discreet Owner Admin Login Gate (shown ONLY via #admin URL hash) */}
      {adminGateOpen && !isAdmin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="owner-admin-gate-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={() => {
            setAdminGateOpen(false);
            clearAdminHash();
          }}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-[#120e22] border border-white/15 p-6 space-y-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#22d3ee]/15 border border-[#22d3ee]/30 flex items-center justify-center text-[#22d3ee]">
                  <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 id="owner-admin-gate-title" className="text-base font-bold text-white">
                    {lang === 'km' ? 'ចូលគ្រប់គ្រងហាង (Admin)' : 'Store Owner Login'}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {lang === 'km' ? 'សម្រាប់ម្ចាស់ហាងតែប៉ុណ្ណោះ' : 'Authorized store owner only'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => {
                  setAdminGateOpen(false);
                  clearAdminHash();
                }}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2.5 rounded-xl text-sm font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              <span>{lang === 'km' ? 'ចូលដោយគណនី Google ម្ចាស់ហាង' : 'Sign in with Owner Google'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Lazy-loaded Modals (keeps initial storefront load fast on mobile) */}
      {adminOpen && (
        <Suspense fallback={null}>
          <AdminPanelModal
            open={adminOpen}
            lang={lang}
            isAdmin={isAdmin}
            storeConfig={storeConfig}
            packagesByGame={packagesByGame}
            products={shopProducts}
            onClose={() => setAdminOpen(false)}
            onStoreConfigSaved={(next) => {
              setStoreConfig(next);
              if (pricesVerified) {
                writeCachedCatalog({
                  storeConfig: next,
                  packagesByGame,
                  shopProducts,
                  savedAt: Date.now(),
                });
              }
            }}
            onRefreshCatalog={loadPublicCatalog}
            onToast={pushToast}
          />
        </Suspense>
      )}

      {pendingCheckout && (
        <Suspense fallback={null}>
          <CheckoutModal
            checkout={pendingCheckout}
            lang={lang}
            ownerQr={storeConfig}
            user={user}
            onSignIn={handleGoogleSignIn}
            onClose={() => setPendingCheckout(null)}
            onOrderCreated={handleOrderCreated}
            onToast={pushToast}
          />
        </Suspense>
      )}

      {isAdmin && historyOpen && (
        <Suspense fallback={null}>
          <OrderHistoryModal
            open={historyOpen}
            lang={lang}
            user={user}
            orders={user ? orders : guestOrders}
            khrRate={storeConfig.khrRate}
            onClose={() => setHistoryOpen(false)}
            onToast={pushToast}
          />
        </Suspense>
      )}

      <BackgroundMusicPlayer lang={lang} />
    </div>
  );
}
