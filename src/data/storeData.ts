export type Lang = 'km' | 'en';
export type GameId = 'freefire' | 'mlbb' | 'roblox';
export type ActiveTab = GameId | 'shop';
export type PaymentMethodId = 'khqr' | 'aba' | 'acleda' | 'wing';

export type OrderStatus = 'pending' | 'processing' | 'completed' | 'cancelled';

export interface DiamondPackage {
  id: string;
  title: string;
  bonus?: string;
  priceUsd: number;
  tag?: { km: string; en: string };
  active?: boolean;
}

export interface GameConfig {
  id: GameId;
  name: string;
  shortName: string;
  currencyName: { km: string; en: string };
  deliveryTime: { km: string; en: string };
  banner: string;
  bannerAlt: string;
  accentHex: string;
  requiresZone: boolean;
  isUsername?: boolean;
  idPlaceholder: { km: string; en: string };
  zonePlaceholder?: { km: string; en: string };
  helperText: { km: string; en: string };
  packages: DiamondPackage[];
}

export interface ShopProduct {
  id: string;
  name: { km: string; en: string };
  category: { km: string; en: string };
  description: { km: string; en: string };
  priceUsd: number;
  stockText: { km: string; en: string };
  iconKey: 'cooler' | 'earbuds' | 'sleeves' | 'mousepad' | 'giftcard' | 'stand';
}

export interface CartItem {
  product: ShopProduct;
  quantity: number;
}

export interface OwnerQrConfig {
  storeName: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  telegram: string;
  phone: string;
  khrRate: number;
  qrImageDataUrl: string | null;
  khqrPayload?: string;
}

export interface OrderRecord {
  id: string;
  orderCode?: string;
  customerUid?: string;
  customerEmail?: string;
  customerContact?: string;
  createdAt: string;
  type: 'topup' | 'shop';
  title: string;
  subtitle: string;
  accountInfo: string;
  paymentMethod: PaymentMethodId;
  totalUsd: number;
  status: OrderStatus;
  hasSlip: boolean;
  adminNote?: string;
}

export const KHR_RATE = 4100;

const STORE_HERO_BANNER = '/assets/aistudio/file_00000000df048211a114ea2e79e13841_a86bd6d8.png';

export const GAME_BANNERS: Record<GameId, string> = {
  freefire: STORE_HERO_BANNER,
  mlbb: STORE_HERO_BANNER,
  roblox: STORE_HERO_BANNER,
};

export const GAME_AVATARS: Record<GameId, string> = {
  freefire: '/assets/aistudio/Screenshot_20261214_164010_One_UI_Home_87ebbe06.jpg',
  mlbb: '/assets/aistudio/Screenshot_20261214_164028_One_UI_Home_056d0dc7.jpg',
  roblox: '/assets/aistudio/Screenshot_20261214_163936_One_UI_Home_684b2215.jpg',
};

export const GAME_AVATAR_CLASS: Record<GameId, string> = {
  freefire: 'w-full h-full object-cover object-center scale-[1.15]',
  mlbb: 'w-full h-full object-cover object-center scale-[1.16]',
  roblox: 'w-full h-full object-cover object-center scale-[1.2]',
};

export const GAMES: Record<GameId, GameConfig> = {
  freefire: {
    id: 'freefire',
    name: 'Free Fire',
    shortName: 'Free Fire',
    currencyName: { km: 'ពេជ្រ Free Fire', en: 'Free Fire Diamonds' },
    deliveryTime: { km: 'ចូលភ្លាមៗ ១ – ៣ នាទី', en: 'Instant 1–3 min delivery' },
    banner: GAME_BANNERS.freefire,
    bannerAlt: 'រូបភាពពេជ្រ Free Fire របស់ NZ STORE',
    accentHex: '#ff5ca8',
    requiresZone: false,
    idPlaceholder: { km: 'បញ្ចូល Player UID (ឧ. 1849203841)', en: 'Enter Player UID (e.g. 1849203841)' },
    helperText: {
      km: 'ចូលក្នុងហ្គេម Free Fire ហើយចុចលើ Profile ខាងឆ្វេងលើ ដើម្បីចម្លងលេខ UID របស់អ្នក។',
      en: 'Open Free Fire and tap your top-left Profile avatar to copy your numeric Player UID.',
    },
    packages: [
      { id: 'ff-100', title: '100 Diamonds', bonus: '+10 Bonus', priceUsd: 1.15 },
      { id: 'ff-210', title: '210 Diamonds', bonus: '+21 Bonus', priceUsd: 2.15 },
      {
        id: 'ff-530',
        title: '530 Diamonds',
        bonus: '+53 Bonus',
        priceUsd: 5.1,
        tag: { km: 'ពេញនិយម', en: 'Popular' },
      },
      { id: 'ff-1080', title: '1,080 Diamonds', bonus: '+108 Bonus', priceUsd: 10.0 },
      {
        id: 'ff-2200',
        title: '2,200 Diamonds',
        bonus: '+220 Bonus',
        priceUsd: 19.8,
        tag: { km: 'ចំណេញខ្លាំង', en: 'Best Value' },
      },
      { id: 'ff-weekly', title: 'Weekly Membership', bonus: '450 Diamonds Total', priceUsd: 1.95 },
      { id: 'ff-monthly', title: 'Monthly Membership', bonus: '2,600 Diamonds Total', priceUsd: 9.6 },
      { id: 'ff-evo', title: 'Evo Access 30 Days', bonus: 'Special Pass', priceUsd: 2.8 },
    ],
  },
  mlbb: {
    id: 'mlbb',
    name: 'Mobile Legends',
    shortName: 'Mobile Legends',
    currencyName: { km: 'ពេជ្រ Mobile Legends', en: 'MLBB Diamonds' },
    deliveryTime: { km: 'ចូលភ្លាមៗ ១ – ៣ នាទី', en: 'Instant 1–3 min delivery' },
    banner: GAME_BANNERS.mlbb,
    bannerAlt: 'រូបភាពពេជ្រ Mobile Legends របស់ NZ STORE',
    accentHex: '#22d3ee',
    requiresZone: true,
    idPlaceholder: { km: 'User ID (ឧ. 123456789)', en: 'User ID (e.g. 123456789)' },
    zonePlaceholder: { km: 'Zone ID (ឧ. 2345)', en: 'Zone ID (e.g. 2345)' },
    helperText: {
      km: 'ចុចលើរូប Profile ក្នុង Mobile Legends រួចមើលលេខ ID និងលេខក្នុងវង់ក្រចក (Zone ID)។',
      en: 'Tap your MLBB Profile icon to find your User ID and 4-digit Zone ID in parentheses.',
    },
    packages: [
      { id: 'ml-86', title: '86 Diamonds', bonus: '78 + 8 Bonus', priceUsd: 1.45 },
      { id: 'ml-172', title: '172 Diamonds', bonus: '156 + 16 Bonus', priceUsd: 2.85 },
      {
        id: 'ml-257',
        title: '257 Diamonds',
        bonus: '234 + 23 Bonus',
        priceUsd: 4.25,
        tag: { km: 'ពេញនិយម', en: 'Popular' },
      },
      { id: 'ml-706', title: '706 Diamonds', bonus: '625 + 81 Bonus', priceUsd: 11.2 },
      { id: 'ml-1412', title: '1,412 Diamonds', bonus: '1,250 + 162 Bonus', priceUsd: 22.1 },
      {
        id: 'ml-2195',
        title: '2,195 Diamonds',
        bonus: '1,860 + 335 Bonus',
        priceUsd: 33.5,
        tag: { km: 'ចំណេញខ្លាំង', en: 'Best Value' },
      },
      {
        id: 'ml-wdp',
        title: 'Weekly Diamond Pass',
        bonus: '220 Diamonds + Starlight Pts',
        priceUsd: 1.75,
        tag: { km: 'លក់ដាច់បំផុត', en: 'Top Seller' },
      },
      { id: 'ml-starlight', title: 'Starlight Card', bonus: 'Monthly Pass', priceUsd: 5.2 },
    ],
  },
  roblox: {
    id: 'roblox',
    name: 'Roblox',
    shortName: 'Roblox',
    currencyName: { km: 'Robux និងកាត Roblox', en: 'Roblox Robux & Cards' },
    deliveryTime: { km: 'ផ្ញើកូដ ឬបញ្ចូល ៥ – ១៥ នាទី', en: 'Delivered in 5–15 mins' },
    banner: GAME_BANNERS.roblox,
    bannerAlt: 'រូបភាព Robux និងកាត Roblox របស់ NZ STORE',
    accentHex: '#c084fc',
    requiresZone: false,
    isUsername: true,
    idPlaceholder: { km: 'ឈ្មោះគណនី Roblox (ឧ. @NokorPlayer)', en: 'Roblox Username (e.g. @NokorPlayer)' },
    helperText: {
      km: 'បញ្ចូលឈ្មោះ Username ពិតប្រាកដ (@username)។ សម្រាប់ Gift Card កូដនឹងផ្ញើជូនតាមវិក្កយបត្រ និង Telegram។',
      en: 'Enter your exact Roblox @username. Gift Card PIN codes appear immediately on your order receipt.',
    },
    packages: [
      { id: 'rbx-400', title: '400 Robux', bonus: 'Direct / Gamepass', priceUsd: 5.2 },
      {
        id: 'rbx-800',
        title: '800 Robux',
        bonus: 'Direct / Gamepass',
        priceUsd: 9.9,
        tag: { km: 'ពេញនិយម', en: 'Popular' },
      },
      { id: 'rbx-1700', title: '1,700 Robux', bonus: 'Direct / Gamepass', priceUsd: 19.5 },
      { id: 'rbx-4500', title: '4,500 Robux', bonus: 'Direct / Gamepass', priceUsd: 48.0 },
      {
        id: 'rbx-gc10',
        title: 'Roblox Gift Card $10',
        bonus: 'Redeem Code ភ្លាមៗ',
        priceUsd: 10.2,
        tag: { km: 'កូដភ្លាមៗ', en: 'Instant Code' },
      },
      { id: 'rbx-gc25', title: 'Roblox Gift Card $25', bonus: 'Redeem Code ភ្លាមៗ', priceUsd: 24.9 },
    ],
  },
};

export const ONLINE_PRODUCTS: ShopProduct[] = [
  {
    id: 'prod-cooler',
    name: { km: 'កង្ហារត្រជាក់ទូរស័ព្ទ Magnetic Cooler Pro', en: 'Magnetic Phone Cooler Pro' },
    category: { km: 'ឧបករណ៍លេងហ្គេម', en: 'Mobile Gaming Gear' },
    description: {
      km: 'បន្ថយកំដៅទូរស័ព្ទបានលឿនដល់ 18°C ស្ងាត់ល្អ ជួយឱ្យលេង Free Fire និង MLBB មិនទាក់ FPS។',
      en: 'Rapid semiconductor cooling down to 18°C to prevent frame drops during ranked matches.',
    },
    priceUsd: 14.5,
    stockText: { km: 'មានក្នុងស្តុក · ដឹកជញ្ជូនទូទាំងប្រទេស', en: 'In Stock · Nationwide Delivery' },
    iconKey: 'cooler',
  },
  {
    id: 'prod-earbuds',
    name: { km: 'កាសលេងហ្គេម Low-Latency TWS', en: 'Low-Latency Gaming Earbuds' },
    category: { km: 'សំឡេងហ្គេម', en: 'Gaming Audio' },
    description: {
      km: 'សំឡេងជើងច្បាស់ល្អ ល្បឿនបញ្ជូនសំឡេង 45ms ថ្មកាន់បាន ៦ ម៉ោង និងមានមីក្រូហ្វូនកាត់សំឡេងរំខាន។',
      en: '45ms ultra-low latency mode with crisp directional footsteps and 6-hour battery life.',
    },
    priceUsd: 19.0,
    stockText: { km: 'មានក្នុងស្តុក · ធានា ៣ ខែ', en: 'In Stock · 3-Month Warranty' },
    iconKey: 'earbuds',
  },
  {
    id: 'prod-sleeves',
    name: { km: 'ស្រោមម្រាមដៃលេងហ្គេម Carbon Pro (៦ គូ)', en: 'Carbon Fiber Gaming Finger Sleeves (6 Pairs)' },
    category: { km: 'គ្រឿងបន្ថែម', en: 'Accessories' },
    description: {
      km: 'ការពារញើសដៃ ជួយឱ្យអូសអេក្រង់រលូន មិនជាប់ដៃ និងស្តើងត្រជាក់ស្រួលពាក់។',
      en: 'Breathable silver-carbon weave prevents sweat drag for smooth aim and quick flicks.',
    },
    priceUsd: 3.5,
    stockText: { km: 'មានក្នុងស្តុក', en: 'In Stock' },
    iconKey: 'sleeves',
  },
  {
    id: 'prod-mousepad',
    name: { km: 'កម្រាល Mousepad Gaming XL (80×30cm)', en: 'Extended Gaming Desk Mat XL' },
    category: { km: 'គ្រឿងកុំព្យូទ័រ', en: 'Desk Setup' },
    description: {
      km: 'ផ្ទៃរលោងល្អសម្រាប់កណ្តុរលេងហ្គេម ការពារជ្រាបទឹក និងគែមដេររឹងមាំប្រើបានយូរ។',
      en: 'Micro-weave speed surface with spill-resistant coating and stitched anti-fray edges.',
    },
    priceUsd: 12.0,
    stockText: { km: 'មានក្នុងស្តុក', en: 'In Stock' },
    iconKey: 'mousepad',
  },
  {
    id: 'prod-giftcard',
    name: { km: 'កាត Google Play Gift Card $10 (US)', en: 'Google Play Gift Card $10 (US)' },
    category: { km: 'កាតឌីជីថល', en: 'Digital Code' },
    description: {
      km: 'កូដពិត ១០០% ផ្ញើជូនភ្លាមៗបន្ទាប់ពីបង់ប្រាក់ អាចប្រើទិញហ្គេម ឬកម្មវិធីលើ Play Store។',
      en: 'Official $10 US digital code sent immediately after payment verification.',
    },
    priceUsd: 10.5,
    stockText: { km: 'ផ្ញើកូដភ្លាមៗ ២៤/៧', en: 'Instant Digital Delivery' },
    iconKey: 'giftcard',
  },
  {
    id: 'prod-stand',
    name: { km: 'ជើងទម្រទូរស័ព្ទ និង iPad Alloy Stand', en: 'Adjustable Alloy Gaming Stand' },
    category: { km: 'គ្រឿងបន្ថែម', en: 'Accessories' },
    description: {
      km: 'ផលិតពីអាលុយមីញ៉ូមរឹងមាំ បត់ដាក់តាមខ្លួនបាន ងាយស្រួលទ្រទូរស័ព្ទពេលមើលឡាយ ឬលេងហ្គេម។',
      en: 'Solid foldable aluminum stand with anti-slip silicone pads for phones and tablets.',
    },
    priceUsd: 8.5,
    stockText: { km: 'មានក្នុងស្តុក', en: 'In Stock' },
    iconKey: 'stand',
  },
];

export const PAYMENT_METHODS: {
  id: PaymentMethodId;
  name: string;
  subtitle: { km: string; en: string };
}[] = [
  {
    id: 'aba',
    name: 'ABA Bank',
    subtitle: { km: 'ផ្ទេរភ្លាមៗ គ្មានកម្រៃសេវា', en: 'Instant transfer, zero fees' },
  },
];

export const DEFAULT_OWNER_QR: OwnerQrConfig = {
  storeName: 'NZ STORE',
  bankName: 'ABA Bank · KHQR',
  accountName: 'NZ STORE CAMBODIA',
  accountNumber: '001 889 542',
  telegram: '@nzstore_kh',
  phone: '096 753 4755',
  khrRate: 4100,
  qrImageDataUrl: null,
  khqrPayload: '',
};

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

export function formatKhr(amountUsd: number, rate: number = KHR_RATE): string {
  const khr = Math.round((amountUsd * rate) / 100) * 100;
  return `${khr.toLocaleString('en-US')} ៛`;
}

export function generateMockNickname(game: GameId, idValue: string): string {
  const clean = idValue.replace(/[^a-zA-Z0-9]/g, '');
  const seed = clean.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const prefixes: Record<GameId, string[]> = {
    freefire: ['KH_Sniper', 'NZ_Pro', 'AngkorBooyah', 'MekongFire', 'VannakFF'],
    mlbb: ['Mythic_KH', 'KromaKing', 'PhnomPenhCarry', 'NZ_Savage', 'DaraMLBB'],
    roblox: ['BloxKH', 'NokorBuilder', 'NZ_Gamer', 'StarRoblox'],
  };
  if (game === 'roblox') {
    return idValue.startsWith('@') ? idValue : `@${idValue.trim()}`;
  }
  const list = prefixes[game];
  return `${list[seed % list.length]}_${clean.slice(-3) || '99'}`;
}
