export const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';
export const GECKOTERMINAL_URL = 'https://www.geckoterminal.com/';

export const BASISDESK_COMPUTED_DISCLAIMER =
  'Verdicts, carry yields, and liquidation stress estimates are computed by BasisDesk, not by CoinGecko, and are not financial advice.';

/**
 * Global footer: official CoinGecko / GeckoTerminal attribution + explicit
 * app-computed disclaimer. Rendered on every page by <AppShell />.
 */
export function ComplianceFooter() {
  return (
    <footer className="mt-auto border-t border-line bg-canvas/60">
      <div className="mx-auto flex max-w-[1360px] flex-col gap-3 px-4 py-8 sm:px-6">
        <p className="text-[12.5px] leading-relaxed text-ink-2">
          <a
            href={COINGECKO_ATTRIBUTION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="bd-link"
          >
            Market &amp; on-chain data provided by CoinGecko API
          </a>
          <span className="mx-2 text-ink-3" aria-hidden="true">
            ·
          </span>
          <a href={GECKOTERMINAL_URL} target="_blank" rel="noopener noreferrer" className="bd-link">
            On-chain data provided by GeckoTerminal
          </a>
        </p>
        <p className="max-w-[88ch] text-[12px] leading-relaxed text-ink-3">
          {BASISDESK_COMPUTED_DISCLAIMER}
        </p>
        <p className="text-[11.5px] leading-relaxed text-ink-3">
          Funding from Hyperliquid, Binance &amp; Bybit; spot execution from Jupiter quotes. Paper trading
          only — no orders are placed.
        </p>
      </div>
    </footer>
  );
}
