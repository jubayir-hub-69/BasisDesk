import crypto from 'node:crypto';

export const BLOTTER_SESSION_COOKIE_NAME = 'basisdesk_uid';
export const BLOTTER_WALLET_HEADER_NAME = 'x-basisdesk-wallet';
/** 180 days in seconds (180 * 24 * 60 * 60). */
export const BLOTTER_SESSION_MAX_AGE_SECONDS = 15_552_000;

/** Strict base58 Solana public key format (32..44 base58 chars). */
export const SOLANA_PUBKEY_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Valid session cookie value format issued by BasisDesk (`usr_<uuid>`). */
const SESSION_UID_REGEX = /^usr_[A-Za-z0-9_-]{3,128}$/;

export interface BlotterOwnerSession {
  ownerId: string;
  isNewCookie: boolean;
  cookieHeader?: string;
}

/**
 * Parse an HTTP `Cookie` request header into a key -> value map.
 * Safely ignores malformed segments and handles `=` inside cookie values.
 */
export function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }

  for (const segment of cookieHeader.split(';')) {
    const trimmed = segment.trim();
    if (!trimmed) {
      continue;
    }

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const name = trimmed.slice(0, eqIndex).trim();
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    if (!name) {
      continue;
    }

    let decoded = rawValue;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      decoded = rawValue;
    }

    cookies.set(name, decoded);
  }

  return cookies;
}

/**
 * Determine whether the incoming request arrived over HTTPS (either directly via
 * `request.url` or behind a TLS-terminating proxy via `x-forwarded-proto`).
 */
export function isRequestHttps(request: Request): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    const primaryProto = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (primaryProto === 'https') {
      return true;
    }
    if (primaryProto === 'http') {
      return false;
    }
  }

  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Build a secure `Set-Cookie` header for `basisdesk_uid`.
 */
export function buildSessionCookieHeader(ownerId: string, isHttps: boolean): string {
  const parts = [
    `${BLOTTER_SESSION_COOKIE_NAME}=${ownerId}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${BLOTTER_SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Resolve the isolated multi-user paper blotter owner for an incoming request:
 * 1. If `x-basisdesk-wallet` contains a valid base58 Solana pubkey, use `wallet:<pubkey>`.
 *    NOTE: Wallet-scoped paper blotters are intentionally non-authenticated, paper-only
 *    simulation portfolios keyed by public Solana address (no signature challenge is required
 *    because paper positions involve zero real funds, custody, or private user data; real
 *    on-chain spot swaps always require non-custodial client wallet signing).
 * 2. Otherwise read the `basisdesk_uid` HttpOnly session cookie if valid.
 * 3. Otherwise issue a fresh random `usr_<crypto.randomUUID()>` cookie (180-day Max-Age).
 */
export function resolveBlotterOwner(request: Request): BlotterOwnerSession {
  const walletHeader = request.headers.get(BLOTTER_WALLET_HEADER_NAME)?.trim();
  if (walletHeader && SOLANA_PUBKEY_REGEX.test(walletHeader)) {
    return {
      ownerId: `wallet:${walletHeader}`,
      isNewCookie: false,
    };
  }

  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const existingUid = cookies.get(BLOTTER_SESSION_COOKIE_NAME)?.trim();
  if (existingUid && SESSION_UID_REGEX.test(existingUid)) {
    return {
      ownerId: existingUid,
      isNewCookie: false,
    };
  }

  const freshOwnerId = `usr_${crypto.randomUUID()}`;
  const cookieHeader = buildSessionCookieHeader(freshOwnerId, isRequestHttps(request));

  return {
    ownerId: freshOwnerId,
    isNewCookie: true,
    cookieHeader,
  };
}
