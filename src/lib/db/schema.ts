export const TABLE_NAMES = [
  'funding_snapshot',
  'quote_snapshot',
  'paper_position',
  'paper_funding',
  'matrix_snapshot',
  'decision_log',
] as const;

export type TableName = (typeof TABLE_NAMES)[number];

/**
 * Idempotent DDL statements defining the BasisDesk Turso (libSQL) schema.
 * Primary keys and indexes are designed so all read/write paths perform indexed lookups
 * without full table scans.
 */
export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS funding_snapshot (
    asset TEXT NOT NULL,
    venue TEXT NOT NULL,
    ts INTEGER NOT NULL,
    rate_per_period REAL NOT NULL,
    interval_hours REAL NOT NULL,
    hourly_rate REAL NOT NULL,
    open_interest_usd REAL,
    PRIMARY KEY (asset, venue, ts)
  ) WITHOUT ROWID;`,

  `CREATE TABLE IF NOT EXISTS quote_snapshot (
    asset TEXT NOT NULL,
    size_usd INTEGER NOT NULL,
    side TEXT NOT NULL,
    ts INTEGER NOT NULL,
    in_amount TEXT NOT NULL,
    out_amount TEXT NOT NULL,
    fee_bps INTEGER,
    router TEXT,
    mid_price REAL NOT NULL,
    cost_bps REAL NOT NULL,
    PRIMARY KEY (asset, size_usd, side, ts)
  ) WITHOUT ROWID;`,

  `CREATE TABLE IF NOT EXISTS paper_position (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'anonymous',
    asset TEXT NOT NULL,
    size_usd REAL NOT NULL,
    leverage REAL NOT NULL,
    opened_at INTEGER NOT NULL,
    entry_spot REAL NOT NULL,
    entry_perp REAL NOT NULL,
    entry_cost_usd REAL NOT NULL,
    closed_at INTEGER,
    exit_spot REAL,
    exit_perp REAL,
    exit_cost_usd REAL
  );`,

  `CREATE INDEX IF NOT EXISTS idx_paper_position_owner_opened ON paper_position(owner_id, opened_at DESC);`,

  `CREATE INDEX IF NOT EXISTS idx_paper_position_open ON paper_position(closed_at);`,

  `CREATE TABLE IF NOT EXISTS paper_funding (
    position_id TEXT NOT NULL REFERENCES paper_position(id),
    ts INTEGER NOT NULL,
    hourly_rate REAL NOT NULL,
    amount_usd REAL NOT NULL,
    PRIMARY KEY (position_id, ts)
  ) WITHOUT ROWID;`,

  `CREATE TABLE IF NOT EXISTS matrix_snapshot (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    updated_at INTEGER NOT NULL,
    payload_json TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS decision_log (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'anonymous',
    ts INTEGER NOT NULL,
    action TEXT NOT NULL,
    asset TEXT NOT NULL,
    size_usd REAL NOT NULL,
    leverage REAL NOT NULL,
    horizon_days INTEGER NOT NULL,
    verdict TEXT NOT NULL,
    rule_fired TEXT NOT NULL,
    apr_7d REAL,
    apr_live REAL,
    friction_bps REAL,
    gt_score REAL,
    top10_ex_lp_pct REAL,
    liquidation_rise_pct REAL,
    position_id TEXT
  );`,

  `CREATE INDEX IF NOT EXISTS idx_decision_log_owner_ts ON decision_log(owner_id, ts DESC);`,
];
