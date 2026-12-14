import {
  CreditCard,
  Fan,
  Hand,
  Headphones,
  Minus,
  Monitor,
  Plus,
  ShoppingBag,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  CartItem,
  formatKhr,
  formatUsd,
  Lang,
  ShopProduct,
} from '../data/storeData';

interface ShopCatalogProps {
  lang: Lang;
  products: ShopProduct[];
  khrRate: number;
  cart: CartItem[];
  onAddToCart: (product: ShopProduct) => void;
  onUpdateQty: (productId: string, delta: number) => void;
  onRemoveItem: (productId: string) => void;
  onCheckoutCart: () => void;
}

function ProductVisual({ iconKey }: { iconKey: ShopProduct['iconKey'] }) {
  const map = {
    cooler: { Icon: Fan, gradient: 'from-[#22d3ee]/20 via-[#161129] to-[#0f0b1f]', accent: 'text-[#22d3ee]' },
    earbuds: { Icon: Headphones, gradient: 'from-[#ff1e8a]/20 via-[#161129] to-[#0f0b1f]', accent: 'text-[#ff5ca8]' },
    sleeves: { Icon: Hand, gradient: 'from-violet-500/20 via-[#161129] to-[#0f0b1f]', accent: 'text-violet-300' },
    mousepad: { Icon: Monitor, gradient: 'from-cyan-500/20 via-[#161129] to-[#0f0b1f]', accent: 'text-cyan-300' },
    giftcard: { Icon: CreditCard, gradient: 'from-amber-400/20 via-[#161129] to-[#0f0b1f]', accent: 'text-amber-300' },
    stand: { Icon: Smartphone, gradient: 'from-pink-500/20 via-[#161129] to-[#0f0b1f]', accent: 'text-pink-300' },
  };
  const { Icon, gradient, accent } = map[iconKey];

  return (
    <div
      className={`aspect-4/3 w-full rounded-xl bg-gradient-to-br ${gradient} border border-white/5 flex items-center justify-center relative overflow-hidden`}
    >
      <div
        aria-hidden="true"
        className="w-28 h-28 rounded-full bg-white/[0.03] border border-white/10 flex items-center justify-center"
      >
        <Icon className={`w-11 h-11 ${accent}`} strokeWidth={1.6} />
      </div>
    </div>
  );
}

export function ShopCatalog({
  lang,
  products,
  khrRate,
  cart,
  onAddToCart,
  onUpdateQty,
  onRemoveItem,
  onCheckoutCart,
}: ShopCatalogProps) {
  const totalUsd = cart.reduce((sum, item) => sum + item.product.priceUsd * item.quantity, 0);
  const totalCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <div className="grid lg:grid-cols-12 gap-6 items-start">
      {/* Left 8 cols: Product Grid */}
      <div className="lg:col-span-8 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-white leading-[1.45]">
              {lang === 'km' ? 'ទំនិញអនឡាញ និងឧបករណ៍លេងហ្គេម' : 'Online Gaming Gear & Digital Cards'}
            </h2>
            <p className="text-sm text-slate-300 mt-1">
              {lang === 'km'
                ? 'ដឹកជញ្ជូនរហ័សនៅភ្នំពេញ និងតាមខេត្ត · ទូទាត់តាម KHQR ឬធនាគារ'
                : 'Fast nationwide delivery across Cambodia · Pay via KHQR or Bank Transfer'}
            </p>
          </div>
          <span className="text-xs text-slate-400 font-mono-num">
            {products.length} {lang === 'km' ? 'មុខទំនិញ' : 'items'}
          </span>
        </div>

        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-5">
          {products.map((product) => {
            const inCart = cart.find((c) => c.product.id === product.id);
            return (
              <article
                key={product.id}
                className="surface-elevated rounded-2xl p-4 flex flex-col justify-between gap-4 hover:-translate-y-0.5 transition-transform"
              >
                <div className="space-y-3.5">
                  <ProductVisual iconKey={product.iconKey} />
                  <div className="space-y-1.5">
                    <p className="text-xs text-slate-400 font-medium">
                      {product.category[lang]}
                    </p>
                    <h3 className="text-base font-semibold text-white leading-[1.5]">
                      {product.name[lang]}
                    </h3>
                    <p className="text-xs text-slate-300 leading-[1.7]">
                      {product.description[lang]}
                    </p>
                  </div>
                </div>

                <div className="pt-3 border-t border-white/10 space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-lg font-bold text-[#22d3ee] font-mono-num">
                      {formatUsd(product.priceUsd)}
                    </span>
                    <span className="text-xs text-slate-400 font-mono-num">
                      {formatKhr(product.priceUsd, khrRate)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">{product.stockText[lang]}</p>

                  {inCart ? (
                    <div className="flex items-center justify-between gap-2 bg-[#100c1d] border border-[#22d3ee]/40 rounded-lg p-1">
                      <button
                        type="button"
                        onClick={() => onUpdateQty(product.id, -1)}
                        aria-label="Decrease quantity"
                        className="w-9 h-9 rounded-md flex items-center justify-center text-white hover:bg-white/10 cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="text-sm font-semibold text-white font-mono-num">
                        {inCart.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateQty(product.id, 1)}
                        aria-label="Increase quantity"
                        className="w-9 h-9 rounded-md flex items-center justify-center text-white hover:bg-white/10 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onAddToCart(product)}
                      className="w-full min-h-10 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-white/10 hover:bg-[#ff1e8a] border border-white/10 hover:border-[#ff1e8a] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {lang === 'km' ? 'បន្ថែមចូលកន្ត្រក' : 'Add to Cart'}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {/* Right 4 cols: Sticky Cart Summary */}
      <aside className="lg:col-span-4 lg:sticky lg:top-24 surface-panel rounded-2xl p-6 space-y-5">
        <div className="flex items-center justify-between gap-2 pb-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="w-5 h-5 text-[#ff5ca8]" aria-hidden="true" />
            <h3 className="text-base font-bold text-white">
              {lang === 'km' ? 'កន្ត្រកទំនិញរបស់អ្នក' : 'Your Shopping Cart'}
            </h3>
          </div>
          <span className="text-xs font-mono-num text-slate-300">
            {totalCount} {lang === 'km' ? 'មុខ' : 'items'}
          </span>
        </div>

        {cart.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-300">
              {lang === 'km' ? 'មិនទាន់មានទំនិញក្នុងកន្ត្រកនៅឡើយទេ' : 'Your cart is currently empty'}
            </p>
            <p className="text-xs text-slate-400">
              {lang === 'km'
                ? 'សូមចុចជ្រើសរើសទំនិញពីបញ្ជីខាងឆ្វេង ដើម្បីបញ្ជាទិញ។'
                : 'Select any item from the catalog to begin checkout.'}
            </p>
          </div>
        ) : (
          <>
            <ul className="space-y-3 max-h-72 overflow-y-auto pr-1">
              {cart.map((item) => (
                <li
                  key={item.product.id}
                  className="flex items-start justify-between gap-3 pb-3 border-b border-white/10 last:border-b-0 last:pb-0"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-semibold text-white truncate">
                      {item.product.name[lang]}
                    </p>
                    <p className="text-xs text-slate-400 font-mono-num">
                      {item.quantity} × {formatUsd(item.product.priceUsd)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-semibold text-[#22d3ee] font-mono-num">
                      {formatUsd(item.product.priceUsd * item.quantity)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.product.id)}
                      aria-label="Remove item"
                      className="w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-rose-400 hover:bg-white/5 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="pt-4 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-300">{lang === 'km' ? 'ថ្លៃដឹកជញ្ជូន' : 'Delivery'}</span>
                <span className="text-emerald-400 font-medium">
                  {totalUsd >= 20 ? (lang === 'km' ? 'ឥតគិតថ្លៃ' : 'Free') : '$1.50'}
                </span>
              </div>
              <div className="flex items-baseline justify-between pt-2 border-t border-white/10">
                <span className="text-sm font-semibold text-white">
                  {lang === 'km' ? 'សរុបត្រូវបង់' : 'Total Due'}
                </span>
                <div className="text-right">
                  <p className="text-xl font-extrabold text-white font-mono-num">
                    {formatUsd(totalUsd + (totalUsd >= 20 ? 0 : 1.5))}
                  </p>
                  <p className="text-xs text-slate-400 font-mono-num">
                    {formatKhr(totalUsd + (totalUsd >= 20 ? 0 : 1.5), khrRate)}
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onCheckoutCart}
              className="w-full min-h-12 px-5 py-3 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer"
            >
              {lang === 'km' ? 'បន្តទៅទូទាត់ប្រាក់តាម KHQR' : 'Proceed to KHQR Checkout'}
            </button>
          </>
        )}
      </aside>
    </div>
  );
}
