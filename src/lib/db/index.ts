export {
  createDbClient,
  getDbClient,
  closeDbClient,
  type DbClient,
  type DbClientOptions,
} from './client';
export { SCHEMA_STATEMENTS, TABLE_NAMES, type TableName } from './schema';
export { runMigrations, type MigrationResult } from './migrate';
export {
  upsertFundingSnapshots,
  getFundingRange,
  getLatestFunding,
  computeFundingPercentile30d,
  computeTrailingFundingAverage,
  upsertQuoteSnapshots,
  getLatestQuote,
  saveMatrixSnapshot,
  getLatestMatrixSnapshot,
  createPaperPosition,
  listPaperPositionsByOwner,
  listOpenPaperPositions,
  getPaperPosition,
  closePaperPosition,
  insertPaperFundingIdempotent,
  getPaperFundingForPosition,
  type FundingPercentileResult,
  type TrailingFundingDbAverageResult,
  type MatrixSnapshotRecord,
  type CreatePaperPositionInput,
  type ClosePaperPositionInput,
} from './repositories';
