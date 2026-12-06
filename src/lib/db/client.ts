import { createClient, type Client, type Config } from '@libsql/client';
import { getServerEnv, requireEnvKey } from '@/lib/env';

export type DbClient = Client;

export interface DbClientOptions {
  url?: string;
  authToken?: string;
}

const globalForDb = globalThis as typeof globalThis & {
  __basisdeskDbClient?: Client;
};

function isLocalFileUrl(url: string): boolean {
  return url.startsWith('file:') || url === ':memory:';
}

/**
 * Create a new @libsql/client instance.
 * Supports remote Turso (`libsql://`, `https://`) and local SQLite (`file:`) URLs.
 * Explicit `options` override environment variables (useful for isolated tests).
 */
export function createDbClient(options?: DbClientOptions): Client {
  const url = options?.url?.trim() || requireEnvKey('TURSO_DATABASE_URL');

  const config: Config = { url };

  const explicitToken = options?.authToken?.trim();
  if (explicitToken) {
    config.authToken = explicitToken;
  } else if (options?.url === undefined && !isLocalFileUrl(url)) {
    const envToken = getServerEnv().TURSO_AUTH_TOKEN?.trim();
    if (envToken) {
      config.authToken = envToken;
    }
  }

  return createClient(config);
}

/**
 * Return the process-wide singleton @libsql/client instance.
 */
export function getDbClient(): Client {
  if (!globalForDb.__basisdeskDbClient) {
    globalForDb.__basisdeskDbClient = createDbClient();
  }
  return globalForDb.__basisdeskDbClient;
}

/**
 * Close and clear the singleton database client (primarily for graceful shutdown/tests).
 */
export function closeDbClient(): void {
  if (globalForDb.__basisdeskDbClient) {
    globalForDb.__basisdeskDbClient.close();
    globalForDb.__basisdeskDbClient = undefined;
  }
}
