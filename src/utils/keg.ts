import { InventoryItem, Product, ShiftStockItem } from '../types';

export type KegStatus = 'OK' | 'LOW' | 'EMPTY';

export interface KegConfig {
  fullWeightKg: number;
  emptyWeightKg: number;
  netPerTank: number;
  lowStockWeightKg: number;
  sellingPricePerTank: number;
  buyingPricePerTank: number;
}

export interface KegTankState {
  activeTankGrossKg: number;
  pendingTanks: number;
  netKg: number;
  totalNetKg: number;
  status: KegStatus;
}

export interface KegShiftSalesResult {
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
  tanksSwitchedCount: number;
  status: KegStatus;
}

export type KegProductLike = Partial<
  Pick<Product, 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'>
>;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

export function isKegProduct(product?: Pick<Product, 'measurementMode'> | null): boolean {
  return product?.measurementMode === 'KEG';
}

export function getKegConfig(product?: KegProductLike | null): KegConfig {
  const rawFull = Number(product?.fullWeightKg);
  const fullWeightKg = Number.isFinite(rawFull) && rawFull > 0 ? rawFull : 60;

  const rawEmpty = Number(product?.emptyWeightKg);
  const emptyWeightKg =
    Number.isFinite(rawEmpty) && rawEmpty >= 0 && rawEmpty < fullWeightKg ? rawEmpty : Math.min(12, Math.max(0, fullWeightKg - 1));

  const netPerTank = Math.max(1, round2(fullWeightKg - emptyWeightKg));

  const rawLow = product?.lowStockWeightKg;
  const parsedLow = rawLow !== undefined && rawLow !== null ? Number(rawLow) : NaN;
  const lowStockWeightKg =
    Number.isFinite(parsedLow) && parsedLow >= emptyWeightKg && parsedLow <= fullWeightKg
      ? round2(parsedLow)
      : round2(emptyWeightKg + netPerTank * 0.2);

  return {
    fullWeightKg: round2(fullWeightKg),
    emptyWeightKg: round2(emptyWeightKg),
    netPerTank,
    lowStockWeightKg,
    sellingPricePerTank: Math.max(0, Number(product?.sellingPrice || 0)),
    buyingPricePerTank: Math.max(0, Number(product?.buyingPrice || 0)),
  };
}

export function clampKegGrossKg(grossKg: number, product?: KegProductLike | null): number {
  const cfg = getKegConfig(product);
  const num = Number.isFinite(Number(grossKg)) ? Number(grossKg) : cfg.emptyWeightKg;
  return round2(Math.min(cfg.fullWeightKg, Math.max(cfg.emptyWeightKg, num)));
}

export function getKegNetKg(grossKg: number, product?: KegProductLike | null): number {
  const cfg = getKegConfig(product);
  return Math.max(0, round2(Number(grossKg || 0) - cfg.emptyWeightKg));
}

export function getKegStatus(activeTankGrossKg: number, product?: KegProductLike | null): KegStatus {
  const cfg = getKegConfig(product);
  if (activeTankGrossKg <= cfg.emptyWeightKg + 0.001) return 'EMPTY';
  if (activeTankGrossKg <= cfg.lowStockWeightKg + 0.001) return 'LOW';
  return 'OK';
}

export function kegToCompatCount(
  activeTankGrossKg: number,
  pendingTanks: number,
  product?: KegProductLike | null
): number {
  const cfg = getKegConfig(product);
  const openNet = getKegNetKg(activeTankGrossKg, product);
  const pend = Math.max(0, Math.floor(Number(pendingTanks) || 0));
  return round4((openNet + pend * cfg.netPerTank) / cfg.netPerTank);
}

export function buildKegState(
  activeTankGrossKg: number,
  pendingTanks: number,
  product?: Pick<Product, 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'> | null
): KegTankState {
  const cfg = getKegConfig(product);
  const cleanGross = clampKegGrossKg(activeTankGrossKg, product);
  const cleanPending = Math.max(0, Math.floor(Number(pendingTanks) || 0));
  const netKg = getKegNetKg(cleanGross, product);
  return {
    activeTankGrossKg: cleanGross,
    pendingTanks: cleanPending,
    netKg,
    totalNetKg: round2(netKg + cleanPending * cfg.netPerTank),
    status: getKegStatus(cleanGross, product),
  };
}

export function resolveInventoryKeg(
  inv: Pick<InventoryItem, 'quantityOnHand' | 'activeTankGrossKg' | 'pendingTanks'> | undefined | null,
  product?: Pick<Product, 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'> | null
): KegTankState {
  const cfg = getKegConfig(product);
  if (inv && inv.activeTankGrossKg !== undefined && inv.activeTankGrossKg !== null && Number.isFinite(Number(inv.activeTankGrossKg))) {
    return buildKegState(Number(inv.activeTankGrossKg), Number(inv.pendingTanks || 0), product);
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
  ssi: Pick<ShiftStockItem, 'openingPhysicalCount' | 'openingTankGrossKg' | 'openingPendingTanks'> | undefined | null,
  product?: Pick<Product, 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'> | null
): KegTankState {
  const cfg = getKegConfig(product);
  if (ssi && ssi.openingTankGrossKg !== undefined && ssi.openingTankGrossKg !== null && Number.isFinite(Number(ssi.openingTankGrossKg))) {
    return buildKegState(Number(ssi.openingTankGrossKg), Number(ssi.openingPendingTanks || 0), product);
  }
  return resolveInventoryKeg(
    ssi ? { quantityOnHand: ssi.openingPhysicalCount } : { quantityOnHand: cfg.emptyWeightKg > 0 ? 0 : 1 },
    product
  );
}

export function resolveCurrentKeg(
  ssi: Pick<ShiftStockItem, 'openingPhysicalCount' | 'openingTankGrossKg' | 'openingPendingTanks' | 'closingGrossWeightKg' | 'pendingTanks'> | undefined | null,
  product?: Pick<Product, 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'> | null
): KegTankState {
  const open = resolveOpeningKeg(ssi, product);
  const gross =
    ssi && ssi.closingGrossWeightKg !== undefined && ssi.closingGrossWeightKg !== null && Number.isFinite(Number(ssi.closingGrossWeightKg))
      ? Number(ssi.closingGrossWeightKg)
      : open.activeTankGrossKg;
  const pending =
    ssi && ssi.pendingTanks !== undefined && ssi.pendingTanks !== null && Number.isFinite(Number(ssi.pendingTanks))
      ? Number(ssi.pendingTanks)
      : open.pendingTanks;
  return buildKegState(gross, pending, product);
}

export function calculateKegShiftSales(
  ssi: Pick<
    ShiftStockItem,
    | 'openingPhysicalCount'
    | 'openingTankGrossKg'
    | 'openingPendingTanks'
    | 'closingGrossWeightKg'
    | 'pendingTanks'
    | 'tanksSwitchedCount'
    | 'tanksFinishedSoldKg'
    | 'sellingPrice'
    | 'buyingPrice'
  >,
  product?: Pick<Product, 'fullWeightKg' | 'emptyWeightKg' | 'lowStockWeightKg' | 'sellingPrice' | 'buyingPrice'> | null,
  overrideGrossKg?: number
): KegShiftSalesResult {
  const cfg = getKegConfig(product);
  const open = resolveOpeningKeg(ssi, product);
  const cur = resolveCurrentKeg(ssi, product);
  const currentGrossKg = overrideGrossKg !== undefined ? clampKegGrossKg(overrideGrossKg, product) : cur.activeTankGrossKg;
  const currentNetKg = getKegNetKg(currentGrossKg, product);

  const tanksSwitchedCount = Math.max(0, Math.floor(Number(ssi.tanksSwitchedCount || 0)));
  const finishedSoldKg = Math.max(0, round2(Number(ssi.tanksFinishedSoldKg || 0)));

  // Tank 1 starts at openingNetKg; after switching to a new full tank, active tank started at netPerTank.
  const activeStartNetKg = tanksSwitchedCount === 0 ? open.netKg : cfg.netPerTank;
  const activeTankSoldKg = Math.max(0, round2(activeStartNetKg - currentNetKg));
  const totalSoldKg = round2(finishedSoldKg + activeTankSoldKg);
  const soldTankFraction = round4(totalSoldKg / cfg.netPerTank);

  const sellPrice = Number(ssi.sellingPrice ?? cfg.sellingPricePerTank) || cfg.sellingPricePerTank;
  const buyPrice = Number(ssi.buyingPrice ?? cfg.buyingPricePerTank) || cfg.buyingPricePerTank;

  // Compute revenue/COGS directly from exact kg/netPerTank ratio (zero 2-decimal drift)
  const revenue = round2((totalSoldKg / cfg.netPerTank) * sellPrice);
  const cogs = buyPrice > 0 ? round2((totalSoldKg / cfg.netPerTank) * buyPrice) : 0;
  const profit = round2(revenue - cogs);

  return {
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
    tanksSwitchedCount,
    status: getKegStatus(currentGrossKg, product),
  };
}

export function formatKegBadge(state: Pick<KegTankState, 'activeTankGrossKg' | 'pendingTanks'>): string {
  const w = Number.isInteger(state.activeTankGrossKg)
    ? `${state.activeTankGrossKg}`
    : state.activeTankGrossKg.toFixed(1);
  return state.pendingTanks > 0 ? `${w}kg +${state.pendingTanks}` : `${w}kg`;
}
