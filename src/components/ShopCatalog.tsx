import { ArrowRight, PackageX } from 'lucide-react';
import { CartItem, Lang, ShopProduct } from '../data/storeData';

interface ShopCatalogProps {
  lang: Lang;
  products: ShopProduct[];
  khrRate: number;
  cart: CartItem[];
  onAddToCart: (product: ShopProduct) => void;
  onUpdateQty: (productId: string, delta: number) => void;
  onRemoveItem: (productId: string) => void;
  onCheckoutCart: () => void;
  onGoTopup?: () => void;
}

export function ShopCatalog({ lang, onGoTopup }: ShopCatalogProps) {
  return (
    <div className="surface-panel rounded-2xl p-8 sm:p-12 text-center border border-white/10">
      <div className="max-w-md mx-auto flex flex-col items-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#ff1e8a]/20 to-[#22d3ee]/15 border border-white/15 flex items-center justify-center">
          <PackageX className="w-8 h-8 text-[#ff5ca8]" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-300">
            {lang === 'km' ? 'មិនទាន់មានស្តុក' : 'Out of Stock'}
          </p>
          <h2 className="text-xl sm:text-2xl font-extrabold text-white leading-[1.4]">
            {lang === 'km'
              ? 'ទំនិញអនឡាញមិនទាន់មានស្តុកទេ'
              : 'Online Shop Items Are Currently Out of Stock'}
          </h2>
          <p className="text-sm text-slate-300 leading-[1.75]">
            {lang === 'km'
              ? 'ទំនិញ និងឧបករណ៍លេងហ្គេមកំពុងត្រៀមនាំចូលស្តុកថ្មីឆាប់ៗនេះ។ បច្ចុប្បន្នលោកអ្នកអាចបញ្ចូលពេជ្រ Free Fire, Mobile Legends និង Robux បានធម្មតា ២៤/៧។'
              : 'Online gaming gear and physical items are currently out of stock and will be restocked soon. Meanwhile, Free Fire, Mobile Legends, and Roblox top-ups are open 24/7.'}
          </p>
        </div>

        {onGoTopup && (
          <button
            type="button"
            onClick={onGoTopup}
            className="mt-2 inline-flex items-center justify-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer"
          >
            <span>{lang === 'km' ? 'ទៅបញ្ចូលពេជ្រហ្គេម' : 'Go to Game Top-Up'}</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
