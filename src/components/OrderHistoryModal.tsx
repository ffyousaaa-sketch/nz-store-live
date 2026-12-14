import { useEffect, useState } from 'react';
import { History, LogIn, Search, X } from 'lucide-react';
import { User } from 'firebase/auth';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { formatKhr, formatUsd, Lang, OrderRecord, OrderStatus } from '../data/storeData';

interface OrderHistoryModalProps {
  open: boolean;
  lang: Lang;
  user: User | null;
  orders: OrderRecord[];
  khrRate: number;
  onSignIn: () => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const STATUS_META: Record<OrderStatus, { km: string; en: string; color: string }> = {
  pending: { km: 'រង់ចាំពិនិត្យ', en: 'Pending Review', color: 'text-amber-300' },
  processing: { km: 'កំពុងបញ្ចូលពេជ្រ', en: 'Delivering', color: 'text-[#22d3ee]' },
  completed: { km: 'បានបញ្ចូលជោគជ័យ', en: 'Completed', color: 'text-emerald-400' },
  cancelled: { km: 'បានបោះបង់', en: 'Cancelled', color: 'text-rose-400' },
};

export function OrderHistoryModal({
  open,
  lang,
  user,
  orders,
  khrRate,
  onSignIn,
  onClose,
  onToast,
}: OrderHistoryModalProps) {
  const [queryText, setQueryText] = useState('');
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const filtered = orders.filter((order) => {
    const q = queryText.trim().toLowerCase();
    if (!q) return true;
    return (
      order.id.toLowerCase().includes(q) ||
      order.accountInfo.toLowerCase().includes(q) ||
      order.title.toLowerCase().includes(q)
    );
  });

  const handleCancelOrder = async (orderId: string) => {
    setCancellingId(orderId);
    try {
      await updateDoc(doc(db, 'orders', orderId), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      onToast(lang === 'km' ? 'បានបោះបង់ការបញ្ជាទិញ' : 'Order cancelled');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${orderId}`);
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="order-history-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md h-full bg-[#120e22] border-l border-white/15 flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#22d3ee]" aria-hidden="true" />
            <h2 id="order-history-title" className="text-base font-bold text-white">
              {lang === 'km' ? 'ប្រវត្តិការបញ្ជាទិញរបស់អ្នក' : 'My Orders'}
            </h2>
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

        {!user && orders.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
            <p className="text-sm text-slate-300 leading-[1.7]">
              {lang === 'km'
                ? 'មិនទាន់មានប្រវត្តិការបញ្ជាទិញលើឧបករណ៍នេះទេ។ អ្នកអាចបញ្ជាទិញភ្លាមៗ ឬចូលគណនី Google ដើម្បីតាមដានលើគ្រប់ឧបករណ៍។'
                : 'No orders on this device yet. Place an order anytime or sign in with Google for cross-device tracking.'}
            </p>
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-[#090710] bg-[#22d3ee] hover:bg-[#06b6d4] cursor-pointer"
            >
              <LogIn className="w-4 h-4" aria-hidden="true" />
              <span>{lang === 'km' ? 'ចូលគណនី Google' : 'Sign in with Google'}</span>
            </button>
          </div>
        ) : (
          <>
            {!user && (
              <div className="px-6 py-3 bg-[#16112b] border-b border-white/10 flex items-center justify-between gap-3">
                <p className="text-xs text-slate-300">
                  {lang === 'km'
                    ? 'បង្ហាញការបញ្ជាទិញលើឧបករណ៍នេះ'
                    : 'Showing orders placed on this device'}
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="text-xs font-semibold text-[#22d3ee] hover:underline shrink-0 cursor-pointer"
                >
                  {lang === 'km' ? 'ចូល Google' : 'Sign in'}
                </button>
              </div>
            )}
            <div className="px-6 py-4 border-b border-white/10">
              <div className="relative">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={queryText}
                  onChange={(e) => setQueryText(e.target.value)}
                  placeholder={
                    lang === 'km' ? 'ស្វែងរកតាមលេខកូដ ឬ UID...' : 'Search by Order ID or Player UID...'
                  }
                  className="w-full min-h-10 pl-10 pr-3.5 py-2 rounded-lg bg-[#090710] border border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#22d3ee]"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              {filtered.length === 0 ? (
                <div className="py-16 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-300">
                    {lang === 'km' ? 'មិនទាន់មានប្រវត្តិការបញ្ជាទិញទេ' : 'No orders found'}
                  </p>
                  <p className="text-xs text-slate-400">
                    {lang === 'km'
                      ? 'រាល់ការបញ្ជាទិញរបស់អ្នកនឹងបង្ហាញនៅទីនេះដោយស្វ័យប្រវត្តិ។'
                      : 'Your top-ups and online purchases will appear here.'}
                  </p>
                </div>
              ) : (
                filtered.map((order) => {
                  const st = STATUS_META[order.status] || STATUS_META.pending;
                  return (
                    <article
                      key={order.id}
                      className="rounded-xl bg-[#090710] border border-white/10 p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono-num font-semibold text-[#22d3ee]">
                          {order.orderCode || order.id}
                        </span>
                        <span className={`font-semibold ${st.color}`}>{st[lang]}</span>
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-white">{order.title}</h3>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {order.subtitle} · {order.accountInfo}
                        </p>
                      </div>
                      {order.adminNote && (
                        <div className="px-3 py-2 rounded-lg bg-[#16112b] border border-[#22d3ee]/25 text-xs text-slate-200">
                          <span className="text-[#22d3ee] font-semibold">
                            {lang === 'km' ? 'សារពីហាង៖ ' : 'Store Note: '}
                          </span>
                          <span className="font-mono-num">{order.adminNote}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs">
                        <span className="text-slate-400">{order.createdAt}</span>
                        <div className="flex items-center gap-3">
                          <span className="font-mono-num font-bold text-white">
                            {formatUsd(order.totalUsd)} · {formatKhr(order.totalUsd, khrRate)}
                          </span>
                          {user && order.status === 'pending' && order.customerUid === user.uid && (
                            <button
                              type="button"
                              disabled={cancellingId === order.id}
                              onClick={() => handleCancelOrder(order.id)}
                              className="text-rose-400 hover:text-rose-300 font-semibold cursor-pointer"
                            >
                              {lang === 'km' ? 'បោះបង់' : 'Cancel'}
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
