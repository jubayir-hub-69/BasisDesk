import { ALL_TRACKED_ASSET_LIST, getAssetBySolanaMint } from '@/lib/assets';
import { requireEnvKey } from '@/lib/env';
import { REDIS_KEYS, REDIS_TTLS_SEC, setJson, type RedisJsonClient } from '@/lib/redis';
import type { AssetSymbol, CoinGeckoWsTelemetry } from '@/lib/types';

const COINGECKO_WS_URL = 'wss://stream.coingecko.com/v1';
const CHANNEL_IDENTIFIER = JSON.stringify({ channel: 'OnchainSimpleTokenPrice' });
const FLUSH_INTERVAL_MS = 2_500;
const STALE_WATCHDOG_MS = 90_000;
const INITIAL_RECONNECT_MS = 2_000;
const MAX_RECONNECT_MS = 60_000;
const CREDITS_PER_TICK = 0.1;

export interface CachedWsPriceEntry {
  priceUsd: number;
  updatedAt: number;
}

export interface CachedWsPricesPayload {
  updatedAt: number;
  prices: Partial<Record<AssetSymbol, CachedWsPriceEntry>>;
}

interface RawG1TickMessage {
  c?: string;
  n?: string;
  ta?: string;
  p?: number | string;
  t?: number;
}

interface RawControlMessage {
  type?: string;
  identifier?: string;
  code?: number;
  message?: unknown;
}

export interface CoinGeckoWsStreamOptions {
  redis?: RedisJsonClient | null;
  onLog?: (message: string) => void;
  onError?: (message: string) => void;
}

/**
 * Live CoinGecko Pro WebSocket client (`OnchainSimpleTokenPrice`, channel `G1`)
 * for all 27 tracked Solana SPL token mints (`0.1 credit` per tick vs `1 credit` REST).
 *
 * Designed for the standalone collector daemon (`src/collector/index.ts`), with automatic
 * reconnect backoff, staleness watchdog, throttled Redis writes (`cg:ws:prices`, `cg:ws:telemetry`),
 * and clean REST fallback on Vercel serverless.
 */
export class CoinGeckoSpotWsClient {
  private readonly redis: RedisJsonClient | null;
  private readonly onLog: (msg: string) => void;
  private readonly onError: (msg: string) => void;

  private ws: WebSocket | null = null;
  private stopped = false;
  private connected = false;
  private subscribedTokens = 0;
  private ticksReceived = 0;
  private lastTickAt: number | null = null;
  private lastConnectedAt: number | null = null;
  private lastMessageAt = 0;
  private reconnectCount = 0;
  private reconnectDelayMs = INITIAL_RECONNECT_MS;
  private dirty = false;

  private readonly latestPrices: Partial<Record<AssetSymbol, CachedWsPriceEntry>> = {};
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: CoinGeckoWsStreamOptions = {}) {
    this.redis = options.redis ?? null;
    this.onLog = options.onLog ?? (() => undefined);
    this.onError = options.onError ?? (() => undefined);
  }

  public getTelemetry(): CoinGeckoWsTelemetry {
    return {
      connected: this.connected,
      mode: this.connected ? 'websocket' : 'rest_fallback',
      subscribedTokens: this.subscribedTokens,
      ticksReceived: this.ticksReceived,
      lastTickAt: this.lastTickAt,
      lastConnectedAt: this.lastConnectedAt,
      reconnectCount: this.reconnectCount,
      creditsEstimated: Number((this.ticksReceived * CREDITS_PER_TICK).toFixed(2)),
      updatedAt: Date.now(),
    };
  }

  public start(): void {
    if (typeof window !== 'undefined') {
      throw new Error('CoinGeckoSpotWsClient is server-only.');
    }
    if (typeof WebSocket === 'undefined') {
      this.onError('Global WebSocket unavailable in this Node runtime; staying on REST fallback.');
      return;
    }

    this.stopped = false;
    this.connect();

    this.flushTimer = setInterval(() => {
      void this.flushToRedis();
    }, FLUSH_INTERVAL_MS);

    this.watchdogTimer = setInterval(() => {
      if (this.stopped || !this.connected) return;
      if (this.lastMessageAt > 0 && Date.now() - this.lastMessageAt > STALE_WATCHDOG_MS) {
        this.onError('CoinGecko WS silence exceeded 90s watchdog; reconnecting...');
        this.forceReconnect();
      }
    }, 15_000);
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.connected = false;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'collector shutdown');
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
    await this.flushToRedis(true);
  }

  private connect(): void {
    if (this.stopped) return;

    let apiKey: string;
    try {
      apiKey = requireEnvKey('COINGECKO_API_KEY');
    } catch {
      this.onError('COINGECKO_API_KEY missing; cannot open CoinGecko WebSocket.');
      return;
    }

    const url = `${COINGECKO_WS_URL}?x_cg_pro_api_key=${encodeURIComponent(apiKey)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.stopped || this.ws !== ws) return;
      this.connected = true;
      this.lastConnectedAt = Date.now();
      this.lastMessageAt = Date.now();
      this.reconnectDelayMs = INITIAL_RECONNECT_MS;
      this.onLog('Connected to CoinGecko WS stream; subscribing to OnchainSimpleTokenPrice...');
      ws.send(
        JSON.stringify({
          command: 'subscribe',
          identifier: CHANNEL_IDENTIFIER,
        }),
      );
      void this.flushToRedis(true);
    });

    ws.addEventListener('message', (event) => {
      if (this.stopped || this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      this.handleMessage(String(event.data));
    });

    ws.addEventListener('error', () => {
      if (this.stopped || this.ws !== ws) return;
      this.onError('CoinGecko WS transport error (API key redacted).');
    });

    ws.addEventListener('close', () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      const wasConnected = this.connected;
      this.connected = false;
      if (wasConnected) {
        void this.flushToRedis(true);
      }
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    });
  }

  private handleMessage(raw: string): void {
    let parsed: RawControlMessage & RawG1TickMessage;
    try {
      parsed = JSON.parse(raw) as RawControlMessage & RawG1TickMessage;
    } catch {
      return;
    }

    if (parsed.type === 'ping') {
      return;
    }

    if (parsed.type === 'confirm_subscription') {
      const addresses = ALL_TRACKED_ASSET_LIST.map((cfg) => `solana:${cfg.solanaMint}`);
      this.subscribedTokens = addresses.length;
      this.ws?.send(
        JSON.stringify({
          command: 'message',
          identifier: CHANNEL_IDENTIFIER,
          data: JSON.stringify({
            'network_id:token_addresses': addresses,
            action: 'set_tokens',
          }),
        }),
      );
      this.onLog(`Subscribed to ${addresses.length} Solana SPL mints on CoinGecko G1 stream.`);
      void this.flushToRedis(true);
      return;
    }

    // Live G1 price tick: {"c":"G1","n":"solana","ta":"<mint>","p":0.20054,...,"t":1796755646}
    const tick: RawG1TickMessage | null =
      parsed.c === 'G1'
        ? parsed
        : parsed.message && typeof parsed.message === 'object' && (parsed.message as RawG1TickMessage).c === 'G1'
          ? (parsed.message as RawG1TickMessage)
          : null;

    if (tick && tick.n === 'solana' && typeof tick.ta === 'string') {
      const cfg = getAssetBySolanaMint(tick.ta);
      const priceUsd = typeof tick.p === 'number' ? tick.p : Number(tick.p);
      if (cfg && Number.isFinite(priceUsd) && priceUsd > 0) {
        const tsMs =
          typeof tick.t === 'number' && Number.isFinite(tick.t) && tick.t > 0
            ? tick.t < 1e12
              ? tick.t * 1000
              : tick.t
            : Date.now();
        this.latestPrices[cfg.symbol] = { priceUsd, updatedAt: tsMs };
        this.ticksReceived += 1;
        this.lastTickAt = tsMs;
        this.dirty = true;
      }
    }
  }

  private forceReconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectCount += 1;
    this.reconnectDelayMs = Math.min(MAX_RECONNECT_MS, this.reconnectDelayMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private async flushToRedis(forceTelemetry = false): Promise<void> {
    if (!this.redis) return;
    const now = Date.now();

    if (this.dirty) {
      this.dirty = false;
      const payload: CachedWsPricesPayload = {
        updatedAt: now,
        prices: { ...this.latestPrices },
      };
      await setJson(
        this.redis,
        REDIS_KEYS.CG_WS_PRICES,
        payload,
        REDIS_TTLS_SEC.CG_WS_PRICES,
      ).catch(() => undefined);
    }

    if (forceTelemetry || this.connected) {
      await setJson(
        this.redis,
        REDIS_KEYS.CG_WS_TELEMETRY,
        this.getTelemetry(),
        REDIS_TTLS_SEC.CG_WS_TELEMETRY,
      ).catch(() => undefined);
    }
  }
}
