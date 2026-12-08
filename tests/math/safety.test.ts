import { describe, expect, it } from 'vitest';
import {
  BASISDESK_SAFETY_DISCLAIMER,
  classifySmartMoneyFlow,
  evaluateSpotSafetyGate,
} from '@/lib/math';

describe('Sprint 2 — CoinGecko On-Chain Spot Safety Gate & Smart Money (src/lib/math/safety.ts)', () => {
  it('passes clean long-tail Solana SPL token with revoked authorities, GT >= 60, and ex-LP top-10 <= 60%', () => {
    const res = evaluateSpotSafetyGate({
      asset: 'PUMP',
      gtScore: 77.5,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isHoneypot: false,
      top10ExLpHolderPct: 38.2,
    });

    expect(res.passed).toBe(true);
    expect(res.riskReasons).toEqual([]);
    expect(res.computedBy).toBe('BasisDesk');
    expect(res.disclaimer).toBe(BASISDESK_SAFETY_DISCLAIMER);
  });

  it('flags active mint/freeze authority, honeypot, low GT Score (< 60), and concentrated top-10 ex-LP (> 60%)', () => {
    const res = evaluateSpotSafetyGate({
      asset: 'FARTCOIN',
      gtScore: 48.5,
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
      isHoneypot: true,
      top10ExLpHolderPct: 68.4,
    });

    expect(res.passed).toBe(false);
    expect(res.riskReasons).toHaveLength(5);
    expect(res.riskReasons.join(' | ')).toContain('Honeypot');
    expect(res.riskReasons.join(' | ')).toContain('Active SPL mint authority');
    expect(res.riskReasons.join(' | ')).toContain('Active SPL freeze authority');
    expect(res.riskReasons.join(' | ')).toContain('GT Score 48.5 < 60');
    expect(res.riskReasons.join(' | ')).toContain('68.4%');
  });

  it('exempts canonical native wSOL from mint/freeze authority flags while still checking GT score', () => {
    const res = evaluateSpotSafetyGate({
      asset: 'SOL',
      gtScore: 88.0,
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
      isHoneypot: false,
      top10ExLpHolderPct: 22.0,
    });

    expect(res.passed).toBe(true);
    expect(res.riskReasons).toEqual([]);
  });

  it('classifies top-20 profitable Solana wallets into accumulating, holding, exiting, or insufficient_data', () => {
    expect(classifySmartMoneyFlow([]).signal).toBe('insufficient_data');

    const accumulating = classifySmartMoneyFlow(
      Array.from({ length: 10 }, (_, i) => ({
        address: `wallet-${i}`,
        realizedPnlUsd: 50_000 + i * 1000,
        unrealizedPnlUsd: 12_000,
        tokenBalance: 10_000,
        totalBuyCount: 8,
        totalSellCount: 2,
        totalBuyUsd: 120_000,
        totalSellUsd: 60_000,
      })),
    );
    expect(accumulating.signal).toBe('accumulating');
    expect(accumulating.netHoldingCount).toBe(10);
    expect(accumulating.topWalletAddress).toBe('wallet-9');

    const exiting = classifySmartMoneyFlow(
      Array.from({ length: 10 }, (_, i) => ({
        address: `exit-${i}`,
        realizedPnlUsd: 25_000,
        unrealizedPnlUsd: 0,
        tokenBalance: i < 2 ? 100 : 0,
        totalBuyCount: 2,
        totalSellCount: 5,
        totalBuyUsd: 20_000,
        totalSellUsd: 45_000,
      })),
    );
    expect(exiting.signal).toBe('exiting');
    expect(exiting.exitingCount).toBe(8);
  });
});
