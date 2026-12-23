import { InventoryItem, KegPricingMode, PendingKegTank, Product, ShiftStockItem } from '../types';

export type KegStatus = 'OK' | 'LOW' | 'EMPTY';

export interface KegConfig {
  pricingMode: KegPricingMode;
  fullWeightKg: number;
  emptyWeightKg: number;
  netPerTank: number;
  lowStockWeightKg: number;
  sellingPricePerTank: number;
  buyingPricePerTank: number;
  sellingPricePerKg: number;
  buyingPricePerKg: number;
}

export interface KegTankOverride {
  activeTankFullKg?: number;
  activeTankEmptyKg?: number;
  activeTankSellingPrice?: number;
  activeTankBuyingPrice?: number;
}

export interface KegTankState {
  pricingMode: KegPricingMode;
  activeTankGrossKg: number;
  pendingTanks: number;
  pendingTankList: PendingKegTank[];
  netKg: number;
  pendingNetKg: number;
  totalNetKg: number;
  fullWeightKg: number;
  emptyWeightKg: number;
  sellingPricePerTank: number;
  buyingPricePerTank: number;
  sellingPricePerKg: number;
  buyingPricePerKg: number;
  status: KegStatus;
}

export interface KegShiftSalesResult {
  pricingMode: KegPricingMode;
  openingTankGrossKg: number;
  currentGrossKg: number;
  openingNetKg: number;
  currentNetKg: number;
  activeTankSoldKg: number;
  finishedSoldKg: number;
  totalSoldKg: number;
  soldTankFraction: number;
  revenue: number;
  cogs: number;
  profit: number;
  pendingTanks: number;
  pendingTankList: PendingKegTank[];
  tanksSwitchedCount: number;
  fullWeightKg: number;
  emptyWeightKg: number;
  sellingPricePerTank: number;
  buyingPricePerTank: number;
  sellingPricePerKg: number;
  buyingPricePerKg: number;
  status: KegStatus;
}

export type KegProductLike = Partial<
  Pick<
    Product,
    'kegPricingMode' | 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'
  >
>;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

export function isKegProduct(product?: Pick<Product, 'measurementMode'> | null): boolean {
  return product?.measurementMode === 'KEG';
}

export function getKegConfig(product?: KegProductLike | null, override?: KegTankOverride | null): KegConfig {
  const rawFull =
    override?.activeTankFullKg !== undefined && Number(override.activeTankFullKg) > 0
      ? Number(override.activeTankFullKg)
      : Number(product?.fullWeightKg);
  const fullWeightKg = Number.isFinite(rawFull) && rawFull > 0 ? rawFull : 60;

  const rawEmpty =
    override?.activeTankEmptyKg !== undefined && Number(override.activeTankEmptyKg) >= 0
      ? Number(override.activeTankEmptyKg)
      : Number(product?.emptyWeightKg);
  const emptyWeightKg =
    Number.isFinite(rawEmpty) && rawEmpty >= 0 && rawEmpty < fullWeightKg
      ? rawEmpty
      : Math.min(12, Math.max(0, fullWeightKg - 1));

  const netPerTank = Math.max(1, round2(fullWeightKg - emptyWeightKg));

  const rawLow = product?.lowStockWeightKg;
  const parsedLow = rawLow !== undefined && rawLow !== null ? Number(rawLow) : NaN;
  const lowStockWeightKg =
    Number.isFinite(parsedLow) && parsedLow >= emptyWeightKg && parsedLow <= fullWeightKg
      ? round2(parsedLow)
      : round2(emptyWeightKg + netPerTank * 0.2);

  const pricingMode: KegPricingMode = product?.kegPricingMode === 'PER_KG' ? 'PER_KG' : 'PER_TANK';

  let sellingPricePerTank: number;
  let buyingPricePerTank: number;
  let sellingPricePerKg: number;
  let buyingPricePerKg: number;

  if (pricingMode === 'PER_KG') {
    // Product rates are the single source of truth in PER_KG mode so stale tank prices never drift revenue/kg
    sellingPricePerKg = Math.max(0, Number(product?.sellingPrice || 0));
    buyingPricePerKg = Math.max(0, Number(product?.buyingPrice || 0));
    sellingPricePerTank = round2(sellingPricePerKg * netPerTank);
    buyingPricePerTank = round2(buyingPricePerKg * netPerTank);
  } else {
    sellingPricePerTank =
      override?.activeTankSellingPrice !== undefined && Number(override.activeTankSellingPrice) >= 0
        ? Number(override.activeTankSellingPrice)
        : Math.max(0, Number(product?.sellingPrice || 0));

    buyingPricePerTank =
      override?.activeTankBuyingPrice !== undefined && Number(override.activeTankBuyingPrice) >= 0
        ? Number(override.activeTankBuyingPrice)
        : Math.max(0, Number(product?.buyingPrice || 0));

    sellingPricePerKg = netPerTank > 0 ? round2(sellingPricePerTank / netPerTank) : 0;
    buyingPricePerKg = netPerTank > 0 ? round2(buyingPricePerTank / netPerTank) : 0;
  }

  return {
    pricingMode,
    fullWeightKg: round2(fullWeightKg),
    emptyWeightKg: round2(emptyWeightKg),
    netPerTank,
    lowStockWeightKg,
    sellingPricePerTank,
    buyingPricePerTank,
    sellingPricePerKg,
    buyingPricePerKg,
  };
}

export function normalizePendingTank(
  raw: Partial<PendingKegTank>,
  product?: KegProductLike | null,
  fallbackAddedBy?: string
): PendingKegTank {
  const base = getKegConfig(product);
  const rawEmpty = raw.emptyWeightKg !== undefined ? Number(raw.emptyWeightKg) : base.emptyWeightKg;
  const emptyWeightKg = Number.isFinite(rawEmpty) && rawEmpty >= 0 ? round2(rawEmpty) : base.emptyWeightKg;
  const rawFull = raw.fullWeightKg !== undefined ? Number(raw.fullWeightKg) : NaN;
  const rawNet = raw.netWeightKg !== undefined ? Number(raw.netWeightKg) : NaN;

  let fullWeightKg: number;
  let netWeightKg: number;
  if (Number.isFinite(rawFull) && rawFull > emptyWeightKg) {
    fullWeightKg = round2(rawFull);
    netWeightKg = round2(fullWeightKg - emptyWeightKg);
  } else if (Number.isFinite(rawNet) && rawNet > 0) {
    netWeightKg = round2(rawNet);
    fullWeightKg = round2(emptyWeightKg + netWeightKg);
  } else {
    fullWeightKg = base.fullWeightKg;
    netWeightKg = base.netPerTank;
  }

  const defaultSell = base.pricingMode === 'PER_KG' ? base.sellingPricePerKg : base.sellingPricePerTank;
  const defaultBuy = base.pricingMode === 'PER_KG' ? base.buyingPricePerKg : base.buyingPricePerTank;

  const sellingPrice =
    base.pricingMode === 'PER_KG'
      ? defaultSell
      : raw.sellingPrice !== undefined && Number.isFinite(Number(raw.sellingPrice)) && Number(raw.sellingPrice) >= 0
      ? round2(Number(raw.sellingPrice))
      : defaultSell;

  const buyingPriceRaw = raw.buyingPrice !== undefined && raw.buyingPrice !== null ? Number(raw.buyingPrice) : NaN;
  const buyingPrice =
    base.pricingMode === 'PER_KG'
      ? defaultBuy > 0
        ? defaultBuy
        : undefined
      : Number.isFinite(buyingPriceRaw) && buyingPriceRaw > 0
      ? round2(buyingPriceRaw)
      : defaultBuy > 0
      ? defaultBuy
      : undefined;

  return {
    id: raw.id || `keg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    netWeightKg,
    emptyWeightKg,
    fullWeightKg,
    sellingPrice,
    ...(buyingPrice !== undefined ? { buyingPrice } : {}),
    addedAt: raw.addedAt || new Date().toISOString(),
    ...(raw.addedBy || fallbackAddedBy ? { addedBy: raw.addedBy || fallbackAddedBy } : {}),
    ...(raw.note ? { note: raw.note } : {}),
  };
}

export function getPendingTankList(
  source?: { pendingTanks?: number; pendingTankList?: PendingKegTank[] } | null,
  product?: KegProductLike | null
): PendingKegTank[] {
  if (Array.isArray(source?.pendingTankList)) {
    return source!.pendingTankList.map((t) => normalizePendingTank(t, product));
  }
  // Legacy fallback: synthesize placeholder entries when only integer pendingTanks exists
  const count = Math.max(0, Math.floor(Number(source?.pendingTanks || 0)));
  if (count === 0) return [];
  const cfg = getKegConfig(product);
  const defaultSell = cfg.pricingMode === 'PER_KG' ? cfg.sellingPricePerKg : cfg.sellingPricePerTank;
  const defaultBuy = cfg.pricingMode === 'PER_KG' ? cfg.buyingPricePerKg : cfg.buyingPricePerTank;
  return Array.from({ length: count }, (_, idx) => ({
    id: `legacy-keg-${idx}`,
    netWeightKg: cfg.netPerTank,
    emptyWeightKg: cfg.emptyWeightKg,
    fullWeightKg: cfg.fullWeightKg,
    sellingPrice: defaultSell,
    ...(defaultBuy > 0 ? { buyingPrice: defaultBuy } : {}),
    addedAt: '',
  }));
}

export function clampKegGrossKg(
  grossKg: number,
  product?: KegProductLike | null,
  override?: KegTankOverride | null
): number {
  const cfg = getKegConfig(product, override);
  const num = Number.isFinite(Number(grossKg)) ? Number(grossKg) : cfg.emptyWeightKg;
  return round2(Math.min(cfg.fullWeightKg, Math.max(cfg.emptyWeightKg, num)));
}

export function getKegNetKg(
  grossKg: number,
  product?: KegProductLike | null,
  override?: KegTankOverride | null
): number {
  const cfg = getKegConfig(product, override);
  return Math.max(0, round2(Number(grossKg || 0) - cfg.emptyWeightKg));
}

export function getKegStatus(
  activeTankGrossKg: number,
  product?: KegProductLike | null,
  override?: KegTankOverride | null
): KegStatus {
  const cfg = getKegConfig(product, override);
  if (activeTankGrossKg <= cfg.emptyWeightKg + 0.001) return 'EMPTY';
  if (activeTankGrossKg <= cfg.lowStockWeightKg + 0.001) return 'LOW';
  return 'OK';
}

export function kegToCompatCount(
  activeTankGrossKg: number,
  pendingOrList: number | PendingKegTank[],
  product?: KegProductLike | null,
  override?: KegTankOverride | null
): number {
  const baseCfg = getKegConfig(product);
  const openNet = getKegNetKg(activeTankGrossKg, product, override);
  const pendingNet = Array.isArray(pendingOrList)
    ? pendingOrList.reduce((sum, t) => sum + Math.max(0, Number(t.netWeightKg) || 0), 0)
    : Math.max(0, Math.floor(Number(pendingOrList) || 0)) * baseCfg.netPerTank;
  return round4((openNet + pendingNet) / Math.max(1, baseCfg.netPerTank));
}

export function buildKegState(
  activeTankGrossKg: number,
  pendingOrList: number | PendingKegTank[],
  product?: KegProductLike | null,
  override?: KegTankOverride | null
): KegTankState {
  const cfg = getKegConfig(product, override);
  const cleanGross = clampKegGrossKg(activeTankGrossKg, product, override);
  const pendingTankList = Array.isArray(pendingOrList)
    ? pendingOrList.map((t) => normalizePendingTank(t, product))
    : getPendingTankList({ pendingTanks: pendingOrList }, product);
  const pendingTanks = pendingTankList.length;
  const netKg = getKegNetKg(cleanGross, product, override);
  const pendingNetKg = round2(pendingTankList.reduce((sum, t) => sum + Math.max(0, Number(t.netWeightKg) || 0), 0));

  return {
    pricingMode: cfg.pricingMode,
    activeTankGrossKg: cleanGross,
    pendingTanks,
    pendingTankList,
    netKg,
    pendingNetKg,
    totalNetKg: round2(netKg + pendingNetKg),
    fullWeightKg: cfg.fullWeightKg,
    emptyWeightKg: cfg.emptyWeightKg,
    sellingPricePerTank: cfg.sellingPricePerTank,
    buyingPricePerTank: cfg.buyingPricePerTank,
    sellingPricePerKg: cfg.sellingPricePerKg,
    buyingPricePerKg: cfg.buyingPricePerKg,
    status: getKegStatus(cleanGross, product, override),
  };
}

export function resolveInventoryKeg(
  inv:
    | (Pick<
        InventoryItem,
        | 'quantityOnHand'
        | 'activeTankGrossKg'
        | 'pendingTanks'
        | 'pendingTankList'
        | 'activeTankFullKg'
        | 'activeTankEmptyKg'
        | 'activeTankSellingPrice'
        | 'activeTankBuyingPrice'
      >)
    | undefined
    | null,
  product?: KegProductLike | null
): KegTankState {
  const cfg = getKegConfig(product, inv);
  if (inv && inv.activeTankGrossKg !== undefined && inv.activeTankGrossKg !== null && Number.isFinite(Number(inv.activeTankGrossKg))) {
    const pendingSource = Array.isArray(inv.pendingTankList) ? inv.pendingTankList : Number(inv.pendingTanks || 0);
    return buildKegState(Number(inv.activeTankGrossKg), pendingSource, product, inv);
  }
  const compat = Math.max(0, Number(inv?.quantityOnHand || 0));
  if (compat <= 0) return buildKegState(cfg.emptyWeightKg, 0, product);
  if (compat <= 1.0001) {
    return buildKegState(cfg.emptyWeightKg + Math.min(1, compat) * cfg.netPerTank, 0, product);
  }
  const fullPending = Math.floor(compat - 0.0001);
  const openFrac = compat - fullPending;
  const openGross = openFrac > 0.0001 ? cfg.emptyWeightKg + openFrac * cfg.netPerTank : cfg.fullWeightKg;
  return buildKegState(openGross, openFrac > 0.0001 ? fullPending : Math.max(0, fullPending - 1), product);
}

export function resolveOpeningKeg(
  ssi:
    | Pick<
        ShiftStockItem,
        | 'openingPhysicalCount'
        | 'openingTankGrossKg'
        | 'openingPendingTanks'
        | 'openingPendingTankList'
        | 'activeTankFullKg'
        | 'activeTankEmptyKg'
        | 'activeTankSellingPrice'
        | 'activeTankBuyingPrice'
      >
    | undefined
    | null,
  product?: KegProductLike | null
): KegTankState {
  const cfg = getKegConfig(product, ssi);
  if (ssi && ssi.openingTankGrossKg !== undefined && ssi.openingTankGrossKg !== null && Number.isFinite(Number(ssi.openingTankGrossKg))) {
    const pendingSource = Array.isArray(ssi.openingPendingTankList)
      ? ssi.openingPendingTankList
      : Number(ssi.openingPendingTanks || 0);
    return buildKegState(Number(ssi.openingTankGrossKg), pendingSource, product, ssi);
  }
  return resolveInventoryKeg(
    ssi ? { quantityOnHand: ssi.openingPhysicalCount } : { quantityOnHand: cfg.emptyWeightKg > 0 ? 0 : 1 },
    product
  );
}

export function resolveCurrentKeg(
  ssi:
    | Pick<
        ShiftStockItem,
        | 'openingPhysicalCount'
        | 'openingTankGrossKg'
        | 'openingPendingTanks'
        | 'openingPendingTankList'
        | 'closingGrossWeightKg'
        | 'pendingTanks'
        | 'pendingTankList'
        | 'activeTankFullKg'
        | 'activeTankEmptyKg'
        | 'activeTankSellingPrice'
        | 'activeTankBuyingPrice'
      >
    | undefined
    | null,
  product?: KegProductLike | null
): KegTankState {
  const open = resolveOpeningKeg(ssi, product);
  const gross =
    ssi && ssi.closingGrossWeightKg !== undefined && ssi.closingGrossWeightKg !== null && Number.isFinite(Number(ssi.closingGrossWeightKg))
      ? Number(ssi.closingGrossWeightKg)
      : open.activeTankGrossKg;
  const pendingSource = Array.isArray(ssi?.pendingTankList)
    ? ssi!.pendingTankList
    : ssi && ssi.pendingTanks !== undefined && ssi.pendingTanks !== null && Number.isFinite(Number(ssi.pendingTanks))
    ? Number(ssi.pendingTanks)
    : open.pendingTankList;
  return buildKegState(gross, pendingSource, product, ssi);
}

export function calculateKegShiftSales(
  ssi: Pick<
    ShiftStockItem,
    | 'openingPhysicalCount'
    | 'openingTankGrossKg'
    | 'openingPendingTanks'
    | 'openingPendingTankList'
    | 'closingGrossWeightKg'
    | 'pendingTanks'
    | 'pendingTankList'
    | 'activeTankFullKg'
    | 'activeTankEmptyKg'
    | 'activeTankSellingPrice'
    | 'activeTankBuyingPrice'
    | 'tanksSwitchedCount'
    | 'tanksFinishedSoldKg'
    | 'tanksFinishedRevenue'
    | 'tanksFinishedCogs'
    | 'sellingPrice'
    | 'buyingPrice'
  >,
  product?: KegProductLike | null,
  overrideGrossKg?: number
): KegShiftSalesResult {
  const cfg = getKegConfig(product, ssi);
  const open = resolveOpeningKeg(ssi, product);
  const cur = resolveCurrentKeg(ssi, product);
  const currentGrossKg =
    overrideGrossKg !== undefined ? clampKegGrossKg(overrideGrossKg, product, ssi) : cur.activeTankGrossKg;
  const currentNetKg = getKegNetKg(currentGrossKg, product, ssi);

  const tanksSwitchedCount = Math.max(0, Math.floor(Number(ssi.tanksSwitchedCount || 0)));
  const finishedSoldKg = Math.max(0, round2(Number(ssi.tanksFinishedSoldKg || 0)));

  // Tank 1 starts at openingNetKg; after switching to a queued tank, active tank started at its own netPerTank.
  const activeStartNetKg = tanksSwitchedCount === 0 ? open.netKg : cfg.netPerTank;
  const activeTankSoldKg = Math.max(0, round2(activeStartNetKg - currentNetKg));
  const totalSoldKg = round2(finishedSoldKg + activeTankSoldKg);
  const baseNet = Math.max(1, getKegConfig(product).netPerTank);
  const soldTankFraction = round4(totalSoldKg / baseNet);

  let sellPrice = cfg.sellingPricePerTank;
  let buyPrice = cfg.buyingPricePerTank;
  let sellPerKg = cfg.sellingPricePerKg;
  let buyPerKg = cfg.buyingPricePerKg;
  let revenue: number;
  let cogs: number;

  if (cfg.pricingMode === 'PER_KG') {
    // Exact constant per-kg rate across all tanks (finished + active), rounded once at final KES total
    revenue = round2(totalSoldKg * sellPerKg);
    cogs = buyPerKg > 0 ? round2(totalSoldKg * buyPerKg) : 0;
  } else {
    sellPrice =
      ssi.activeTankSellingPrice !== undefined && Number(ssi.activeTankSellingPrice) >= 0
        ? Number(ssi.activeTankSellingPrice)
        : Number(ssi.sellingPrice ?? cfg.sellingPricePerTank) || cfg.sellingPricePerTank;
    buyPrice =
      ssi.activeTankBuyingPrice !== undefined && Number(ssi.activeTankBuyingPrice) >= 0
        ? Number(ssi.activeTankBuyingPrice)
        : Number(ssi.buyingPrice ?? cfg.buyingPricePerTank) || cfg.buyingPricePerTank;
    sellPerKg = cfg.netPerTank > 0 ? round2(sellPrice / cfg.netPerTank) : 0;
    buyPerKg = cfg.netPerTank > 0 ? round2(buyPrice / cfg.netPerTank) : 0;

    // Use locked finished-tank revenue/COGS when available so variable tank prices never drift retroactively
    const activeRevenue = round2((activeTankSoldKg / cfg.netPerTank) * sellPrice);
    const activeCogs = buyPrice > 0 ? round2((activeTankSoldKg / cfg.netPerTank) * buyPrice) : 0;

    const hasFinishedRev = ssi.tanksFinishedRevenue !== undefined && Number.isFinite(Number(ssi.tanksFinishedRevenue));
    revenue = hasFinishedRev
      ? round2(Number(ssi.tanksFinishedRevenue || 0) + activeRevenue)
      : round2((totalSoldKg / cfg.netPerTank) * sellPrice);
    const hasFinishedCogs = ssi.tanksFinishedCogs !== undefined && Number.isFinite(Number(ssi.tanksFinishedCogs));
    cogs = hasFinishedCogs
      ? round2(Number(ssi.tanksFinishedCogs || 0) + activeCogs)
      : buyPrice > 0
      ? round2((totalSoldKg / cfg.netPerTank) * buyPrice)
      : 0;
  }
  const profit = round2(revenue - cogs);

  return {
    pricingMode: cfg.pricingMode,
    openingTankGrossKg: open.activeTankGrossKg,
    currentGrossKg,
    openingNetKg: open.netKg,
    currentNetKg,
    activeTankSoldKg,
    finishedSoldKg,
    totalSoldKg,
    soldTankFraction,
    revenue,
    cogs,
    profit,
    pendingTanks: cur.pendingTanks,
    pendingTankList: cur.pendingTankList,
    tanksSwitchedCount,
    fullWeightKg: cfg.fullWeightKg,
    emptyWeightKg: cfg.emptyWeightKg,
    sellingPricePerTank: sellPrice,
    buyingPricePerTank: buyPrice,
    sellingPricePerKg: sellPerKg,
    buyingPricePerKg: buyPerKg,
    status: getKegStatus(currentGrossKg, product, ssi),
  };
}

export function formatKegWeight(kg: number): string {
  return Number.isInteger(kg) ? `${kg}` : kg.toFixed(1);
}

export function formatKegBadge(state: Pick<KegTankState, 'activeTankGrossKg' | 'pendingTanks'>): string {
  const w = formatKegWeight(state.activeTankGrossKg);
  return state.pendingTanks > 0 ? `${w}kg +${state.pendingTanks}` : `${w}kg`;
}
