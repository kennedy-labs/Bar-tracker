import React, { useEffect, useMemo, useState } from 'react';
import {
  BusinessProfile,
  GeneralProduct,
  Product,
  ProductCategory,
  ProductUnit,
} from '../../types';
import { store } from '../../services/store';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  Edit3,
  Package,
  Plus,
  Search,
  Square,
  Store,
  Trash2,
  X,
} from 'lucide-react';

interface DeveloperSetupConsoleProps {
  onClose: () => void;
  onOpenBusiness?: (bizId: string) => void;
}

type DevTab = 'GENERAL' | 'NEW_BAR' | 'EXISTING_BAR';

const CATEGORIES: ProductCategory[] = [
  'BEER',
  'SPIRIT',
  'CIDER',
  'WINE',
  'SOFT_DRINK',
  'CIGARETTE',
];

const UNITS: ProductUnit[] = [
  'BOTTLE',
  'CAN',
  'SHOT_TOT',
  'PACK',
  'LITRE',
  'KEG',
  'CRATE',
  'CUSTOM',
];

export const DeveloperSetupConsole: React.FC<DeveloperSetupConsoleProps> = ({
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<DevTab>('NEW_BAR');
  const [generalProducts, setGeneralProducts] = useState<GeneralProduct[]>(() =>
    store.getGeneralProducts()
  );
  const [businesses, setBusinesses] = useState<BusinessProfile[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // General Catalog form state
  const [catalogSearch, setCatalogSearch] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formBuy, setFormBuy] = useState('');
  const [formSell, setFormSell] = useState('');
  const [formCategory, setFormCategory] = useState<ProductCategory>('BEER');
  const [formUnit, setFormUnit] = useState<ProductUnit>('BOTTLE');
  const [isSavingItem, setIsSavingItem] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // New Bar + Picker state
  const [barName, setBarName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [ownerUsername, setOwnerUsername] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [pickerSearch, setPickerSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isCreatingBar, setIsCreatingBar] = useState(false);

  // Existing Bar -> Add More Drinks state
  const [targetBizId, setTargetBizId] = useState('');
  const [targetBizProducts, setTargetBizProducts] = useState<Product[]>([]);
  const [isLoadingBizProducts, setIsLoadingBizProducts] = useState(false);
  const [existingSearch, setExistingSearch] = useState('');
  const [existingPickIds, setExistingPickIds] = useState<Set<string>>(new Set());
  const [isAssigning, setIsAssigning] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      const [genList, bizList] = await Promise.all([
        store.fetchGeneralProducts(),
        store.fetchAllBusinessesForDeveloper(),
      ]);
      if (!active) return;
      setGeneralProducts(genList);
      setBusinesses(bizList);
      if (bizList.length > 0 && !targetBizId) {
        setTargetBizId(bizList[0].id);
      }
      setIsLoading(false);
    };
    load();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!targetBizId || activeTab !== 'EXISTING_BAR') return;
    let active = true;
    const loadBizProducts = async () => {
      setIsLoadingBizProducts(true);
      const items = await store.fetchProductsForBusiness(targetBizId);
      if (!active) return;
      setTargetBizProducts(items);
      setExistingPickIds(new Set());
      setIsLoadingBizProducts(false);
    };
    loadBizProducts();
    return () => {
      active = false;
    };
  }, [targetBizId, activeTab]);

  useEffect(() => {
    if (!statusMsg) return;
    const t = setTimeout(() => setStatusMsg(null), 4000);
    return () => clearTimeout(t);
  }, [statusMsg]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return generalProducts;
    return generalProducts.filter((p) => p.name.toLowerCase().includes(q));
  }, [generalProducts, catalogSearch]);

  const filteredPicker = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return generalProducts;
    return generalProducts.filter((p) => p.name.toLowerCase().includes(q));
  }, [generalProducts, pickerSearch]);

  const existingStockedMatchers = useMemo(() => {
    const templateIds = new Set(
      targetBizProducts
        .map((p) => p.sourceTemplateId)
        .filter((v): v is string => !!v)
    );
    const names = new Set(
      targetBizProducts
        .map((p) => (p.name || '').trim().toLowerCase())
        .filter(Boolean)
    );
    return { templateIds, names };
  }, [targetBizProducts]);

  const isAlreadyInBar = (item: GeneralProduct): boolean => {
    return (
      existingStockedMatchers.templateIds.has(item.id) ||
      existingStockedMatchers.names.has(item.name.trim().toLowerCase())
    );
  };

  const filteredExistingPicker = useMemo(() => {
    const q = existingSearch.trim().toLowerCase();
    if (!q) return generalProducts;
    return generalProducts.filter((p) => p.name.toLowerCase().includes(q));
  }, [generalProducts, existingSearch]);

  const resetDrinkForm = () => {
    setEditingId(null);
    setFormName('');
    setFormBuy('');
    setFormSell('');
    setFormCategory('BEER');
    setFormUnit('BOTTLE');
    setShowAddForm(false);
  };

  const startEditDrink = (item: GeneralProduct) => {
    setEditingId(item.id);
    setFormName(item.name);
    setFormBuy(item.buyingPrice ? String(item.buyingPrice) : '0');
    setFormSell(item.sellingPrice ? String(item.sellingPrice) : '');
    setFormCategory(item.category || 'BEER');
    setFormUnit(item.unit || 'BOTTLE');
    setShowAddForm(true);
  };

  const handleSaveGeneralDrink = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    try {
      setIsSavingItem(true);
      const saved = await store.upsertGeneralProduct({
        id: editingId || undefined,
        name: formName,
        buyingPrice: Number(formBuy) || 0,
        sellingPrice: Number(formSell) || 0,
        category: formCategory,
        unit: formUnit,
      });
      setGeneralProducts(store.getGeneralProducts());
      resetDrinkForm();
      setStatusMsg({
        type: 'success',
        text: `${editingId ? 'Updated' : 'Added'} ${saved.name}`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsSavingItem(false);
    }
  };

  const handleDeleteGeneralDrink = async (item: GeneralProduct) => {
    try {
      await store.deleteGeneralProduct(item.id);
      setGeneralProducts(store.getGeneralProducts());
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      setConfirmDeleteId(null);
      setStatusMsg({ type: 'success', text: `Removed ${item.name}` });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const toggleNewBarPick = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFilteredNewBar = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      filteredPicker.forEach((p) => next.add(p.id));
      return next;
    });
  };

  const clearNewBarSelection = () => {
    setSelectedIds(new Set());
  };

  const handleCreateBar = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setStatusMsg(null);
    if (!barName.trim() || !ownerUsername.trim() || ownerPassword.trim().length < 4) {
      setStatusMsg({
        type: 'error',
        text: 'Fill Bar Name, Username, and Password (4+ chars).',
      });
      return;
    }

    const picked = generalProducts.filter((p) => selectedIds.has(p.id));
    try {
      setIsCreatingBar(true);
      const { business } = await store.registerNewBusiness({
        businessName: barName,
        phone: phone.trim() || '0700000000',
        ownerName: ownerName.trim() || ownerUsername,
        ownerUsername: ownerUsername,
        ownerPassword: ownerPassword,
        selectedGeneralProducts: picked,
        autoLogin: false,
      });

      const refreshedBiz = await store.fetchAllBusinessesForDeveloper();
      setBusinesses(refreshedBiz);
      setTargetBizId(business.id);
      setBarName('');
      setOwnerName('');
      setPhone('');
      setOwnerUsername('');
      setOwnerPassword('');
      setSelectedIds(new Set());
      setStatusMsg({
        type: 'success',
        text: `Created ${business.name} • ${picked.length} drinks added`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsCreatingBar(false);
    }
  };

  const toggleExistingPick = (item: GeneralProduct) => {
    if (isAlreadyInBar(item)) return;
    setExistingPickIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  const handleAssignToExistingBar = async () => {
    if (!targetBizId || existingPickIds.size === 0) return;
    setStatusMsg(null);
    const picked = generalProducts.filter(
      (p) => existingPickIds.has(p.id) && !isAlreadyInBar(p)
    );
    if (picked.length === 0) return;
    try {
      setIsAssigning(true);
      const added = await store.assignGeneralProductsToBusiness(targetBizId, picked);
      const refreshed = await store.fetchProductsForBusiness(targetBizId);
      setTargetBizProducts(refreshed);
      setExistingPickIds(new Set());
      const targetName =
        businesses.find((b) => b.id === targetBizId)?.name || 'Bar';
      setStatusMsg({
        type: 'success',
        text: `Added ${added.length} drinks to ${targetName}`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsAssigning(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Compact Sticky Top Bar (<56px) */}
      <header className="sticky top-0 z-30 h-14 bg-[#0E1420]/95 backdrop-blur-md border-b border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] px-2.5 -ml-1.5 rounded-xl text-slate-300 hover:text-white hover:bg-slate-800/70 flex items-center gap-1.5 text-xs sm:text-sm font-bold cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Sign In</span>
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <Package className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-sm sm:text-base font-black tracking-tight truncate">
            Developer Setup
          </span>
        </div>

        <span className="text-xs font-mono tabular-nums text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded-lg shrink-0">
          {generalProducts.length} drinks
        </span>
      </header>

      {/* Main Content Container */}
      <div className="flex-1 w-full max-w-6xl mx-auto px-3 sm:px-6 py-4 pb-28 lg:pb-10 space-y-4">
        {/* Segmented Navigation Tabs */}
        <div className="grid grid-cols-3 bg-[#0E1420] p-1 rounded-2xl border border-slate-800 max-w-xl">
          <button
            type="button"
            onClick={() => setActiveTab('NEW_BAR')}
            className={`min-h-[44px] rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              activeTab === 'NEW_BAR'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Store className="w-4 h-4 shrink-0" />
            <span>New Bar</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('EXISTING_BAR')}
            className={`min-h-[44px] rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              activeTab === 'EXISTING_BAR'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>Add to Bar</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('GENERAL')}
            className={`min-h-[44px] rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              activeTab === 'GENERAL'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Package className="w-4 h-4 shrink-0" />
            <span>General List</span>
          </button>
        </div>

        {/* Status Feedback Banner */}
        {statusMsg && (
          <div
            className={`px-4 py-3 rounded-2xl border text-xs sm:text-sm font-bold flex items-center justify-between gap-2 ${
              statusMsg.type === 'success'
                ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-200'
                : 'bg-red-950/80 border-red-500/50 text-red-200'
            }`}
          >
            <span>{statusMsg.text}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="p-1 hover:opacity-80 cursor-pointer"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* ==================== TAB 1: NEW BAR + SELECT DRINKS ==================== */}
        {activeTab === 'NEW_BAR' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left: Bar & Owner Details */}
            <form
              id="new-bar-form"
              onSubmit={handleCreateBar}
              className="lg:col-span-5 bg-[#121824] border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3.5"
            >
              <h2 className="text-base font-black text-white flex items-center gap-2">
                <Store className="w-4 h-4 text-emerald-400" />
                <span>Bar Details</span>
              </h2>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">
                  Bar Name <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={barName}
                  onChange={(e) => setBarName(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Owner Name
                  </label>
                  <input
                    type="text"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Phone
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Username <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={ownerUsername}
                    onChange={(e) =>
                      setOwnerUsername(
                        e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '')
                      )
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Password <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Desktop Submit Button */}
              <button
                type="submit"
                disabled={isCreatingBar}
                className="hidden lg:flex w-full min-h-[48px] mt-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-4 h-4" />
                <span>
                  {isCreatingBar
                    ? 'Creating Bar...'
                    : `Create Bar • ${selectedIds.size} Drinks`}
                </span>
              </button>
            </form>

            {/* Right: General Drinks Checklist Picker */}
            <div className="lg:col-span-7 bg-[#121824] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="p-3.5 sm:p-4 border-b border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-black text-white">
                    Pick Drinks ({selectedIds.size})
                  </h2>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectAllFilteredNewBar}
                      className="min-h-[36px] px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={clearNewBarSelection}
                      className="min-h-[36px] px-3 rounded-lg bg-slate-800/60 hover:bg-slate-700 text-xs font-bold text-slate-400 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="relative">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    value={pickerSearch}
                    onChange={(e) => setPickerSearch(e.target.value)}
                    aria-label="Search drinks"
                    className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {isLoading ? (
                <div className="p-4 space-y-2">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <div
                      key={i}
                      className="h-12 rounded-xl bg-slate-800/50 animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredPicker.length === 0 ? (
                <div className="p-8 text-center space-y-3">
                  <p className="text-sm text-slate-400">No drinks found.</p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('GENERAL')}
                    className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                  >
                    + Add to General List
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 max-h-[58vh] lg:max-h-[65vh] overflow-y-auto">
                  {filteredPicker.map((item) => {
                    const checked = selectedIds.has(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleNewBarPick(item.id)}
                        className={`w-full min-h-[52px] px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                          checked
                            ? 'bg-emerald-500/12 hover:bg-emerald-500/18'
                            : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {checked ? (
                            <CheckSquare className="w-5 h-5 text-emerald-400 shrink-0" />
                          ) : (
                            <Square className="w-5 h-5 text-slate-500 shrink-0" />
                          )}
                          <span className="font-bold text-sm text-white truncate">
                            {item.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-xs">
                          <span className="text-slate-400">
                            BP {item.buyingPrice.toLocaleString()}
                          </span>
                          <span className="text-slate-200 font-bold">
                            SP {item.sellingPrice.toLocaleString()}
                          </span>
                          <span className={`font-bold ${(item.sellingPrice - item.buyingPrice) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                            P {(Math.round((item.sellingPrice - item.buyingPrice) * 100) / 100).toLocaleString()}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Mobile Sticky Bottom CTA Bar */}
            <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 p-3 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17] to-transparent">
              <button
                type="submit"
                form="new-bar-form"
                disabled={isCreatingBar}
                className="w-full min-h-[48px] rounded-xl bg-emerald-500 active:scale-[0.99] text-slate-950 font-black text-sm shadow-xl flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-4 h-4" />
                <span>
                  {isCreatingBar
                    ? 'Creating Bar...'
                    : `Create Bar • ${selectedIds.size} Drinks`}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* ==================== TAB 2: ADD DRINKS TO EXISTING BAR ==================== */}
        {activeTab === 'EXISTING_BAR' && (
          <div className="bg-[#121824] border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-3.5 sm:p-4 border-b border-slate-800 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Select Bar
                  </label>
                  <select
                    value={targetBizId}
                    onChange={(e) => setTargetBizId(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm font-bold focus:outline-none focus:border-emerald-500"
                  >
                    {businesses.length === 0 ? (
                      <option value="">No bars yet</option>
                    ) : (
                      businesses.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    Search Drinks
                  </label>
                  <div className="relative">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="text"
                      value={existingSearch}
                      onChange={(e) => setExistingSearch(e.target.value)}
                      aria-label="Search drinks"
                      className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Already in bar: {targetBizProducts.length}</span>
                <button
                  type="button"
                  disabled={existingPickIds.size === 0 || isAssigning}
                  onClick={handleAssignToExistingBar}
                  className="hidden lg:inline-flex min-h-[40px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    {isAssigning
                      ? 'Saving...'
                      : `Add Selected (${existingPickIds.size})`}
                  </span>
                </button>
              </div>
            </div>

            {isLoadingBizProducts ? (
              <div className="p-4 space-y-2">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="h-12 rounded-xl bg-slate-800/50 animate-pulse"
                  />
                ))}
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 max-h-[62vh] overflow-y-auto">
                {filteredExistingPicker.map((item) => {
                  const inBar = isAlreadyInBar(item);
                  const checked = existingPickIds.has(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={inBar}
                      onClick={() => toggleExistingPick(item)}
                      className={`w-full min-h-[52px] px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
                        inBar
                          ? 'opacity-50 cursor-default bg-slate-900/40'
                          : checked
                          ? 'bg-emerald-500/12 cursor-pointer'
                          : 'hover:bg-slate-800/40 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {inBar ? (
                          <Check className="w-5 h-5 text-slate-500 shrink-0" />
                        ) : checked ? (
                          <CheckSquare className="w-5 h-5 text-emerald-400 shrink-0" />
                        ) : (
                          <Square className="w-5 h-5 text-slate-500 shrink-0" />
                        )}
                        <span className="font-bold text-sm text-white truncate">
                          {item.name}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-xs">
                        {inBar ? (
                          <span className="text-slate-400 font-sans font-bold">
                            In Bar
                          </span>
                        ) : (
                          <>
                            <span className="text-slate-400">
                              BP {item.buyingPrice.toLocaleString()}
                            </span>
                            <span className="text-slate-200 font-bold">
                              SP {item.sellingPrice.toLocaleString()}
                            </span>
                            <span className={`font-bold ${(item.sellingPrice - item.buyingPrice) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              P {(Math.round((item.sellingPrice - item.buyingPrice) * 100) / 100).toLocaleString()}
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Mobile Sticky Bottom CTA Bar */}
            <div className="lg:hidden fixed bottom-0 left-0 right-0 z-30 p-3 bg-gradient-to-t from-[#0B0F17] via-[#0B0F17] to-transparent">
              <button
                type="button"
                disabled={existingPickIds.size === 0 || isAssigning}
                onClick={handleAssignToExistingBar}
                className="w-full min-h-[48px] rounded-xl bg-emerald-500 active:scale-[0.99] text-slate-950 font-black text-sm shadow-xl flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40"
              >
                <Plus className="w-4 h-4" />
                <span>
                  {isAssigning
                    ? 'Saving...'
                    : `Add Selected (${existingPickIds.size})`}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: GENERAL PRODUCTS CONTAINER ==================== */}
        {activeTab === 'GENERAL' && (
          <div className="space-y-4">
            {/* Search & + Add Drink Bar */}
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  aria-label="Search drinks"
                  className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-[#121824] border border-slate-800 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  if (showAddForm) resetDrinkForm();
                  else setShowAddForm(true);
                }}
                className="min-h-[44px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                {showAddForm ? (
                  <>
                    <X className="w-4 h-4" />
                    <span>Close</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-4 h-4" />
                    <span>Add Drink</span>
                  </>
                )}
              </button>
            </div>

            {/* Add / Edit Drink Form */}
            {showAddForm && (
              <form
                onSubmit={handleSaveGeneralDrink}
                className="bg-[#121824] border border-emerald-500/40 rounded-2xl p-4 space-y-3"
              >
                <div className="text-sm font-black text-white">
                  {editingId ? 'Edit Drink' : 'New General Drink'}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-bold text-slate-300 mb-1">
                      Product Name <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-3 sm:col-span-5">
                    <div>
                      <label className="block text-xs font-bold text-slate-300 mb-1">
                        BP
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={formBuy}
                        onChange={(e) => setFormBuy(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm font-mono focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-300 mb-1">
                        SP <span className="text-red-400">*</span>
                      </label>
                      <input
                        type="number"
                        required
                        min="1"
                        step="any"
                        value={formSell}
                        onChange={(e) => setFormSell(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-base sm:text-sm font-mono focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-300 mb-1">
                        Profit
                      </label>
                      <div className={`w-full min-h-[44px] px-3 rounded-xl bg-[#0A0D14]/60 border border-slate-800 flex items-center text-base sm:text-sm font-mono font-bold tabular-nums ${((Number(formSell) || 0) - (Number(formBuy) || 0)) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {(Math.round(((Number(formSell) || 0) - (Number(formBuy) || 0)) * 100) / 100).toLocaleString()}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:col-span-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-300 mb-1">
                        Category
                      </label>
                      <select
                        value={formCategory}
                        onChange={(e) =>
                          setFormCategory(e.target.value as ProductCategory)
                        }
                        className="w-full min-h-[44px] px-2.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-sm focus:outline-none focus:border-emerald-500"
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-300 mb-1">
                        Unit
                      </label>
                      <select
                        value={formUnit}
                        onChange={(e) =>
                          setFormUnit(e.target.value as ProductUnit)
                        }
                        className="w-full min-h-[44px] px-2.5 rounded-xl bg-[#0A0D14] border border-slate-700 text-white text-sm focus:outline-none focus:border-emerald-500"
                      >
                        {UNITS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={resetDrinkForm}
                    className="min-h-[44px] px-4 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingItem}
                    className="min-h-[44px] px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer disabled:opacity-50"
                  >
                    {isSavingItem
                      ? 'Saving...'
                      : editingId
                      ? 'Save Changes'
                      : 'Save Drink'}
                  </button>
                </div>
              </form>
            )}

            {/* General Products Table / List */}
            <div className="bg-[#121824] border border-slate-800 rounded-2xl overflow-hidden">
              <div className="hidden sm:grid grid-cols-12 px-4 py-2.5 border-b border-slate-800 text-xs font-bold uppercase tracking-wider text-slate-400">
                <div className="col-span-4">Name</div>
                <div className="col-span-2 text-right">BP</div>
                <div className="col-span-2 text-right">SP</div>
                <div className="col-span-2 text-right">Profit</div>
                <div className="col-span-2 text-right">Actions</div>
              </div>

              {isLoading ? (
                <div className="p-4 space-y-2">
                  {[1, 2, 3, 4].map((i) => (
                    <div
                      key={i}
                      className="h-12 rounded-xl bg-slate-800/50 animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredCatalog.length === 0 ? (
                <div className="p-8 text-center space-y-3">
                  <p className="text-sm text-slate-400">
                    No drinks in general container yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowAddForm(true)}
                    className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                  >
                    + Add First Drink
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 max-h-[65vh] overflow-y-auto">
                  {filteredCatalog.map((item) => (
                    <div
                      key={item.id}
                      className="grid grid-cols-12 items-center px-3.5 sm:px-4 py-2.5 min-h-[52px] hover:bg-slate-800/30 gap-2"
                    >
                      <div className="col-span-8 sm:col-span-4 min-w-0">
                        <div className="font-bold text-sm text-white truncate">
                          {item.name}
                        </div>
                        <div className="sm:hidden flex items-center gap-3 text-xs font-mono tabular-nums mt-0.5">
                          <span className="text-slate-400">
                            BP {item.buyingPrice.toLocaleString()}
                          </span>
                          <span className="text-slate-200 font-bold">
                            SP {item.sellingPrice.toLocaleString()}
                          </span>
                          <span className={`font-bold ${(item.sellingPrice - item.buyingPrice) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                            P {(Math.round((item.sellingPrice - item.buyingPrice) * 100) / 100).toLocaleString()}
                          </span>
                        </div>
                      </div>

                      <div className="hidden sm:block sm:col-span-2 text-right font-mono tabular-nums text-sm text-slate-300">
                        {item.buyingPrice.toLocaleString()}
                      </div>
                      <div className="hidden sm:block sm:col-span-2 text-right font-mono tabular-nums text-sm font-bold text-slate-100">
                        {item.sellingPrice.toLocaleString()}
                      </div>
                      <div className={`hidden sm:block sm:col-span-2 text-right font-mono tabular-nums text-sm font-bold ${(item.sellingPrice - item.buyingPrice) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {(Math.round((item.sellingPrice - item.buyingPrice) * 100) / 100).toLocaleString()}
                      </div>

                      <div className="col-span-4 sm:col-span-2 flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => startEditDrink(item)}
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
                          aria-label={`Edit ${item.name}`}
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        {confirmDeleteId === item.id ? (
                          <button
                            type="button"
                            onClick={() => handleDeleteGeneralDrink(item)}
                            className="min-h-[40px] px-2.5 rounded-xl bg-red-600 text-white text-xs font-bold cursor-pointer"
                          >
                            Delete
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-400 hover:bg-slate-800 cursor-pointer"
                            aria-label={`Remove ${item.name}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
