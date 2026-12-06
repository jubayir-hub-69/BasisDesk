import dotenv from 'dotenv';
import { z } from 'zod';

let dotenvLoaded = false;

function assertServerRuntime(): void {
  if (typeof window !== 'undefined') {
    throw new Error(
      'src/lib/env.ts is server-only and must never be imported in client components.'
    );
  }
}

function ensureDotenvLoaded(): void {
  if (dotenvLoaded) {
    return;
  }
  dotenvLoaded = true;
  // Never override variables already injected by Next.js, the host OS, or tests.
  dotenv.config({ quiet: true, override: false });
}

function isValidUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function defaultUrlSchema(fallback: string) {
  return z.preprocess(
    (val) => {
      if (typeof val !== 'string') {
        return undefined;
      }
      const trimmed = val.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    },
    z
      .string()
      .refine(isValidUrl, { message: 'Expected a valid URL' })
      .default(fallback)
  );
}

const optionalSecretString = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim() : ''),
  z.string().default('')
);

const solanaClusterSchema = z.preprocess(
  (val) => {
    if (typeof val !== 'string') {
      return undefined;
    }
    const trimmed = val.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  },
  z.enum(['mainnet-beta', 'devnet', 'testnet']).default('mainnet-beta')
);

const serverEnvSchema = z.object({
  COINGECKO_API_KEY: optionalSecretString,
  COINGECKO_API_BASE_URL: defaultUrlSchema('https://pro-api.coingecko.com/api/v3'),
  JUPITER_API_KEY: optionalSecretString,
  JUPITER_API_BASE_URL: defaultUrlSchema('https://api.jup.ag'),
  HYPERLIQUID_API_URL: defaultUrlSchema('https://api.hyperliquid.xyz/info'),
  REDIS_URL: defaultUrlSchema('redis://127.0.0.1:6379'),
  TURSO_DATABASE_URL: optionalSecretString,
  TURSO_AUTH_TOKEN: optionalSecretString,
  SOLANA_RPC_URL: defaultUrlSchema('https://api.mainnet-beta.solana.com'),
  NEXT_PUBLIC_SOLANA_CLUSTER: solanaClusterSchema,
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type ServerEnvKey = keyof ServerEnv;

/**
 * Parses and returns validated server environment configuration.
 * Optional API keys and Turso credentials are allowed to remain empty until required.
 */
export function getServerEnv(): ServerEnv {
  assertServerRuntime();
  ensureDotenvLoaded();

  const parsed = serverEnvSchema.safeParse({
    COINGECKO_API_KEY: process.env.COINGECKO_API_KEY,
    COINGECKO_API_BASE_URL: process.env.COINGECKO_API_BASE_URL,
    JUPITER_API_KEY: process.env.JUPITER_API_KEY,
    JUPITER_API_BASE_URL: process.env.JUPITER_API_BASE_URL,
    HYPERLIQUID_API_URL: process.env.HYPERLIQUID_API_URL,
    REDIS_URL: process.env.REDIS_URL,
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN,
    SOLANA_RPC_URL: process.env.SOLANA_RPC_URL,
    NEXT_PUBLIC_SOLANA_CLUSTER: process.env.NEXT_PUBLIC_SOLANA_CLUSTER,
  });

  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server environment configuration: ${issueSummary}`);
  }

  return parsed.data;
}

/**
 * Returns a required environment variable value, throwing a clear error
 * naming the missing key without ever leaking secret values.
 */
export function requireEnvKey<K extends ServerEnvKey>(name: K): ServerEnv[K] {
  const env = getServerEnv();
  const value = env[name];

  if (typeof value === 'string' && value.trim().length === 0) {
    throw new Error(
      `Missing required environment variable "${name}". Set ${name} in .env or the server environment.`
    );
  }

  return value;
}
