import { ChangeEvent, useEffect, useState } from 'react';
import {
  Check,
  Database,
  Gem,
  Package,
  Plus,
  QrCode,
  Save,
  Send,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  compressQrImageToDataUrl,
  db,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  DEFAULT_OWNER_QR,
  DiamondPackage,
  formatKhr,
  formatUsd,
  GameId,
  GAMES,
  Lang,
  ONLINE_PRODUCTS,
  OrderRecord,
  OrderStatus,
  OwnerQrConfig,
  ShopProduct,
} from '../data/storeData';
import { decodeKhqrFromImageSrc, isValidKhqrPayload } from '../utils/khqr';

interface AdminPanelModalProps {
  open: boolean;
  lang: Lang;
  isAdmin: boolean;
  storeConfig: OwnerQrConfig;
  packagesByGame: Record<GameId, DiamondPackage[]>;
  products: ShopProduct[];
  onClose: () => void;
  onStoreConfigSaved: (next: OwnerQrConfig) => void;
  onRefreshCatalog: () => Promise<void>;
  onToast: (msg: string) => void;
}

type AdminTab = 'prices' | 'orders' | 'store';

export function AdminPanelModal({
  open,
  lang,
  isAdmin,
  storeConfig,
  packagesByGame,
  products,
  onClose,
  onStoreConfigSaved,
  onRefreshCatalog,
  onToast,
}: AdminPanelModalProps) {
  const [tab, setTab] = useState<AdminTab>('prices');
  const [selectedGame, setSelectedGame] = useState<GameId>('freefire');

  // Price editing drafts keyed by package ID
  const [priceDrafts, setPriceDrafts] = useState<
    Record<string, { title: string; bonus: string; priceUsd: string; tagKm: string; active: boolean }>
  >({});
  const [savingPkgId, setSavingPkgId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  // Add new package form
  const [newTitle, setNewTitle] = useState('');
  const [newBonus, setNewBonus] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newTagKm, setNewTagKm] = useState('');

  // Store & QR config draft
  const [cfgDraft, setCfgDraft] = useState<OwnerQrConfig>(storeConfig);
  const [savingCfg, setSavingCfg] = useState(false);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  // Shop product price drafts
  const [prodPriceDrafts, setProdPriceDrafts] = useState<Record<string, string>>({});
  const [savingProdId, setSavingProdId] = useState<string | null>(null);

  // Live orders for admin
  const [adminOrders, setAdminOrders] = useState<OrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);

  // Sync drafts when modal opens or catalog updates
  useEffect(() => {
    if (!open) return;
    setCfgDraft(storeConfig);
    setQrError(null);

    const nextPkgDrafts: Record<
      string,
      { title: string; bonus: string; priceUsd: string; tagKm: string; active: boolean }
    > = {};
    (['freefire', 'mlbb', 'roblox', 'capcut', 'hayday'] as GameId[]).forEach((gId) => {
      packagesByGame[gId].forEach((pkg) => {
        nextPkgDrafts[pkg.id] = {
          title: pkg.title,
          bonus: pkg.bonus || '',
          priceUsd: pkg.priceUsd.toFixed(2),
          tagKm: pkg.tag?.km || '',
          active: pkg.active !== false,
        };
      });
    });
    setPriceDrafts(nextPkgDrafts);

    const nextProdDrafts: Record<string, string> = {};
    products.forEach((p) => {
      nextProdDrafts[p.id] = p.priceUsd.toFixed(2);
    });
    setProdPriceDrafts(nextProdDrafts);
  }, [open, storeConfig, packagesByGame, products]);

  // Live orders listener (strictly gated on open && isAdmin)
  useEffect(() => {
    if (!open || !isAdmin) return;
    setOrdersLoading(true);
    const path = 'orders';
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(50));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: OrderRecord[] = snapshot.docs.map((d) => {
          const data = d.data();
          const ts = data.createdAt?.toDate ? data.createdAt.toDate() : new Date();
          return {
            id: d.id,
            orderCode: String(data.orderCode || d.id),
            customerUid: String(data.customerUid || ''),
            customerEmail: String(data.customerEmail || ''),
            customerContact: String(data.customerContact || ''),
            createdAt: ts.toLocaleString(lang === 'km' ? 'km-KH' : 'en-US', {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
            type: data.orderType === 'shop' ? 'shop' : 'topup',
            title: String(data.title || ''),
            subtitle: String(data.subtitle || ''),
            accountInfo: String(data.accountInfo || ''),
            paymentMethod: data.paymentMethod || 'khqr',
            totalUsd: Number(data.totalUsd || 0),
            status: (data.status as OrderStatus) || 'pending',
            hasSlip: Boolean(data.hasSlip),
            adminNote: String(data.adminNote || ''),
          };
        });
        setAdminOrders(list);
        setOrdersLoading(false);
      },
      (err) => {
        setOrdersLoading(false);
        handleFirestoreError(err, OperationType.LIST, path);
      }
    );
    return unsubscribe;
  }, [open, isAdmin, lang]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !isAdmin) return null;

  const handleSeedAllDefaults = async () => {
    setSeeding(true);
    try {
      const batch = writeBatch(db);
      let idx = 0;
      (['freefire', 'mlbb', 'roblox', 'capcut', 'hayday'] as GameId[]).forEach((gId) => {
        GAMES[gId].packages.forEach((pkg, pIdx) => {
          const ref = doc(db, 'packages', pkg.id);
          batch.set(ref, {
            gameId: gId,
            title: pkg.title.slice(0, 80),
            bonus: (pkg.bonus || '').slice(0, 80),
            priceUsd: pkg.priceUsd,
            tagKm: (pkg.tag?.km || '').slice(0, 40),
            tagEn: (pkg.tag?.en || '').slice(0, 40),
            sortOrder: pIdx,
            active: true,
            updatedAt: serverTimestamp(),
          });
          idx++;
        });
      });

      ONLINE_PRODUCTS.forEach((prod, pIdx) => {
        const ref = doc(db, 'products', prod.id);
        batch.set(ref, {
          nameKm: prod.name.km.slice(0, 100),
          nameEn: prod.name.en.slice(0, 100),
          categoryKm: prod.category.km.slice(0, 60),
          categoryEn: prod.category.en.slice(0, 60),
          descriptionKm: prod.description.km.slice(0, 300),
          descriptionEn: prod.description.en.slice(0, 300),
          priceUsd: prod.priceUsd,
          stockTextKm: prod.stockText.km.slice(0, 80),
          stockTextEn: prod.stockText.en.slice(0, 80),
          iconKey: prod.iconKey,
          active: true,
          sortOrder: pIdx,
          updatedAt: serverTimestamp(),
        });
      });

      const cfgRef = doc(db, 'storeConfig', 'public');
      batch.set(cfgRef, {
        storeName: cfgDraft.storeName.slice(0, 60) || DEFAULT_OWNER_QR.storeName,
        bankName: cfgDraft.bankName.slice(0, 80) || DEFAULT_OWNER_QR.bankName,
        accountName: cfgDraft.accountName.slice(0, 80) || DEFAULT_OWNER_QR.accountName,
        accountNumber: cfgDraft.accountNumber.slice(0, 40) || DEFAULT_OWNER_QR.accountNumber,
        telegram: cfgDraft.telegram.slice(0, 60),
        phone: cfgDraft.phone.slice(0, 30),
        khrRate: Number(cfgDraft.khrRate) || 4100,
        qrImageUrl: (cfgDraft.qrImageDataUrl || '').slice(0, 120000),
        updatedAt: serverTimestamp(),
      });

      await batch.commit();
      await onRefreshCatalog();
      onToast(
        lang === 'km'
          ? `បានបញ្ចូលកញ្ចប់ពេជ្រ (${idx}) និងទំនិញទៅ Database រួចរាល់`
          : `Synced ${idx} packages and store config to cloud database`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'packages');
    } finally {
      setSeeding(false);
    }
  };

  const handleSavePackage = async (pkg: DiamondPackage, sortOrder: number) => {
    const draft = priceDrafts[pkg.id];
    if (!draft) return;
    const price = parseFloat(draft.priceUsd);
    if (!draft.title.trim() || isNaN(price) || price <= 0 || price > 5000) {
      onToast(
        lang === 'km'
          ? 'សូមបញ្ចូលឈ្មោះកញ្ចប់ និងតម្លៃត្រឹមត្រូវ ($0.01 – $5,000)'
          : 'Please enter a valid title and price ($0.01 – $5,000)'
      );
      return;
    }

    setSavingPkgId(pkg.id);
    const path = `packages/${pkg.id}`;
    try {
      await setDoc(doc(db, 'packages', pkg.id), {
        gameId: selectedGame,
        title: draft.title.trim().slice(0, 80),
        bonus: draft.bonus.trim().slice(0, 80),
        priceUsd: Math.round(price * 100) / 100,
        tagKm: draft.tagKm.trim().slice(0, 40),
        tagEn: draft.tagKm.trim().slice(0, 40),
        sortOrder,
        active: draft.active,
        updatedAt: serverTimestamp(),
      });
      await onRefreshCatalog();
      onToast(
        lang === 'km'
          ? `បានកែតម្លៃ "${draft.title.trim()}" ទៅ ${formatUsd(price)} រួចរាល់!`
          : `Updated "${draft.title.trim()}" to ${formatUsd(price)}`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      setSavingPkgId(null);
    }
  };

  const handleAddPackage = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = parseFloat(newPrice);
    if (!newTitle.trim() || isNaN(price) || price <= 0 || price > 5000) {
      onToast(
        lang === 'km'
          ? 'សូមបំពេញឈ្មោះកញ្ចប់ និងតម្លៃ USD ឱ្យបានត្រឹមត្រូវ។'
          : 'Enter package title and valid USD price.'
      );
      return;
    }

    const newId = `${selectedGame}-${Date.now()}`;
    setSavingPkgId('__new__');
    try {
      await setDoc(doc(db, 'packages', newId), {
        gameId: selectedGame,
        title: newTitle.trim().slice(0, 80),
        bonus: newBonus.trim().slice(0, 80),
        priceUsd: Math.round(price * 100) / 100,
        tagKm: newTagKm.trim().slice(0, 40),
        tagEn: newTagKm.trim().slice(0, 40),
        sortOrder: packagesByGame[selectedGame].length + 1,
        active: true,
        updatedAt: serverTimestamp(),
      });
      setNewTitle('');
      setNewBonus('');
      setNewPrice('');
      setNewTagKm('');
      await onRefreshCatalog();
      onToast(lang === 'km' ? 'បានបន្ថែមកញ្ចប់ពេជ្រថ្មីរួចរាល់!' : 'New diamond package added!');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `packages/${newId}`);
    } finally {
      setSavingPkgId(null);
    }
  };

  const handleDeletePackage = async (pkgId: string) => {
    setSavingPkgId(pkgId);
    try {
      await deleteDoc(doc(db, 'packages', pkgId));
      await onRefreshCatalog();
      onToast(lang === 'km' ? 'បានលុបកញ្ចប់ចេញពីហាង' : 'Package removed');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `packages/${pkgId}`);
    } finally {
      setSavingPkgId(null);
    }
  };

  const handleSaveProductPrice = async (prod: ShopProduct, sortOrder: number) => {
    const price = parseFloat(prodPriceDrafts[prod.id] || '');
    if (isNaN(price) || price <= 0 || price > 5000) {
      onToast(lang === 'km' ? 'តម្លៃទំនិញមិនត្រឹមត្រូវទេ' : 'Invalid product price');
      return;
    }
    setSavingProdId(prod.id);
    try {
      await setDoc(doc(db, 'products', prod.id), {
        nameKm: prod.name.km.slice(0, 100),
        nameEn: prod.name.en.slice(0, 100),
        categoryKm: prod.category.km.slice(0, 60),
        categoryEn: prod.category.en.slice(0, 60),
        descriptionKm: prod.description.km.slice(0, 300),
        descriptionEn: prod.description.en.slice(0, 300),
        priceUsd: Math.round(price * 100) / 100,
        stockTextKm: prod.stockText.km.slice(0, 80),
        stockTextEn: prod.stockText.en.slice(0, 80),
        iconKey: prod.iconKey,
        active: true,
        sortOrder,
        updatedAt: serverTimestamp(),
      });
      await onRefreshCatalog();
      onToast(
        lang === 'km'
          ? `បានកែតម្លៃទំនិញទៅ ${formatUsd(price)}`
          : `Updated product price to ${formatUsd(price)}`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `products/${prod.id}`);
    } finally {
      setSavingProdId(null);
    }
  };

  const handleQrFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setQrError(lang === 'km' ? 'សូមជ្រើសរើសឯកសាររូបភាព។' : 'Please select an image file.');
      return;
    }
    try {
      const objectUrl = URL.createObjectURL(file);
      let decodedKhqr: string | null = null;
      try {
        decodedKhqr = await decodeKhqrFromImageSrc(objectUrl);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }

      const compressed = await compressQrImageToDataUrl(file);
      setCfgDraft((prev) => ({
        ...prev,
        qrImageDataUrl: compressed,
        khqrPayload: decodedKhqr || prev.khqrPayload || '',
      }));
      setQrError(null);
      if (decodedKhqr) {
        onToast(
          lang === 'km'
            ? 'រកឃើញ KHQR លោតទឹកប្រាក់អូតូ! សូមចុច «រក្សាទុក»'
            : 'Auto-Amount KHQR detected! Click Save to publish'
        );
      } else {
        onToast(
          lang === 'km'
            ? 'បានផ្ទុករូប QR រួចរាល់ — ដើម្បីលោតទឹកប្រាក់អូតូ សូមផ្ទុករូប QR ស្អាតផ្ទាល់ពី ABA'
            : 'QR uploaded — upload a clean QR saved directly from ABA for Auto-Amount'
        );
      }
    } catch {
      setQrError(
        lang === 'km'
          ? 'មិនអាចបង្រួមរូបភាពបានទេ សូមសាកល្បងរូបភាពផ្សេង។'
          : 'Could not process QR image. Please try another photo.'
      );
    }
  };

  const handleSaveStoreConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const rate = Math.min(10000, Math.max(1000, Number(cfgDraft.khrRate) || 4100));
    const rawKhqr = (cfgDraft.khqrPayload || '').trim().slice(0, 512);
    const cleaned: OwnerQrConfig = {
      storeName: (cfgDraft.storeName.trim() || DEFAULT_OWNER_QR.storeName).slice(0, 60),
      bankName: (cfgDraft.bankName.trim() || DEFAULT_OWNER_QR.bankName).slice(0, 80),
      accountName: (cfgDraft.accountName.trim() || DEFAULT_OWNER_QR.accountName).slice(0, 80),
      accountNumber: (cfgDraft.accountNumber.trim() || DEFAULT_OWNER_QR.accountNumber).slice(0, 40),
      telegram: cfgDraft.telegram.trim().slice(0, 60),
      phone: cfgDraft.phone.trim().slice(0, 30),
      khrRate: rate,
      qrImageDataUrl: cfgDraft.qrImageDataUrl ? cfgDraft.qrImageDataUrl.slice(0, 120000) : null,
      khqrPayload: rawKhqr,
      khrAccountNumber: cfgDraft.khrAccountNumber || DEFAULT_OWNER_QR.khrAccountNumber,
      khrKhqrPayload: cfgDraft.khrKhqrPayload || DEFAULT_OWNER_QR.khrKhqrPayload,
    };

    setSavingCfg(true);
    try {
      await setDoc(doc(db, 'storeConfig', 'public'), {
        storeName: cleaned.storeName,
        bankName: cleaned.bankName,
        accountName: cleaned.accountName,
        accountNumber: cleaned.accountNumber,
        telegram: cleaned.telegram,
        phone: cleaned.phone,
        khrRate: cleaned.khrRate,
        qrImageUrl: cleaned.qrImageDataUrl || '',
        khqrPayload: cleaned.khqrPayload || '',
        updatedAt: serverTimestamp(),
      });
      onStoreConfigSaved(cleaned);
      onToast(
        lang === 'km'
          ? 'បានរក្សាទុក QR និងព័ត៌មានហាងលើ Cloud រួចរាល់!'
          : 'Store QR & info published live for all visitors!'
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'storeConfig/public');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTelegram(true);
    try {
      const res = await fetch('/api/notify-telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderCode: 'NZ-TEST-0001',
          orderType: 'topup',
          title: 'Free Fire · 100 Diamonds (Test)',
          subtitle: 'NZ STORE Bot Check',
          accountInfo: '123456789',
          paymentMethod: 'aba',
          totalUsd: 1.0,
          khrRate: cfgDraft.khrRate || 4100,
          isTest: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        configured?: boolean;
      };
      if (data.ok) {
        onToast(
          lang === 'km'
            ? 'បានផ្ញើសារសាកល្បងទៅ Telegram ជោគជ័យ! សូមឆែក Telegram អ្នក។'
            : 'Test alert sent! Check your Telegram.'
        );
      } else if (data.configured === false) {
        onToast(
          lang === 'km'
            ? 'មិនទាន់បានដាក់ TELEGRAM_BOT_TOKEN និង TELEGRAM_CHAT_ID ក្នុង Vercel ទេ។'
            : 'Please set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Vercel first.'
        );
      } else {
        onToast(
          lang === 'km'
            ? 'ផ្ញើមិនជោគជ័យ — សូមពិនិត្យ Token, Chat ID និងចុច Start លើ Bot។'
            : 'Failed to send — check your Bot Token, Chat ID, and tap Start on your Bot.'
        );
      }
    } catch {
      onToast(
        lang === 'km'
          ? 'មុខងារ Telegram ដំណើរការលើ Vercel (សូម Push ទៅ GitHub រួចសាកល្បងលើវេបសាយពិត)។'
          : 'Telegram alerts run on Vercel (push to GitHub and test on your live URL).'
      );
    } finally {
      setTestingTelegram(false);
    }
  };

  const handleUpdateOrderStatus = async (order: OrderRecord, nextStatus: OrderStatus) => {
    setUpdatingOrderId(order.id);
    const note = (noteDrafts[order.id] ?? order.adminNote ?? '').trim().slice(0, 200);
    try {
      await updateDoc(doc(db, 'orders', order.id), {
        status: nextStatus,
        adminNote: note,
        updatedAt: serverTimestamp(),
      });
      onToast(
        lang === 'km'
          ? `បានធ្វើបច្ចុប្បន្នភាពការបញ្ជាទិញ ${order.orderCode || order.id}`
          : `Updated order ${order.orderCode || order.id}`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`);
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const activeGamePackages = packagesByGame[selectedGame];

  const statusLabels: Record<OrderStatus, { km: string; en: string; color: string }> = {
    pending: { km: 'រង់ចាំពិនិត្យ', en: 'Pending', color: 'text-amber-300' },
    processing: { km: 'កំពុងបញ្ចូលពេជ្រ', en: 'Processing', color: 'text-[#22d3ee]' },
    completed: { km: 'ជោគជ័យ', en: 'Completed', color: 'text-emerald-400' },
    cancelled: { km: 'បានបោះបង់', en: 'Cancelled', color: 'text-rose-400' },
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-panel-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] bg-[#120e22] border border-white/15 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 bg-[#16112b] border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#22d3ee]" aria-hidden="true" />
            <div>
              <h2 id="admin-panel-title" className="text-base font-bold text-white">
                {lang === 'km' ? 'ផ្ទាំងគ្រប់គ្រងម្ចាស់ហាង (Admin)' : 'NZ STORE Admin Dashboard'}
              </h2>
              <p className="text-xs text-slate-400">
                {lang === 'km'
                  ? 'រាល់ការកែតម្លៃ និង QR នឹងបង្ហាញភ្លាមៗលើទូរស័ព្ទភ្ញៀវទាំងអស់'
                  : 'All price & QR changes sync live to every public customer'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSeedAllDefaults}
              disabled={seeding}
              className="inline-flex items-center gap-1.5 min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#22d3ee] bg-[#22d3ee]/10 hover:bg-[#22d3ee]/20 border border-[#22d3ee]/30 cursor-pointer disabled:opacity-50"
            >
              <Database className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {seeding
                  ? lang === 'km'
                    ? 'កំពុងរក្សាទុក...'
                    : 'Syncing...'
                  : lang === 'km'
                    ? 'ដាក់តម្លៃដើមចូល Cloud'
                    : 'Sync Default Catalog'}
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 py-3 bg-[#0e0a1b] border-b border-white/10 flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'prices' as AdminTab, label: lang === 'km' ? 'កែតម្លៃពេជ្រ' : 'Diamond Prices', Icon: Gem },
              {
                id: 'orders' as AdminTab,
                label:
                  lang === 'km'
                    ? `ការបញ្ជាទិញភ្ញៀវ (${adminOrders.length})`
                    : `Customer Orders (${adminOrders.length})`,
                Icon: Package,
              },
              {
                id: 'store' as AdminTab,
                label: lang === 'km' ? 'QR ហាង & ទំនិញ' : 'Store QR & Shop',
                Icon: QrCode,
              },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 min-h-10 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                tab === id
                  ? 'bg-[#ff1e8a] text-white'
                  : 'bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {tab === 'prices' && (
            <>
              {/* Game Filter */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#090710] border border-white/10">
                  {(['freefire', 'mlbb', 'roblox', 'capcut', 'hayday'] as GameId[]).map((gId) => (
                    <button
                      key={gId}
                      type="button"
                      onClick={() => setSelectedGame(gId)}
                      className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        selectedGame === gId
                          ? 'bg-[#22d3ee] text-[#090710]'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {GAMES[gId].name}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-slate-400 font-mono-num">
                  {activeGamePackages.length} {lang === 'km' ? 'កញ្ចប់' : 'packages'}
                </span>
              </div>

              {/* Editable Package Rows */}
              <div className="space-y-3">
                {activeGamePackages.map((pkg, idx) => {
                  const d = priceDrafts[pkg.id] || {
                    title: pkg.title,
                    bonus: pkg.bonus || '',
                    priceUsd: pkg.priceUsd.toFixed(2),
                    tagKm: pkg.tag?.km || '',
                    active: true,
                  };
                  const numPrice = parseFloat(d.priceUsd) || 0;
                  const isBusy = savingPkgId === pkg.id;

                  return (
                    <div
                      key={pkg.id}
                      className="rounded-xl bg-[#090710] border border-white/10 p-4 grid sm:grid-cols-12 gap-3 items-end"
                    >
                      <div className="sm:col-span-4 space-y-1">
                        <label className="block text-[11px] text-slate-400">
                          {lang === 'km' ? 'ឈ្មោះកញ្ចប់' : 'Package Title'}
                        </label>
                        <input
                          type="text"
                          value={d.title}
                          onChange={(e) =>
                            setPriceDrafts((prev) => ({
                              ...prev,
                              [pkg.id]: { ...d, title: e.target.value },
                            }))
                          }
                          className="w-full min-h-10 px-3 py-1.5 rounded-lg bg-[#141026] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                        />
                      </div>

                      <div className="sm:col-span-3 space-y-1">
                        <label className="block text-[11px] text-slate-400">
                          {lang === 'km' ? 'បន្ថែម / Bonus' : 'Bonus / Note'}
                        </label>
                        <input
                          type="text"
                          value={d.bonus}
                          onChange={(e) =>
                            setPriceDrafts((prev) => ({
                              ...prev,
                              [pkg.id]: { ...d, bonus: e.target.value },
                            }))
                          }
                          className="w-full min-h-10 px-3 py-1.5 rounded-lg bg-[#141026] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                        />
                      </div>

                      <div className="sm:col-span-2 space-y-1">
                        <label className="block text-[11px] text-slate-400">
                          {lang === 'km' ? 'តម្លៃ ($ USD)' : 'Price ($ USD)'}
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={d.priceUsd}
                          onChange={(e) =>
                            setPriceDrafts((prev) => ({
                              ...prev,
                              [pkg.id]: { ...d, priceUsd: e.target.value },
                            }))
                          }
                          className="w-full min-h-10 px-3 py-1.5 rounded-lg bg-[#141026] border border-white/15 text-sm font-bold text-[#22d3ee] font-mono-num focus:outline-none focus:border-[#22d3ee]"
                        />
                        <p className="text-[11px] text-slate-500 font-mono-num">
                          {formatKhr(numPrice, storeConfig.khrRate)}
                        </p>
                      </div>

                      <div className="sm:col-span-3 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSavePackage(pkg, idx)}
                          className="inline-flex items-center gap-1.5 min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <Save className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{isBusy ? '...' : lang === 'km' ? 'រក្សាទុក' : 'Save'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDeletePackage(pkg.id)}
                          aria-label="Delete package"
                          className="w-10 h-10 rounded-lg flex items-center justify-center text-slate-400 hover:text-rose-400 hover:bg-white/5 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add New Package Form */}
              <form
                onSubmit={handleAddPackage}
                className="rounded-xl bg-[#16112b] border border-[#22d3ee]/25 p-4 space-y-3"
              >
                <p className="text-xs font-bold text-[#22d3ee]">
                  {lang === 'km'
                    ? `បន្ថែមកញ្ចប់ថ្មីសម្រាប់ ${GAMES[selectedGame].name}`
                    : `Add New Package for ${GAMES[selectedGame].name}`}
                </p>
                <div className="grid sm:grid-cols-12 gap-3">
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder={lang === 'km' ? 'ឈ្មោះ (ឧ. 310 Diamonds)' : 'Title (e.g. 310 Diamonds)'}
                    className="sm:col-span-4 min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#22d3ee]"
                  />
                  <input
                    type="text"
                    value={newBonus}
                    onChange={(e) => setNewBonus(e.target.value)}
                    placeholder={lang === 'km' ? 'បន្ថែម (ឧ. +31 Bonus)' : 'Bonus (optional)'}
                    className="sm:col-span-3 min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#22d3ee]"
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    placeholder="$ USD"
                    className="sm:col-span-2 min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white font-mono-num placeholder:text-slate-500 focus:outline-none focus:border-[#22d3ee]"
                  />
                  <button
                    type="submit"
                    disabled={savingPkgId === '__new__'}
                    className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 min-h-10 px-4 py-2 rounded-lg text-xs font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>{lang === 'km' ? 'បន្ថែមកញ្ចប់' : 'Add Package'}</span>
                  </button>
                </div>
              </form>
            </>
          )}

          {tab === 'orders' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-white">
                  {lang === 'km' ? 'បញ្ជីការបញ្ជាទិញពីភ្ញៀវទាំងអស់' : 'Live Public Customer Orders'}
                </p>
                <span className="text-xs text-slate-400 font-mono-num">
                  {adminOrders.length} {lang === 'km' ? 'ការបញ្ជាទិញ' : 'orders'}
                </span>
              </div>

              {ordersLoading ? (
                <p className="text-sm text-slate-400 py-8 text-center">
                  {lang === 'km' ? 'កំពុងទាញទិន្នន័យការបញ្ជាទិញ...' : 'Loading live orders...'}
                </p>
              ) : adminOrders.length === 0 ? (
                <div className="py-12 text-center rounded-xl bg-[#090710] border border-white/10 space-y-1.5">
                  <p className="text-sm font-medium text-slate-300">
                    {lang === 'km' ? 'មិនទាន់មានការបញ្ជាទិញពីភ្ញៀវនៅឡើយទេ' : 'No customer orders yet'}
                  </p>
                  <p className="text-xs text-slate-400">
                    {lang === 'km'
                      ? 'ពេលភ្ញៀវបញ្ជាទិញលើវេបសាយ ព័ត៌មាននឹងលោតមកទីនេះភ្លាមៗ។'
                      : 'Incoming customer orders will appear here in real time.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {adminOrders.map((order) => {
                    const st = statusLabels[order.status] || statusLabels.pending;
                    const isUpdating = updatingOrderId === order.id;
                    return (
                      <article
                        key={order.id}
                        className="rounded-xl bg-[#090710] border border-white/10 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-num font-bold text-[#22d3ee]">
                              {order.orderCode || order.id}
                            </span>
                            <span className="text-slate-500">·</span>
                            <span className="text-slate-400">{order.createdAt}</span>
                          </div>
                          <span className={`font-semibold ${st.color}`}>{st[lang]}</span>
                        </div>

                        <div className="grid sm:grid-cols-2 gap-2 text-sm">
                          <div>
                            <p className="font-bold text-white">{order.title}</p>
                            <p className="text-xs text-slate-300 font-mono-num mt-0.5">
                              ID: {order.accountInfo}
                            </p>
                            <p className="text-xs text-slate-400 mt-0.5">
                              {order.customerEmail || (lang === 'km' ? 'ភ្ញៀវទិញផ្ទាល់' : 'Guest Buyer')}
                              {order.customerContact ? ` · ${order.customerContact}` : ''}
                            </p>
                          </div>
                          <div className="sm:text-right">
                            <p className="text-lg font-extrabold text-white font-mono-num">
                              {formatUsd(order.totalUsd)}
                            </p>
                            <p className="text-xs text-slate-400 font-mono-num">
                              {formatKhr(order.totalUsd, storeConfig.khrRate)} ·{' '}
                              {order.paymentMethod.toUpperCase()}
                            </p>
                          </div>
                        </div>

                        <div className="pt-3 border-t border-white/10 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <input
                            type="text"
                            value={noteDrafts[order.id] ?? order.adminNote ?? ''}
                            onChange={(e) =>
                              setNoteDrafts((prev) => ({ ...prev, [order.id]: e.target.value }))
                            }
                            placeholder={
                              lang === 'km'
                                ? 'កំណត់ចំណាំ ឬកូដ Gift Card ផ្ញើឱ្យភ្ញៀវ...'
                                : 'Admin note or Gift Card PIN code for customer...'
                            }
                            className="flex-1 min-h-9 px-3 py-1.5 rounded-lg bg-[#141026] border border-white/15 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#22d3ee]"
                          />
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleUpdateOrderStatus(order, 'processing')}
                              className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#22d3ee] bg-[#22d3ee]/10 hover:bg-[#22d3ee]/20 cursor-pointer whitespace-nowrap"
                            >
                              {lang === 'km' ? 'កំពុងបញ្ចូល' : 'Processing'}
                            </button>
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleUpdateOrderStatus(order, 'completed')}
                              className="inline-flex items-center gap-1 min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 cursor-pointer whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>{lang === 'km' ? 'ជោគជ័យ' : 'Complete'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() => handleUpdateOrderStatus(order, 'cancelled')}
                              className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 cursor-pointer whitespace-nowrap"
                            >
                              {lang === 'km' ? 'បោះបង់' : 'Cancel'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'store' && (
            <div className="space-y-8">
              {/* Store QR & Contact Settings */}
              <form onSubmit={handleSaveStoreConfig} className="space-y-5">
                <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-xl bg-[#090710] border border-white/10">
                  <div className="w-32 h-32 rounded-xl bg-white p-2 flex items-center justify-center shrink-0 overflow-hidden">
                    {cfgDraft.qrImageDataUrl ? (
                      <img
                        src={cfgDraft.qrImageDataUrl}
                        alt="Store QR Preview"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="text-center text-slate-500 space-y-1">
                        <QrCode className="w-8 h-8 mx-auto text-slate-400" />
                        <p className="text-[11px] font-medium">Default QR</p>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 space-y-2.5 text-center sm:text-left">
                    <p className="text-sm font-bold text-white">
                      {lang === 'km'
                        ? 'រូបភាព KHQR / ABA កុងធនាគាររបស់ហាង'
                        : 'Public Store KHQR / Bank QR Code'}
                    </p>
                    <p className="text-xs text-slate-300 leading-[1.7]">
                      {lang === 'km'
                        ? 'ផ្ទុកឡើងរូប QR របស់អ្នក ហើយចុច «រក្សាទុក» ដើម្បីឱ្យភ្ញៀវគ្រប់គ្នាមើលឃើញ QR នេះពេលទូទាត់។'
                        : 'Upload your QR code and save — every public customer will see this QR at checkout.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                      <label className="inline-flex items-center gap-2 min-h-10 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer">
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{lang === 'km' ? 'ផ្ទុករូប QR' : 'Upload QR'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleQrFileUpload}
                          className="sr-only"
                        />
                      </label>
                      {cfgDraft.qrImageDataUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setCfgDraft((p) => ({ ...p, qrImageDataUrl: null, khqrPayload: '' }))
                          }
                          className="min-h-10 px-3 py-2 rounded-lg text-xs font-medium text-slate-300 bg-white/5 hover:bg-white/10 cursor-pointer"
                        >
                          {lang === 'km' ? 'ដករូបចេញ' : 'Remove'}
                        </button>
                      )}
                    </div>
                    {isValidKhqrPayload(cfgDraft.khqrPayload || '') ? (
                      <p className="text-xs font-semibold text-emerald-400">
                        {lang === 'km'
                          ? '✓ KHQR លោតទឹកប្រាក់អូតូ ដំណើរការ — ពេលភ្ញៀវស្កេន នឹងលោតតម្លៃពិតដោយស្វ័យប្រវត្តិ'
                          : '✓ Auto-Amount KHQR active — scans automatically with exact order price'}
                      </p>
                    ) : (
                      <p className="text-xs text-amber-300/90 leading-[1.6]">
                        {lang === 'km'
                          ? 'គន្លឹះ៖ ផ្ទុករូប KHQR ស្អាតដែល Save ផ្ទាល់ពីកម្មវិធី ABA / Bakong (គ្មាន Sticker បាំង) ដើម្បីឱ្យភ្ញៀវស្កេនលោតទឹកប្រាក់អូតូ។'
                          : 'Tip: Upload a clean KHQR saved directly from ABA / Bakong (without stickers) to enable automatic order amounts.'}
                      </p>
                    )}
                    {qrError && <p className="text-xs text-rose-400">{qrError}</p>}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      {lang === 'km' ? 'ឈ្មោះហាង' : 'Store Name'}
                    </label>
                    <input
                      type="text"
                      value={cfgDraft.storeName}
                      onChange={(e) => setCfgDraft((p) => ({ ...p, storeName: e.target.value }))}
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      {lang === 'km' ? 'ឈ្មោះធនាគារ' : 'Bank Name'}
                    </label>
                    <input
                      type="text"
                      value={cfgDraft.bankName}
                      onChange={(e) => setCfgDraft((p) => ({ ...p, bankName: e.target.value }))}
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      {lang === 'km' ? 'ឈ្មោះគណនី' : 'Account Name'}
                    </label>
                    <input
                      type="text"
                      value={cfgDraft.accountName}
                      onChange={(e) => setCfgDraft((p) => ({ ...p, accountName: e.target.value }))}
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      {lang === 'km' ? 'លេខគណនី' : 'Account Number'}
                    </label>
                    <input
                      type="text"
                      value={cfgDraft.accountNumber}
                      onChange={(e) => setCfgDraft((p) => ({ ...p, accountNumber: e.target.value }))}
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white font-mono-num focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      Telegram Support
                    </label>
                    <input
                      type="text"
                      value={cfgDraft.telegram}
                      onChange={(e) => setCfgDraft((p) => ({ ...p, telegram: e.target.value }))}
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      {lang === 'km' ? 'លេខទូរស័ព្ទទំនាក់ទំនង' : 'Contact Phone'}
                    </label>
                    <input
                      type="text"
                      value={cfgDraft.phone}
                      onChange={(e) => setCfgDraft((p) => ({ ...p, phone: e.target.value }))}
                      placeholder={lang === 'km' ? 'ឧ. 012 345 678' : 'e.g. 012 345 678'}
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white font-mono-num placeholder:text-slate-500 focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-slate-300">
                      {lang === 'km' ? 'អត្រាប្តូរប្រាក់ (1$ = ? ៛)' : 'KHR Rate (per $1)'}
                    </label>
                    <input
                      type="number"
                      min={1000}
                      max={10000}
                      step={50}
                      value={cfgDraft.khrRate}
                      onChange={(e) =>
                        setCfgDraft((p) => ({ ...p, khrRate: Number(e.target.value) || 4100 }))
                      }
                      className="w-full min-h-10 px-3 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white font-mono-num focus:outline-none focus:border-[#22d3ee]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3">
                  <button
                    type="button"
                    disabled={testingTelegram}
                    onClick={handleTestTelegram}
                    className="inline-flex items-center gap-2 min-h-11 px-4 py-2.5 rounded-xl text-xs font-bold text-[#22d3ee] bg-[#22d3ee]/10 hover:bg-[#22d3ee]/20 border border-[#22d3ee]/30 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {testingTelegram
                        ? lang === 'km'
                          ? 'កំពុងផ្ញើសាកល្បង...'
                          : 'Sending Test...'
                        : lang === 'km'
                          ? 'សាកល្បងសារ Telegram'
                          : 'Test Telegram Alert'}
                    </span>
                  </button>
                  <button
                    type="submit"
                    disabled={savingCfg}
                    className="inline-flex items-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {savingCfg
                        ? lang === 'km'
                          ? 'កំពុងរក្សាទុក...'
                          : 'Saving...'
                        : lang === 'km'
                          ? 'រក្សាទុកព័ត៌មានហាងលើ Cloud'
                          : 'Save Public Store Settings'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Online Shop Product Prices */}
              <div className="pt-6 border-t border-white/10 space-y-3">
                <div className="flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-[#22d3ee]" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-white">
                    {lang === 'km' ? 'កែតម្លៃទំនិញអនឡាញ' : 'Edit Online Shop Prices'}
                  </h3>
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  {products.map((prod, idx) => (
                    <div
                      key={prod.id}
                      className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#090710] border border-white/10"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">
                          {prod.name[lang]}
                        </p>
                        <p className="text-xs text-slate-400">{prod.category[lang]}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          type="number"
                          step="0.1"
                          min="0.1"
                          value={prodPriceDrafts[prod.id] ?? prod.priceUsd.toFixed(2)}
                          onChange={(e) =>
                            setProdPriceDrafts((prev) => ({
                              ...prev,
                              [prod.id]: e.target.value,
                            }))
                          }
                          className="w-20 min-h-9 px-2.5 py-1 rounded-lg bg-[#141026] border border-white/15 text-sm font-bold text-[#22d3ee] font-mono-num"
                        />
                        <button
                          type="button"
                          disabled={savingProdId === prod.id}
                          onClick={() => handleSaveProductPrice(prod, idx)}
                          className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-[#ff1e8a] hover:bg-[#d9046c] cursor-pointer"
                        >
                          {savingProdId === prod.id ? '...' : lang === 'km' ? 'រក្សា' : 'Save'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
