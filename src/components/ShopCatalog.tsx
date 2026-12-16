import { ArrowLeft, ShoppingBag } from 'lucide-react';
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
  onGoTopup: () => void;
}

export function ShopCatalog({ lang, onGoTopup }: ShopCatalogProps) {
  return (
    <div className="surface-panel rounded-2xl p-8 sm:p-12 text-center space-y-5 max-w-2xl mx-auto">
      <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-[#ff1e8a]/25 to-[#22d3ee]/20 border border-white/15 flex items-center justify-center">
        <ShoppingBag className="w-8 h-8 text-[#ff5ca8]" aria-hidden="true" />
      </div>
      <div className="space-y-2">
        <h2 className="text-xl sm:text-2xl font-extrabold text-white">
          {lang === 'km' ? 'ទំនិញអនឡាញមិនទាន់មានស្តុក' : 'Online Shop Currently Out of Stock'}
        </h2>
        <p className="text-sm text-slate-400 leading-[1.8] max-w-md mx-auto">
          {lang === 'km'
            ? 'សូមអភ័យទោស ទំនិញអនឡាញកំពុងរៀបចំស្តុកថ្មី។ បច្ចុប្បន្នអ្នកអាចបញ្ចូលពេជ្រ Free Fire, Mobile Legends, Roblox, CapCut Pro និង Hay Day បានធម្មតា។'
            : 'Sorry, online shop items are currently being restocked. You can still top up Free Fire, Mobile Legends, Roblox, CapCut Pro, and Hay Day right now.'}
        </p>
      </div>
      <div>
        <button
          type="button"
          onClick={onGoTopup}
          className="inline-flex items-center justify-center gap-2 min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-[#ff1e8a] hover:bg-[#d9046c] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>{lang === 'km' ? 'ត្រឡប់ទៅបញ្ចូលពេជ្រហ្គេម' : 'Back to Game Top-Up'}</span>
        </button>
      </div>
    </div>
  );
}
