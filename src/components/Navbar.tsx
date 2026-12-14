import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { ActiveTab, Lang } from '../data/storeData';

interface NavbarProps {
  storeName: string;
  activeTab: ActiveTab;
  lang: Lang;
  isSignedIn: boolean;
  isAdmin: boolean;
  onSelectTab: (tab: ActiveTab) => void;
  onPrimaryAction: () => void;
}

export function Navbar({
  storeName,
  activeTab,
  lang,
  isSignedIn,
  isAdmin,
  onSelectTab,
  onPrimaryAction,
}: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: { id: ActiveTab; label: string }[] = [
    { id: 'freefire', label: 'Free Fire' },
    { id: 'mlbb', label: 'Mobile Legends' },
    { id: 'roblox', label: 'Roblox' },
    { id: 'shop', label: lang === 'km' ? 'ទំនិញអនឡាញ' : 'Online Shop' },
  ];

  const primaryLabel = isAdmin
    ? lang === 'km'
      ? 'គ្រប់គ្រងហាង'
      : 'Admin Panel'
    : isSignedIn
      ? lang === 'km'
        ? 'ប្រវត្តិបញ្ជាទិញ'
        : 'My Orders'
      : lang === 'km'
        ? 'ចូលគណនី'
        : 'Sign In';

  const handleNavSelect = (id: ActiveTab) => {
    onSelectTab(id);
    setMobileOpen(false);
    const workspace = document.getElementById('store-workspace');
    if (workspace) {
      workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <header className="sticky top-0 z-40 surface-panel border-b border-white/10">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single clean wordmark */}
        <a
          href="#top"
          className="text-xl font-extrabold tracking-tight bg-gradient-to-r from-[#ff5ca8] via-pink-200 to-[#22d3ee] bg-clip-text text-transparent whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#22d3ee] rounded-sm"
        >
          {storeName}
        </a>

        {/* Zone 2: 4 clean single-line navigation links */}
        <nav aria-label="Game and Shop Categories" className="hidden md:flex items-center gap-7 text-sm font-medium">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavSelect(item.id)}
                className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#22d3ee] ${
                  isActive
                    ? 'text-white border-[#ff1e8a] font-semibold'
                    : 'text-slate-300 border-transparent hover:text-white hover:border-white/30'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action + mobile menu trigger */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            className="hidden sm:inline-flex items-center justify-center min-h-10 px-4 py-2 text-sm font-semibold text-white bg-[#ff1e8a] hover:bg-[#d9046c] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22d3ee]"
          >
            {primaryLabel}
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-lg text-slate-200 hover:bg-white/10 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#22d3ee]"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="md:hidden bg-[#100c1d] border-b border-white/10 px-4 py-4 space-y-2">
          <div className="flex flex-col space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavSelect(item.id)}
                className={`min-h-11 px-3 text-left rounded-lg text-sm font-semibold cursor-pointer ${
                  activeTab === item.id
                    ? 'bg-[#ff1e8a]/20 text-white'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onPrimaryAction();
              }}
              className="w-full min-h-11 px-4 py-2.5 text-sm font-semibold text-white bg-[#ff1e8a] hover:bg-[#d9046c] rounded-lg cursor-pointer"
            >
              {primaryLabel}
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
