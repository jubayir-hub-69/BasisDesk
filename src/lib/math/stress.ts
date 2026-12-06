import type { MarginTier } from '@/lib/types';
import { computeCapitalRequiredUsd } from './carry';

export const DEFAULT_STRESS_LEVERAGES: readonly number[] = [2, 3, 5];
export const DEFAULT_PRICE_SHOCKS: readonly number[] = [0.2, 0.4];

export interface RawHyperliquidMarginTier {
  lowerBound: string | number;
  maxLeverage: number;
}

export interface RawHyperliquidMarginTableDef {
  description?: string;
  marginTiers: ReadonlyArray<RawHyperliquidMarginTier>;
}

/**
 * Exact nested tuple shape observed in live Hyperliquid `meta.marginTables`:
 *   [tableId, { description: string, marginTiers: Array<{ lowerBound: string, maxLeverage: number }> }]
 */
export type RawHyperliquidMarginTableTuple = readonly [
  tableId: number,
  definition: RawHyperliquidMarginTableDef,
];

export interface ResolveHyperliquidAssetMarginTiersInput {
  /** `universe[i].marginTableId` (may be absent from `meta.marginTables` for flat-leverage assets like WIF). */
  marginTableId?: number | null;
  /** `universe[i].maxLeverage`, used as flat-tier fallback when `marginTableId` is not in `meta.marginTables`. */
  maxLeverage: number;
  /** Raw `meta.marginTables` tuples or pre-parsed `Map<tableId, MarginTier[]>`. */
  marginTables?:
    | ReadonlyArray<RawHyperliquidMarginTableTuple>
    | ReadonlyMap<number, ReadonlyArray<MarginTier>>;
}

export interface StressShockResult {
  /** Positive fractional upward price shock (e.g. 0.2 for +20%). */
  shockFraction: number;
  /** Shock expressed as percentage points (e.g. 20 for +20%). */
  shockPct: number;
  /** Additional margin top-up USD required to survive the shock without liquidation: T(x). */
  marginTopUpUsd: number;
  /** Whether the isolated short position would be liquidated at this shock without top-up. */
  liquidatedWithoutTopUp: boolean;
}

export interface StressTableRow {
  leverage: number;
  notionalUsd: number;
  initialMarginUsd: number;
  capitalRequiredUsd: number;
  maintenanceMarginRate: number;
  /** Upward price rise fraction x_liq = (1 + 1 / L) / (1 + m) - 1 that triggers liquidation. */
  liquidationPriceRiseFraction: number;
  /** Liquidation price rise expressed in percentage points (x_liq * 100). */
  liquidationPriceRisePct: number;
  shocks: StressShockResult[];
}

export interface StressTableInput {
  notionalUsd: number;
  /**
   * Maintenance margin rate `m` resolved from Hyperliquid's `meta` marginTables
   * via `resolveMaintenanceMarginRate(notionalUsd, marginTiers)`. Never hard-code `m`.
   */
  maintenanceMarginRate: number;
  /** Leverage tiers to evaluate (defaults to [2, 3, 5]). */
  leverages?: ReadonlyArray<number>;
  /** Upward price shock fractions to evaluate (defaults to [0.2, 0.4]). */
  shocks?: ReadonlyArray<number>;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function assertFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${String(value)}`);
  }
}

function assertPositive(value: number, name: string): void {
  assertFinite(value, name);
  if (value <= 0) {
    throw new RangeError(`${name} must be > 0, received ${value}`);
  }
}

function assertNonNegative(value: number, name: string): void {
  assertFinite(value, name);
  if (value < 0) {
    throw new RangeError(`${name} must be >= 0, received ${value}`);
  }
}

function assertMaintenanceMarginRate(m: number): void {
  assertFinite(m, 'maintenanceMarginRate');
  if (m <= 0 || m >= 1) {
    throw new RangeError(`maintenanceMarginRate must be in (0, 1), received ${m}`);
  }
}

/**
 * Convert raw Hyperliquid `meta` marginTables tiers (`{ lowerBound, maxLeverage }`)
 * into typed `MarginTier[]` sorted by `lowerBoundUsd` ascending.
 *
 * Hyperliquid defines maintenance margin rate for each tier as:
 *   m = 1 / (2 * maxLeverage)
 */
export function parseHyperliquidMarginTiers(
  rawTiers: ReadonlyArray<RawHyperliquidMarginTier>,
): MarginTier[] {
  if (rawTiers.length === 0) {
    throw new RangeError('rawTiers must contain at least one margin tier');
  }

  const parsed: MarginTier[] = rawTiers.map((tier, index) => {
    const lowerBoundUsd =
      typeof tier.lowerBound === 'string' ? Number(tier.lowerBound) : tier.lowerBound;
    assertNonNegative(lowerBoundUsd, `rawTiers[${index}].lowerBound`);
    assertPositive(tier.maxLeverage, `rawTiers[${index}].maxLeverage`);

    const maintenanceMarginRate = 1 / (2 * tier.maxLeverage);
    assertMaintenanceMarginRate(maintenanceMarginRate);

    return {
      lowerBoundUsd,
      maxLeverage: tier.maxLeverage,
      maintenanceMarginRate,
    };
  });

  return parsed.sort((a, b) => a.lowerBoundUsd - b.lowerBoundUsd);
}

/**
 * Build a single flat maintenance margin tier from `universe[i].maxLeverage`
 * (`m = 1 / (2 * maxLeverage)`). Used for Hyperliquid flat-leverage assets
 * whose `marginTableId` is omitted from `meta.marginTables` (e.g. WIF: 5x -> m = 0.10).
 */
export function buildFlatMarginTier(maxLeverage: number): MarginTier[] {
  assertPositive(maxLeverage, 'maxLeverage');
  const maintenanceMarginRate = 1 / (2 * maxLeverage);
  assertMaintenanceMarginRate(maintenanceMarginRate);

  return [
    {
      lowerBoundUsd: 0,
      maxLeverage,
      maintenanceMarginRate,
    },
  ];
}

/**
 * Parse Hyperliquid `meta.marginTables` nested tuples:
 *   `Array<[tableId, { description, marginTiers: Array<{ lowerBound, maxLeverage }> }]>`
 * into a lookup map keyed by `tableId`.
 */
export function parseHyperliquidMarginTables(
  marginTables: ReadonlyArray<RawHyperliquidMarginTableTuple>,
): Map<number, MarginTier[]> {
  const tableMap = new Map<number, MarginTier[]>();

  for (let i = 0; i < marginTables.length; i += 1) {
    const [tableId, definition] = marginTables[i];
    assertFinite(tableId, `marginTables[${i}][0]`);
    if (!definition || !Array.isArray(definition.marginTiers)) {
      throw new RangeError(
        `marginTables[${i}][1].marginTiers must be a non-empty array for tableId=${tableId}`,
      );
    }
    tableMap.set(tableId, parseHyperliquidMarginTiers(definition.marginTiers));
  }

  return tableMap;
}

/**
 * Resolve the full `MarginTier[]` for a Hyperliquid universe asset:
 * 1. Looks up `marginTableId` in `meta.marginTables` (supports raw tuples or a pre-parsed Map).
 * 2. When `marginTableId` is absent from `meta.marginTables` (flat-leverage assets such as WIF
 *    where `marginTableId = 5` is omitted from tiered tables `[50..56]`), falls back to a
 *    single flat tier derived from `universe.maxLeverage`:
 *      `[{ lowerBoundUsd: 0, maxLeverage, maintenanceMarginRate: 1 / (2 * maxLeverage) }]`.
 */
export function resolveHyperliquidAssetMarginTiers(
  input: ResolveHyperliquidAssetMarginTiersInput,
): MarginTier[] {
  assertPositive(input.maxLeverage, 'maxLeverage');
  assertMaintenanceMarginRate(1 / (2 * input.maxLeverage));

  if (
    input.marginTableId !== undefined &&
    input.marginTableId !== null &&
    input.marginTables !== undefined
  ) {
    assertFinite(input.marginTableId, 'marginTableId');

    if ('get' in input.marginTables) {
      const found = input.marginTables.get(input.marginTableId);
      if (found && found.length > 0) {
        return [...found];
      }
    } else {
      const tuple = input.marginTables.find(([id]) => id === input.marginTableId);
      if (tuple) {
        return parseHyperliquidMarginTiers(tuple[1].marginTiers);
      }
    }
  }

  return buildFlatMarginTier(input.maxLeverage);
}

/**
 * Select the applicable Hyperliquid `MarginTier` for `notionalUsd` from `marginTiers`.
 * Sorts tiers by `lowerBoundUsd` descending (without mutating the input array) and selects
 * the highest tier whose `lowerBoundUsd <= notionalUsd`.
 */
export function resolveMarginTier(
  notionalUsd: number,
  marginTiers: ReadonlyArray<MarginTier>,
): MarginTier {
  assertNonNegative(notionalUsd, 'notionalUsd');

  if (marginTiers.length === 0) {
    throw new RangeError('marginTiers must contain at least one tier from venue metadata');
  }

  for (let i = 0; i < marginTiers.length; i += 1) {
    const tier = marginTiers[i];
    assertNonNegative(tier.lowerBoundUsd, `marginTiers[${i}].lowerBoundUsd`);
    assertPositive(tier.maxLeverage, `marginTiers[${i}].maxLeverage`);
    assertMaintenanceMarginRate(tier.maintenanceMarginRate);
  }

  const sortedDesc = [...marginTiers].sort((a, b) => b.lowerBoundUsd - a.lowerBoundUsd);
  const matched = sortedDesc.find((tier) => notionalUsd >= tier.lowerBoundUsd);

  if (!matched) {
    const minLowerBound = sortedDesc[sortedDesc.length - 1].lowerBoundUsd;
    throw new RangeError(
      `No margin tier covers notionalUsd=${notionalUsd} (lowest lowerBoundUsd=${minLowerBound})`,
    );
  }

  return matched;
}

/**
 * Resolve the maintenance margin rate `m` for a given position notional from
 * Hyperliquid `meta` marginTables tiers.
 */
export function resolveMaintenanceMarginRate(
  notionalUsd: number,
  marginTiers: ReadonlyArray<MarginTier>,
): number {
  return resolveMarginTier(notionalUsd, marginTiers).maintenanceMarginRate;
}

/**
 * Isolated short liquidation price rise fraction:
 *   x_liq = (1 + 1 / L) / (1 + m) - 1
 */
export function computeShortLiquidationPriceRiseFraction(
  leverage: number,
  maintenanceMarginRate: number,
): number {
  assertPositive(leverage, 'leverage');
  assertMaintenanceMarginRate(maintenanceMarginRate);

  return normalizeZero((1 + 1 / leverage) / (1 + maintenanceMarginRate) - 1);
}

/**
 * Margin top-up USD required to survive an upward price rise fraction `x` on an isolated short:
 *   T(x) = Math.max(0, N * x + m * N * (1 + x) - N / L)
 */
export function computeMarginTopUpUsd(
  notionalUsd: number,
  leverage: number,
  maintenanceMarginRate: number,
  shockFraction: number,
): number {
  assertPositive(notionalUsd, 'notionalUsd');
  assertPositive(leverage, 'leverage');
  assertMaintenanceMarginRate(maintenanceMarginRate);
  assertNonNegative(shockFraction, 'shockFraction');

  const rawTopUp =
    notionalUsd * shockFraction +
    maintenanceMarginRate * notionalUsd * (1 + shockFraction) -
    notionalUsd / leverage;

  return normalizeZero(Math.max(0, rawTopUp));
}

/**
 * Build the structured liquidation stress table across leverage tiers and upward price shocks.
 */
export function computeStressTable(input: StressTableInput): StressTableRow[] {
  assertPositive(input.notionalUsd, 'notionalUsd');
  assertMaintenanceMarginRate(input.maintenanceMarginRate);

  const leverages = input.leverages ?? DEFAULT_STRESS_LEVERAGES;
  const shocks = input.shocks ?? DEFAULT_PRICE_SHOCKS;

  if (leverages.length === 0) {
    throw new RangeError('leverages must contain at least one leverage tier');
  }

  for (const shock of shocks) {
    assertNonNegative(shock, 'shockFraction');
  }

  return leverages.map((leverage) => {
    assertPositive(leverage, 'leverage');

    const initialMarginUsd = normalizeZero(input.notionalUsd / leverage);
    const capitalRequiredUsd = computeCapitalRequiredUsd(input.notionalUsd, leverage);
    const liquidationPriceRiseFraction = computeShortLiquidationPriceRiseFraction(
      leverage,
      input.maintenanceMarginRate,
    );
    const liquidationPriceRisePct = normalizeZero(liquidationPriceRiseFraction * 100);

    const shockResults: StressShockResult[] = shocks.map((shockFraction) => {
      const marginTopUpUsd = computeMarginTopUpUsd(
        input.notionalUsd,
        leverage,
        input.maintenanceMarginRate,
        shockFraction,
      );

      return {
        shockFraction,
        shockPct: normalizeZero(shockFraction * 100),
        marginTopUpUsd,
        liquidatedWithoutTopUp: shockFraction >= liquidationPriceRiseFraction,
      };
    });

    return {
      leverage,
      notionalUsd: input.notionalUsd,
      initialMarginUsd,
      capitalRequiredUsd,
      maintenanceMarginRate: input.maintenanceMarginRate,
      liquidationPriceRiseFraction,
      liquidationPriceRisePct,
      shocks: shockResults,
    };
  });
}
