import type { Metadata } from 'next';
import { AssetDetailView } from '@/components/asset/AssetDetailView';
import {
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type LeverageTier,
  type StandardSizeUsd,
} from '@/lib/types';

export const dynamic = 'force-dynamic';

interface AssetPageProps {
  params: Promise<{ symbol: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseInitialSize(raw: string | undefined): StandardSizeUsd {
  const n = Number(raw);
  return (STANDARD_SIZES_USD as readonly number[]).includes(n)
    ? (n as StandardSizeUsd)
    : 10000;
}

function parseInitialLeverage(raw: string | undefined): LeverageTier {
  const n = Number(raw);
  return (STANDARD_LEVERAGES as readonly number[]).includes(n) ? (n as LeverageTier) : 2;
}

export async function generateMetadata({ params }: AssetPageProps): Promise<Metadata> {
  const { symbol } = await params;
  return { title: `${symbol.toUpperCase()} Carry Detail — BasisDesk` };
}

export default async function AssetPage({ params, searchParams }: AssetPageProps) {
  const [{ symbol }, resolvedSearch] = await Promise.all([params, searchParams]);
  const initialSizeUsd = parseInitialSize(firstParam(resolvedSearch.size));
  const initialLeverage = parseInitialLeverage(firstParam(resolvedSearch.leverage));

  return (
    <AssetDetailView
      symbol={decodeURIComponent(symbol)}
      initialSizeUsd={initialSizeUsd}
      initialLeverage={initialLeverage}
    />
  );
}
