import { describe, expect, it } from 'vitest';
import {
  ASSET_LIST,
  ASSET_REGISTRY,
  USDC_DECIMALS,
  USDC_MINT,
  getAssetByCoinGeckoBinanceSymbol,
  getAssetByCoinGeckoHyperliquidSymbol,
  getAssetByCoinGeckoUnderlyingId,
  getAssetByHyperliquidCoin,
  getAssetBySolanaMint,
  getAssetConfig,
  isAssetSymbol,
  normalizeAssetSymbol,
} from '@/lib/assets';
import { ALL_TRACKED_ASSETS, ASSETS, type AssetSymbol } from '@/lib/types';

describe('ASSET_REGISTRY and helpers', () => {
  it('defines canonical live-verified Solana, Hyperliquid, and CoinGecko constants', () => {
    expect(USDC_MINT).toBe('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    expect(USDC_DECIMALS).toBe(6);
    expect(ASSET_LIST.map((a) => a.symbol)).toEqual(ASSETS);
    expect(ASSETS).toHaveLength(10);
    expect(ALL_TRACKED_ASSETS).toHaveLength(27);

    expect(ASSET_REGISTRY.SOL).toEqual({
      symbol: 'SOL',
      name: 'Solana',
      tier: 'core',
      solanaMint: 'So11111111111111111111111111111111111111112',
      decimals: 9,
      hyperliquidCoin: 'SOL',
      hyperliquidPriceScale: 1,
      coingeckoId: 'solana',
      coingeckoUnderlyingId: 'solana',
      coingeckoHyperliquidSymbol: 'SOL-USD',
      coingeckoBinanceSymbol: 'SOLUSDT',
      coingeckoPacificaSymbol: 'SOL-PERP_USDC',
    });

    expect(ASSET_REGISTRY.JUP).toEqual({
      symbol: 'JUP',
      name: 'Jupiter',
      tier: 'core',
      solanaMint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      decimals: 6,
      hyperliquidCoin: 'JUP',
      hyperliquidPriceScale: 1,
      coingeckoId: 'jupiter-exchange-solana',
      coingeckoUnderlyingId: 'jupiter-exchange-solana',
      coingeckoHyperliquidSymbol: 'JUP-USD',
      coingeckoBinanceSymbol: 'JUPUSDT',
      coingeckoPacificaSymbol: 'JUP-PERP_USDC',
    });

    expect(ASSET_REGISTRY.BONK).toEqual({
      symbol: 'BONK',
      name: 'Bonk',
      tier: 'core',
      solanaMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      decimals: 5,
      hyperliquidCoin: 'kBONK',
      hyperliquidPriceScale: 1000,
      coingeckoId: 'bonk',
      coingeckoUnderlyingId: '1000bonk',
      coingeckoHyperliquidSymbol: 'KBONK-USD',
      coingeckoBinanceSymbol: '1000BONKUSDT',
      coingeckoPacificaSymbol: 'KBONK-PERP_USDC',
    });

    expect(ASSET_REGISTRY.WIF).toEqual({
      symbol: 'WIF',
      name: 'dogwifhat',
      tier: 'core',
      solanaMint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
      decimals: 6,
      hyperliquidCoin: 'WIF',
      hyperliquidPriceScale: 1,
      coingeckoId: 'dogwifcoin',
      coingeckoUnderlyingId: 'dogwifcoin',
      coingeckoHyperliquidSymbol: 'WIF-USD',
      coingeckoBinanceSymbol: 'WIFUSDT',
      coingeckoPacificaSymbol: 'WIF-PERP_USDC',
    });

    expect(ASSET_REGISTRY.PUMP.tier).toBe('deep_long_tail');
    expect(ASSET_REGISTRY.PUMP.solanaMint).toBe('pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn');
    expect(ASSET_REGISTRY.TRUMP.tier).toBe('scanner_long_tail');
  });

  it('validates symbols strictly with isAssetSymbol and normalizes case-insensitively', () => {
    expect(isAssetSymbol('SOL')).toBe(true);
    expect(isAssetSymbol('BONK')).toBe(true);
    expect(isAssetSymbol('sol')).toBe(false);
    expect(isAssetSymbol('DOGE')).toBe(false);
    expect(isAssetSymbol('toString')).toBe(false);

    expect(normalizeAssetSymbol(' sol ')).toBe('SOL');
    expect(normalizeAssetSymbol('wif')).toBe('WIF');
    expect(normalizeAssetSymbol('BTC')).toBeNull();

    expect(getAssetConfig('BONK').hyperliquidCoin).toBe('kBONK');
    expect(() => getAssetConfig('DOGE' as AssetSymbol)).toThrow(RangeError);
  });

  it('supports exact reverse lookups across venues and mints', () => {
    expect(getAssetByHyperliquidCoin('kBONK')?.symbol).toBe('BONK');
    expect(getAssetByHyperliquidCoin('BONK')).toBeNull();

    expect(getAssetBySolanaMint('EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm')?.symbol).toBe('WIF');
    expect(getAssetBySolanaMint('ekpqgsjtjmfqkz9kqansqyxrcf8fbopzlhyxdm65zcjm')).toBeNull();

    expect(getAssetByCoinGeckoUnderlyingId('1000bonk')?.symbol).toBe('BONK');
    expect(getAssetByCoinGeckoUnderlyingId('bonk')).toBeNull();

    expect(getAssetByCoinGeckoHyperliquidSymbol('KBONK-USD')?.symbol).toBe('BONK');
    expect(getAssetByCoinGeckoBinanceSymbol('1000BONKUSDT')?.symbol).toBe('BONK');
  });
});
