import type { Metadata } from 'next';
import { normalizeAssetSymbol } from '@/lib/assets';
import { PaperBlotterView, type BlotterPrefill } from '@/components/blotter/PaperBlotterView';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Paper Blotter — BasisDesk',
  description:
    'Multi-user paper carry blotter locking live spot, perp, and Jupiter execution friction with Hyperliquid hourly funding print reconciliation.',
};

interface BlotterPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parsePrefill(params: Record<string, string | string[] | undefined>): BlotterPrefill | null {
  const rawAsset = firstParam(params.asset);
  if (!rawAsset) return null;
  const asset = normalizeAssetSymbol(rawAsset);
  if (!asset) return null;

  const rawSize = Number(firstParam(params.size));
  const sizeUsd =
    Number.isFinite(rawSize) && rawSize >= 100 && rawSize <= 1_000_000 ? rawSize : 10000;

  const rawLev = Number(firstParam(params.leverage));
  const leverage = Number.isFinite(rawLev) && rawLev >= 1 && rawLev <= 5 ? rawLev : 2;

  return { asset, sizeUsd, leverage };
}

export default async function BlotterPage({ searchParams }: BlotterPageProps) {
  const resolved = await searchParams;
  const initialPrefill = parsePrefill(resolved);
  return <PaperBlotterView initialPrefill={initialPrefill} />;
}
