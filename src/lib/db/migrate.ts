import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Client } from '@libsql/client';
import { createDbClient, getDbClient } from './client';
import { SCHEMA_STATEMENTS } from './schema';

export interface MigrationResult {
  statementsExecuted: number;
}

/**
 * Apply all BasisDesk schema DDL statements idempotently.
 */
export async function runMigrations(db?: Client): Promise<MigrationResult> {
  const client = db ?? getDbClient();
  const batch = SCHEMA_STATEMENTS.map((sql) => ({ sql, args: [] }));
  await client.batch(batch, 'write');
  return { statementsExecuted: SCHEMA_STATEMENTS.length };
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const currentFile = path.resolve(fileURLToPath(import.meta.url));
    const entryFile = path.resolve(entry);
    if (process.platform === 'win32') {
      return currentFile.toLowerCase() === entryFile.toLowerCase();
    }
    return currentFile === entryFile;
  } catch {
    return false;
  }
}

async function runCli(): Promise<void> {
  const client = createDbClient();
  try {
    const result = await runMigrations(client);
    console.log(
      `[db:migrate] BasisDesk schema ready (${result.statementsExecuted} statements applied).`,
    );
  } finally {
    client.close();
  }
}

if (isDirectExecution()) {
  runCli().catch((err: unknown) => {
    console.error('[db:migrate] Migration failed:', err);
    process.exitCode = 1;
  });
}
