import { InventoryItem, Product, ShiftStockItem } from '../types';

export interface MakaliCount {
  units: number;
  remainderKes: number;
  totalKes: number;
}

export function isMakaliProduct(product?: Pick<Product, 'measurementMode'> | null): boolean {
  return product?.measurementMode === 'MAKALI';
}

export function isMuratinaProduct(product?: Pick<Product, 'measurementMode'> | null): boolean {
  return product?.measurementMode === 'MURATINA';
}

/**
 * Both MAKALI and MURATINA use exact integer-shilling whole-unit + cash-remainder math.
 * Decimal units are never used in calculation or display.
 */
export function isUnitPlusCashProduct(product?: Pick<Product, 'measurementMode'> | null): boolean {
  return product?.measurementMode === 'MAKALI' || product?.measurementMode === 'MURATINA';
}

/**
 * Returns the container capacity suffix for Muratina (e.g. "10L", "20L", "0L").
 * Preserves 0L explicitly instead of falling back to 10L.
 */
export function getContainerVolumeLabel(
  product?: Pick<Product, 'measurementMode' | 'volumeTotal'> | null
): string {
  if (!isMuratinaProduct(product)) return '';
  const raw = product?.volumeTotal;
  if (raw === undefined || raw === null) return '';
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return '';
  return `${num}L`;
}

export function getMakaliUnitPrice(
  product?: Pick<Product, 'pricePerUnit' | 'sellingPrice'> | null,
  fallbackPrice = 0
): number {
  const raw = product?.pricePerUnit && product.pricePerUnit > 0
    ? product.pricePerUnit
    : product?.sellingPrice && product.sellingPrice > 0
    ? product.sellingPrice
    : fallbackPrice;
  return Math.max(0, Math.round(Number(raw) || 0));
}

/**
 * Normalize whole units + extra shillings into exact integer cash value.
 * Rolls over full units whenever remainderKes >= unitPrice.
 */
export function normalizeMakali(
  units: number,
  remainderKes: number,
  unitPrice: number
): MakaliCount {
  const price = Math.max(0, Math.round(Number(unitPrice) || 0));
  const cleanUnits = Math.max(0, Math.floor(Number(units) || 0));
  const cleanRem = Math.max(0, Math.round(Number(remainderKes) || 0));
  const totalKes = Math.round(cleanUnits * price + cleanRem);

  if (price <= 0) {
    return { units: cleanUnits, remainderKes: cleanRem, totalKes };
  }

  return {
    units: Math.floor(totalKes / price),
    remainderKes: totalKes % price,
    totalKes,
  };
}

/**
 * Convert an exact integer shilling total into whole units + extra shillings.
 */
export function kesToMakali(totalKes: number, unitPrice: number): MakaliCount {
  const price = Math.max(0, Math.round(Number(unitPrice) || 0));
  const cleanTotal = Math.max(0, Math.round(Number(totalKes) || 0));
  if (price <= 0) {
    return { units: 0, remainderKes: cleanTotal, totalKes: cleanTotal };
  }
  return {
    units: Math.floor(cleanTotal / price),
    remainderKes: cleanTotal % price,
    totalKes: cleanTotal,
  };
}

/**
 * Backward-compatibility converter for legacy decimal quantities stored before integer cash mode.
 * Example: 2.6 at KES 450 => 1170 KES => 2 units + 270 sh
 * Example: 1.2888888888888888 at KES 450 => 580 KES => 1 unit + 130 sh
 */
export function decimalToMakali(decimalQty: number, unitPrice: number): MakaliCount {
  const price = Math.max(0, Math.round(Number(unitPrice) || 0));
  const qty = Math.max(0, Number(decimalQty) || 0);
  if (price <= 0) {
    return { units: Math.floor(qty), remainderKes: 0, totalKes: 0 };
  }
  return kesToMakali(Math.round(qty * price), price);
}

/**
 * Format a unit+cash measured drink count without ever showing decimal units.
 * Makali:   (2, 270)       => "2 + 270 sh"
 * Muratina: (2, 820, 10L)  => "2(10L) + 820 sh"
 * Whole:    (6, 0)         => "6"   |  (1, 0, 10L) => "1(10L)"
 */
export function formatMakali(
  units: number,
  remainderKes: number,
  unitPrice?: number,
  productOrLabel?: Pick<Product, 'measurementMode' | 'volumeTotal'> | string | null
): string {
  const normalized =
    unitPrice && unitPrice > 0
      ? normalizeMakali(units, remainderKes, unitPrice)
      : {
          units: Math.max(0, Math.floor(Number(units) || 0)),
          remainderKes: Math.max(0, Math.round(Number(remainderKes) || 0)),
          totalKes: 0,
        };

  const volLabel =
    typeof productOrLabel === 'string'
      ? productOrLabel
      : getContainerVolumeLabel(productOrLabel);
  const unitText = volLabel ? `${normalized.units}(${volLabel})` : `${normalized.units}`;

  if (normalized.remainderKes > 0) {
    return `${unitText} + ${normalized.remainderKes} sh`;
  }
  return unitText;
}

export function formatMakaliWithCash(
  units: number,
  remainderKes: number,
  unitPrice: number,
  productOrLabel?: Pick<Product, 'measurementMode' | 'volumeTotal'> | string | null
): string {
  const count = normalizeMakali(units, remainderKes, unitPrice);
  const base = formatMakali(count.units, count.remainderKes, unitPrice, productOrLabel);
  return `${base} (KES ${count.totalKes.toLocaleString()})`;
}

export function resolveInventoryMakali(
  inv: Pick<InventoryItem, 'quantityOnHand' | 'unitsOnHand' | 'valueRemainder'> | undefined,
  product: Pick<Product, 'pricePerUnit' | 'sellingPrice'>
): MakaliCount {
  const unitPrice = getMakaliUnitPrice(product);
  if (!inv) return normalizeMakali(0, 0, unitPrice);
  if (inv.unitsOnHand !== undefined || inv.valueRemainder !== undefined) {
    return normalizeMakali(inv.unitsOnHand ?? 0, inv.valueRemainder ?? 0, unitPrice);
  }
  return decimalToMakali(inv.quantityOnHand || 0, unitPrice);
}

export function resolveOpeningMakali(
  item: Pick<ShiftStockItem, 'openingPhysicalCount' | 'openingUnits' | 'openingValueRemainder' | 'sellingPrice'>,
  product?: Pick<Product, 'pricePerUnit' | 'sellingPrice'> | null
): MakaliCount {
  const unitPrice = getMakaliUnitPrice(product, item.sellingPrice);
  if (item.openingUnits !== undefined || item.openingValueRemainder !== undefined) {
    return normalizeMakali(item.openingUnits ?? 0, item.openingValueRemainder ?? 0, unitPrice);
  }
  return decimalToMakali(item.openingPhysicalCount || 0, unitPrice);
}

export function resolveAvailableMakali(
  item: Pick<
    ShiftStockItem,
    | 'openingPhysicalCount'
    | 'openingUnits'
    | 'openingValueRemainder'
    | 'additions'
    | 'transfersIn'
    | 'transfersOut'
    | 'damages'
    | 'ownerAdjustments'
    | 'sellingPrice'
  >,
  product?: Pick<Product, 'pricePerUnit' | 'sellingPrice'> | null
): MakaliCount {
  const unitPrice = getMakaliUnitPrice(product, item.sellingPrice);
  const open = resolveOpeningMakali(item, product);
  const deltaUnits =
    Number(item.additions || 0) +
    Number(item.transfersIn || 0) -
    Number(item.transfersOut || 0) -
    Number(item.damages || 0) +
    Number(item.ownerAdjustments || 0);
  const deltaKes = Math.round(deltaUnits * unitPrice);
  return kesToMakali(Math.max(0, open.totalKes + deltaKes), unitPrice);
}

export function resolveClosingMakali(
  item: Pick<
    ShiftStockItem,
    | 'closingUnits'
    | 'closingValueRemainder'
    | 'closingPhysicalCount'
    | 'openingPhysicalCount'
    | 'openingUnits'
    | 'openingValueRemainder'
    | 'additions'
    | 'transfersIn'
    | 'transfersOut'
    | 'damages'
    | 'ownerAdjustments'
    | 'sellingPrice'
  >,
  product?: Pick<Product, 'pricePerUnit' | 'sellingPrice'> | null,
  fallbackDecimalCount?: number
): MakaliCount {
  const unitPrice = getMakaliUnitPrice(product, item.sellingPrice);
  if (item.closingUnits !== undefined || item.closingValueRemainder !== undefined) {
    return normalizeMakali(item.closingUnits ?? 0, item.closingValueRemainder ?? 0, unitPrice);
  }
  if (item.closingPhysicalCount !== undefined) {
    return decimalToMakali(item.closingPhysicalCount, unitPrice);
  }
  if (fallbackDecimalCount !== undefined) {
    return decimalToMakali(fallbackDecimalCount, unitPrice);
  }
  return resolveAvailableMakali(item, product);
}

export function calculateMakaliSold(
  available: MakaliCount,
  closing: MakaliCount,
  unitPrice: number
): {
  sold: MakaliCount;
  overage: MakaliCount;
  soldExactRatio: number;
} {
  const soldKes = Math.max(0, available.totalKes - closing.totalKes);
  const overageKes = closing.totalKes > available.totalKes ? closing.totalKes - available.totalKes : 0;
  const price = Math.max(0, Math.round(Number(unitPrice) || 0));
  return {
    sold: kesToMakali(soldKes, price),
    overage: kesToMakali(overageKes, price),
    soldExactRatio: price > 0 ? soldKes / price : 0,
  };
}

/**
 * Format a numeric Makali delta (like +6 or +0.6) without decimal units when possible.
 */
export function formatMakaliDelta(
  deltaQty: number,
  unitPrice: number,
  explicitUnits?: number,
  explicitRemKes?: number,
  productOrLabel?: Pick<Product, 'measurementMode' | 'volumeTotal'> | string | null
): string {
  const sign = deltaQty < 0 ? '-' : deltaQty > 0 ? '+' : '';
  if (explicitUnits !== undefined || explicitRemKes !== undefined) {
    const absCount = normalizeMakali(
      Math.abs(explicitUnits ?? 0),
      Math.abs(explicitRemKes ?? 0),
      unitPrice
    );
    return absCount.totalKes === 0
      ? '0'
      : `${sign}${formatMakali(absCount.units, absCount.remainderKes, unitPrice, productOrLabel)}`;
  }
  const absQty = Math.abs(Number(deltaQty) || 0);
  if (absQty === 0) return '0';
  const count = decimalToMakali(absQty, unitPrice);
  return `${sign}${formatMakali(count.units, count.remainderKes, unitPrice, productOrLabel)}`;
}

/**
 * Convenience ratio for legacy numeric fields (quantityOnHand, openingPhysicalCount, etc.).
 * Never used for Makali cash calculation or display!
 */
export function makaliToCompatNumber(totalKes: number, unitPrice: number): number {
  const price = Math.max(0, Math.round(Number(unitPrice) || 0));
  if (price <= 0) return 0;
  return totalKes / price;
}
