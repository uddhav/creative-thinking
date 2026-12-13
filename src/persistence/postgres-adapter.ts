/**
 * PostgreSQL persistence adapter for production deployments
 *
 * Designed for:
 * - Multi-server deployments with shared state
 * - Crash recovery with persistent sessions
 * - Horizontal scaling across server instances
 *
 * Uses JSONB for flexible schema and efficient querying.
 *
 * Retention is `PERSISTENCE_TTL_DAYS`, run from `SessionManager` through
 * `cleanup`; nothing else deletes. `expires_at` (save + 24h) is still written
 * and honoured by that sweep, and only by it: the column never deleted
 * anything on its own, because `cleanup` had no caller until #357.
 *
 * Plans live in `creative_plans`, created here alongside the sessions table,
 * so a plan issued on one instance is visible to every other (#358).
 */

import pkg from 'pg';
const { Pool } = pkg;
import type { PoolClient } from 'pg';
import type { PersistenceAdapter } from './adapter.js';
import type { PlanThinkingSessionOutput } from '../types/planning.js';
import type {
  SaveOptions,
  SessionState,
  SessionMetadata,
  ListOptions,
  SearchQuery,
  ExportFormat,
  PersistenceConfig,
} from './types.js';
import {
  DELETION_MARKER_KEEP_MS,
  LEGACY_INCARNATION,
  PersistenceError,
  PersistenceErrorCode,
  nextVersion,
  versionConflict,
} from './types.js';

/** Advisory lock that serialises schema setup across instances ("CTSC"). */
const SCHEMA_LOCK_KEY = 0x43545343;

/**
 * First key of the two-key advisory lock taken per session ("CTSL"); the
 * second is hashtext(id). Two-key locks never collide with the one-key
 * schema lock. A delete and a first save of the same id take it, so a first
 * save either lands before the delete or sees its marker.
 */
const SESSION_LOCK_SPACE = 0x4354534c;

/**
 * The record version as SQL. It lives inside the JSONB state, so tables made
 * by v3 need no migration, and rows written before versioning read as 0.
 */
const STORED_VERSION = "COALESCE((creative_sessions.state->>'version')::bigint, 0)";

/** The record's incarnation as SQL; rows from before incarnations read as 0. */
const STORED_INCARNATION = `COALESCE((creative_sessions.state->>'incarnation')::bigint, ${LEGACY_INCARNATION})`;

/**
 * Database row structure for session metadata
 */
interface SessionRow {
  id: string;
  name: string | null;
  problem: string;
  technique: string;
  created_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
  status: string;
  steps_completed: number;
  total_steps: number;
  tags: unknown;
  insights_count: number;
  branches_count: number;
  metrics: unknown;
}

/**
 * PostgreSQL adapter using JSONB for session storage
 */
export class PostgresAdapter implements PersistenceAdapter {
  private pool: pkg.Pool | null = null;
  private config: PersistenceConfig['options'] | null = null;
  private initialized = false;

  async initialize(config: PersistenceConfig): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.config = config.options;
    const connectionString = config.options.connectionString || process.env.DATABASE_URL;

    if (!connectionString) {
      throw new PersistenceError(
        'PostgreSQL connection string not provided',
        PersistenceErrorCode.INVALID_FORMAT,
        { config }
      );
    }

    // Create connection pool
    this.pool = new Pool({
      connectionString,
      // Recommended pool settings for production
      max: 20, // maximum pool size
      idleTimeoutMillis: 30000,
      // Generous on purpose: a serverless database (Neon's free tier, say)
      // suspends when idle and takes a moment to wake, and the first connect
      // also pays for DNS and TLS. Two seconds turned a cold start into a
      // failed start.
      connectionTimeoutMillis: 10000,
    });

    // Test connection, and set up the schema once however many instances start.
    //
    // Two instances starting together (a deploy that overlaps revisions, the
    // CLI beside a server) both ran the DDL below, and Postgres refuses the
    // second CREATE OR REPLACE FUNCTION with "tuple concurrently updated". The
    // error skipped client.release(), and pool.end() waits for every client to
    // come back, so the start hung forever instead of failing and retrying.
    // Now the DDL runs in one transaction behind an advisory lock, and the
    // client is always returned.
    let client: PoolClient | null = null;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK_KEY]);
      await this.createTablesIfNeeded(client);
      await client.query('COMMIT');
      client.release();
      client = null;
      this.initialized = true;
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
        // Passing the error discards the connection instead of pooling it.
        client.release(error instanceof Error ? error : true);
        client = null;
      }
      // Close the pool, or every failed start leaves one behind.
      await this.pool.end().catch(() => undefined);
      this.pool = null;
      throw new PersistenceError(
        'Failed to connect to PostgreSQL',
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  /**
   * Create necessary tables if they don't exist
   */
  private async createTablesIfNeeded(client: PoolClient): Promise<void> {
    // Main sessions table using JSONB for flexible schema
    await client.query(`
      CREATE TABLE IF NOT EXISTS creative_sessions (
        id VARCHAR(255) PRIMARY KEY,
        name VARCHAR(500),
        problem TEXT NOT NULL,
        technique VARCHAR(100) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'active',

        -- Full session state as JSONB
        state JSONB NOT NULL,

        -- Denormalized metadata for efficient querying
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMP,

        steps_completed INTEGER NOT NULL DEFAULT 0,
        total_steps INTEGER NOT NULL DEFAULT 0,
        insights_count INTEGER NOT NULL DEFAULT 0,
        branches_count INTEGER NOT NULL DEFAULT 0,

        -- JSONB fields for queryable data
        tags JSONB DEFAULT '[]'::JSONB,
        metrics JSONB DEFAULT '{}'::JSONB,

        -- TTL support for automatic cleanup
        expires_at TIMESTAMP
      )
    `);

    // Indexes for efficient querying
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_status
      ON creative_sessions(status)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_technique
      ON creative_sessions(technique)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_created
      ON creative_sessions(created_at DESC)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_updated
      ON creative_sessions(updated_at DESC)
    `);

    // GIN index for JSONB full-text search
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_state_gin
      ON creative_sessions USING GIN(state)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_tags_gin
      ON creative_sessions USING GIN(tags)
    `);

    // Index for TTL cleanup
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_sessions_expires
      ON creative_sessions(expires_at)
      WHERE expires_at IS NOT NULL
    `);

    // Plans: full plan as JSONB, keyed by the id the planner issued. No TTL
    // column; the retention sweep reads updated_at.
    await client.query(`
      CREATE TABLE IF NOT EXISTS creative_plans (
        id VARCHAR(255) PRIMARY KEY,
        plan JSONB NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_plans_updated ON creative_plans(updated_at)
    `);

    // Deletion markers: one row per deleted life of a session id (see
    // SessionState.incarnation). A new table, so v3 databases gain it on the
    // next start with no change to existing rows.
    await client.query(`
      CREATE TABLE IF NOT EXISTS creative_session_deletions (
        session_id VARCHAR(255) NOT NULL,
        incarnation BIGINT NOT NULL,
        deleted_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (session_id, incarnation)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_session_deletions_at
      ON creative_session_deletions(deleted_at)
    `);

    // Auto-update updated_at trigger
    await client.query(`
      CREATE OR REPLACE FUNCTION update_updated_at()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);

    await client.query(`
      DROP TRIGGER IF EXISTS set_updated_at ON creative_sessions
    `);

    await client.query(`
      CREATE TRIGGER set_updated_at
      BEFORE UPDATE ON creative_sessions
      FOR EACH ROW
      EXECUTE FUNCTION update_updated_at()
    `);
  }

  private ensureInitialized(): pkg.Pool {
    if (!this.initialized || !this.pool) {
      throw new PersistenceError('Adapter not initialized', PersistenceErrorCode.IO_ERROR);
    }
    return this.pool;
  }

  async save(sessionId: string, state: SessionState, options?: SaveOptions): Promise<void> {
    const pool = this.ensureInitialized();

    const expected = options?.expectedVersion;
    if (expected !== undefined) {
      state = { ...state, version: options?.newVersion ?? nextVersion(expected) };
    }
    const metadata = this.extractMetadata(state);
    const expiresAt = this.calculateExpiry();

    const upsert = `
      INSERT INTO creative_sessions (
        id, name, problem, technique, status,
        state, steps_completed, total_steps,
        insights_count, branches_count, tags, metrics,
        completed_at, expires_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6::jsonb, $7, $8,
        $9, $10, $11::jsonb, $12::jsonb,
        $13, $14
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        problem = EXCLUDED.problem,
        technique = EXCLUDED.technique,
        status = EXCLUDED.status,
        state = EXCLUDED.state,
        steps_completed = EXCLUDED.steps_completed,
        total_steps = EXCLUDED.total_steps,
        insights_count = EXCLUDED.insights_count,
        branches_count = EXCLUDED.branches_count,
        tags = EXCLUDED.tags,
        metrics = EXCLUDED.metrics,
        completed_at = EXCLUDED.completed_at,
        expires_at = EXCLUDED.expires_at
    `;

    // A versioned save is one conditional statement, so the check and the
    // write cannot be split by another writer. Version 0 may create the row or
    // replace one from before versioning. A higher version may only update a
    // row still at that version: it never inserts, so a session deleted after
    // this copy was read stays deleted.
    const query =
      expected === undefined
        ? upsert
        : expected === 0
          ? `${upsert} WHERE ${STORED_VERSION} = 0`
          : `
      UPDATE creative_sessions SET
        name = $2, problem = $3, technique = $4, status = $5,
        state = $6::jsonb, steps_completed = $7, total_steps = $8,
        insights_count = $9, branches_count = $10, tags = $11::jsonb, metrics = $12::jsonb,
        completed_at = $13, expires_at = $14
      WHERE id = $1 AND ${STORED_VERSION} = $15::bigint
    `;

    const values = [
      sessionId,
      state.name || null,
      state.problem,
      state.technique,
      metadata.status,
      JSON.stringify(state),
      metadata.stepsCompleted,
      state.totalSteps,
      state.insights?.length || 0,
      Object.keys(state.branches || {}).length,
      JSON.stringify(metadata.tags),
      JSON.stringify(state.metrics || {}),
      metadata.completedAt || null,
      expiresAt,
      ...(expected ? [expected] : []),
    ];

    let rowCount: number | null | undefined;
    try {
      if (expected === 0) {
        // A first save checks the deletion markers and writes under the
        // session's lock, so it cannot slip between a delete and its marker.
        const incarnation = state.incarnation ?? LEGACY_INCARNATION;
        rowCount = await this.withSessionLock(pool, sessionId, async client => {
          const marked = await client.query(
            'SELECT 1 FROM creative_session_deletions WHERE session_id = $1 AND incarnation = $2',
            [sessionId, incarnation]
          );
          if ((marked?.rows?.length ?? 0) > 0) return 0;
          return (await client.query(query, values))?.rowCount;
        });
      } else {
        rowCount = (await pool.query(query, values))?.rowCount;
      }
    } catch (error) {
      throw new PersistenceError(
        `Failed to save session ${sessionId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
    if (expected !== undefined && (rowCount ?? 0) === 0) {
      throw versionConflict(sessionId, expected, await this.getVersion(sessionId));
    }
  }

  async getVersion(sessionId: string): Promise<number | null> {
    const pool = this.ensureInitialized();
    try {
      const result = await pool.query(
        `SELECT ${STORED_VERSION} AS version FROM creative_sessions WHERE id = $1`,
        [sessionId]
      );
      if (result.rows.length === 0) return null;
      return Number((result.rows[0] as { version: number | string }).version);
    } catch (error) {
      throw new PersistenceError(
        `Failed to read version of session ${sessionId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async load(sessionId: string): Promise<SessionState | null> {
    const pool = this.ensureInitialized();

    const query = 'SELECT state FROM creative_sessions WHERE id = $1';

    try {
      const result = await pool.query(query, [sessionId]);

      if (result.rows.length === 0) {
        return null;
      }

      const row = result.rows[0] as { state: SessionState };
      return row.state;
    } catch (error) {
      throw new PersistenceError(
        `Failed to load session ${sessionId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  /**
   * Run `fn` in a transaction holding the session's advisory lock. Rolls back
   * if `fn` throws, and always returns the client.
   */
  private async withSessionLock<T>(
    pool: pkg.Pool,
    sessionId: string,
    fn: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        SESSION_LOCK_SPACE,
        sessionId,
      ]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async delete(sessionId: string): Promise<boolean> {
    const pool = this.ensureInitialized();

    try {
      // The row goes and a marker naming its incarnation comes, in one
      // transaction under the session's lock. Old markers are pruned on the
      // way, so the table stays small without a separate job.
      return await this.withSessionLock(pool, sessionId, async client => {
        const result = await client.query(
          `DELETE FROM creative_sessions WHERE id = $1 RETURNING ${STORED_INCARNATION} AS incarnation`,
          [sessionId]
        );
        const rows = (result?.rows ?? []) as { incarnation: number | string }[];
        if (rows.length > 0) {
          await client.query(
            `INSERT INTO creative_session_deletions (session_id, incarnation)
             VALUES ($1, $2)
             ON CONFLICT (session_id, incarnation) DO UPDATE SET deleted_at = NOW()`,
            [sessionId, Number(rows[0].incarnation)]
          );
        }
        await client.query('DELETE FROM creative_session_deletions WHERE deleted_at < $1', [
          new Date(Date.now() - DELETION_MARKER_KEEP_MS),
        ]);
        return (result?.rowCount ?? rows.length) > 0;
      });
    } catch (error) {
      throw new PersistenceError(
        `Failed to delete session ${sessionId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async exists(sessionId: string): Promise<boolean> {
    const pool = this.ensureInitialized();

    const query = 'SELECT 1 FROM creative_sessions WHERE id = $1';

    try {
      const result = await pool.query(query, [sessionId]);
      return result.rows.length > 0;
    } catch (error) {
      throw new PersistenceError(
        `Failed to check session existence ${sessionId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async list(options: ListOptions = {}): Promise<SessionMetadata[]> {
    const pool = this.ensureInitialized();

    const { limit = 100, offset = 0, sortBy = 'updated', sortOrder = 'desc', filter } = options;

    let query = `
      SELECT
        id, name, problem, technique, status,
        created_at, updated_at, completed_at,
        steps_completed, total_steps,
        insights_count, branches_count,
        tags, metrics
      FROM creative_sessions
      WHERE 1=1
    `;

    const params: unknown[] = [];
    let paramIndex = 1;

    // Apply filters
    if (filter?.technique) {
      query += ` AND technique = $${paramIndex}`;
      params.push(filter.technique);
      paramIndex++;
    }

    if (filter?.status) {
      query += ` AND status = $${paramIndex}`;
      params.push(filter.status);
      paramIndex++;
    }

    if (filter?.dateRange) {
      query += ` AND created_at >= $${paramIndex} AND created_at <= $${paramIndex + 1}`;
      params.push(filter.dateRange.start, filter.dateRange.end);
      paramIndex += 2;
    }

    if (filter?.tags && filter.tags.length > 0) {
      query += ` AND tags ?| $${paramIndex}`;
      params.push(filter.tags);
      paramIndex++;
    }

    // Sorting
    const sortColumn =
      sortBy === 'created'
        ? 'created_at'
        : sortBy === 'updated'
          ? 'updated_at'
          : sortBy === 'name'
            ? 'name'
            : 'technique';
    query += ` ORDER BY ${sortColumn} ${sortOrder.toUpperCase()}`;

    // Pagination
    query += ` LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    try {
      const result = await pool.query(query, params);
      return result.rows.map((row: SessionRow) => this.rowToMetadata(row));
    } catch (error) {
      throw new PersistenceError('Failed to list sessions', PersistenceErrorCode.IO_ERROR, error);
    }
  }

  async search(query: SearchQuery): Promise<SessionMetadata[]> {
    const pool = this.ensureInitialized();

    let sql = `
      SELECT
        id, name, problem, technique, status,
        created_at, updated_at, completed_at,
        steps_completed, total_steps,
        insights_count, branches_count,
        tags, metrics
      FROM creative_sessions
      WHERE 1=1
    `;

    const params: unknown[] = [];
    let paramIndex = 1;
    const conditions: string[] = [];

    if (query.problem) {
      conditions.push(`problem ILIKE $${paramIndex}`);
      params.push(`%${query.problem}%`);
      paramIndex++;
    }

    if (query.outputs) {
      conditions.push(`state::text ILIKE $${paramIndex}`);
      params.push(`%${query.outputs}%`);
      paramIndex++;
    }

    if (query.insights) {
      conditions.push(`state->'insights' @> $${paramIndex}::jsonb`);
      params.push(JSON.stringify([query.insights]));
      paramIndex++;
    }

    if (query.text) {
      conditions.push(`(
        problem ILIKE $${paramIndex} OR
        state::text ILIKE $${paramIndex}
      )`);
      params.push(`%${query.text}%`);
      paramIndex++;
    }

    if (conditions.length > 0) {
      const operator = query.matchAll ? ' AND ' : ' OR ';
      sql += ` AND (${conditions.join(operator)})`;
    }

    sql += ' ORDER BY updated_at DESC LIMIT 100';

    try {
      const result = await pool.query(sql, params);
      return result.rows.map((row: SessionRow) => this.rowToMetadata(row));
    } catch (error) {
      throw new PersistenceError('Failed to search sessions', PersistenceErrorCode.IO_ERROR, error);
    }
  }

  async saveBatch(sessions: Map<string, SessionState>): Promise<void> {
    const pool = this.ensureInitialized();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      for (const [sessionId, state] of sessions) {
        await this.save(sessionId, state);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw new PersistenceError('Failed to save batch', PersistenceErrorCode.IO_ERROR, error);
    } finally {
      client.release();
    }
  }

  async deleteBatch(sessionIds: string[]): Promise<number> {
    const pool = this.ensureInitialized();

    const query = 'DELETE FROM creative_sessions WHERE id = ANY($1)';

    try {
      const result = await pool.query(query, [sessionIds]);
      return result.rowCount ?? 0;
    } catch (error) {
      throw new PersistenceError('Failed to delete batch', PersistenceErrorCode.IO_ERROR, error);
    }
  }

  async export(sessionId: string, format: ExportFormat): Promise<Buffer> {
    const state = await this.load(sessionId);

    if (!state) {
      throw new PersistenceError(`Session ${sessionId} not found`, PersistenceErrorCode.NOT_FOUND);
    }

    switch (format) {
      case 'json':
        return Buffer.from(JSON.stringify(state, null, 2));

      case 'markdown':
      case 'csv':
        throw new PersistenceError(
          `Export format ${format} not yet implemented`,
          PersistenceErrorCode.EXPORT_FAILED
        );

      default:
        throw new PersistenceError(
          `Unknown export format: ${format as string}`,
          PersistenceErrorCode.EXPORT_FAILED
        );
    }
  }

  async import(data: Buffer, format: ExportFormat): Promise<string> {
    if (format !== 'json') {
      throw new PersistenceError(
        `Import format ${format} not yet implemented`,
        PersistenceErrorCode.INVALID_FORMAT
      );
    }

    try {
      const state = JSON.parse(data.toString()) as SessionState;
      await this.save(state.id, state);
      return state.id;
    } catch (error) {
      throw new PersistenceError(
        'Failed to import session',
        PersistenceErrorCode.INVALID_FORMAT,
        error
      );
    }
  }

  async getStats(): Promise<{
    totalSessions: number;
    totalSize: number;
    oldestSession?: Date;
    newestSession?: Date;
  }> {
    const pool = this.ensureInitialized();

    const query = `
      SELECT
        COUNT(*) as total,
        MIN(created_at) as oldest,
        MAX(created_at) as newest,
        COALESCE(SUM(pg_column_size(state)), 0) as size
      FROM creative_sessions
    `;

    try {
      const result = await pool.query(query);
      const row = result.rows[0] as {
        total: string;
        oldest: Date | string | null;
        newest: Date | string | null;
        size: string;
      };

      return {
        totalSessions: parseInt(row.total, 10),
        totalSize: parseInt(row.size, 10),
        oldestSession: row.oldest ? new Date(row.oldest) : undefined,
        newestSession: row.newest ? new Date(row.newest) : undefined,
      };
    } catch (error) {
      throw new PersistenceError('Failed to get stats', PersistenceErrorCode.IO_ERROR, error);
    }
  }

  async cleanup(olderThan: Date): Promise<number> {
    const pool = this.ensureInitialized();

    // Sessions keep the expires_at clause; with a whole-day TTL every row the
    // cutoff selects has already expired, so it never narrows the sweep.
    const sessionsQuery = `
      DELETE FROM creative_sessions
      WHERE updated_at < $1
      AND (expires_at IS NULL OR expires_at < NOW())
    `;
    const plansQuery = `
      DELETE FROM creative_plans
      WHERE updated_at < $1
    `;

    try {
      const sessions = await pool.query(sessionsQuery, [olderThan]);
      const plans = await pool.query(plansQuery, [olderThan]);
      await pool.query('DELETE FROM creative_session_deletions WHERE deleted_at < $1', [
        new Date(Date.now() - DELETION_MARKER_KEEP_MS),
      ]);
      return (sessions.rowCount ?? 0) + (plans.rowCount ?? 0);
    } catch (error) {
      throw new PersistenceError(
        'Failed to cleanup old sessions',
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async savePlan(planId: string, plan: PlanThinkingSessionOutput): Promise<void> {
    const pool = this.ensureInitialized();
    const query = `
      INSERT INTO creative_plans (id, plan)
      VALUES ($1, $2::jsonb)
      ON CONFLICT (id) DO UPDATE SET plan = EXCLUDED.plan, updated_at = NOW()
    `;
    try {
      await pool.query(query, [planId, JSON.stringify(plan)]);
    } catch (error) {
      throw new PersistenceError(
        `Failed to save plan ${planId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async loadPlan(planId: string): Promise<PlanThinkingSessionOutput | null> {
    const pool = this.ensureInitialized();
    const query = `SELECT plan FROM creative_plans WHERE id = $1`;
    try {
      const result = await pool.query(query, [planId]);
      if (result.rows.length === 0) return null;
      // JSONB arrives parsed, as `load` relies on for sessions.
      const row = result.rows[0] as { plan: PlanThinkingSessionOutput };
      return row.plan;
    } catch (error) {
      throw new PersistenceError(
        `Failed to load plan ${planId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async deletePlan(planId: string): Promise<boolean> {
    const pool = this.ensureInitialized();
    try {
      const result = await pool.query(`DELETE FROM creative_plans WHERE id = $1`, [planId]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      throw new PersistenceError(
        `Failed to delete plan ${planId}`,
        PersistenceErrorCode.IO_ERROR,
        error
      );
    }
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.initialized = false;
    }
  }

  /**
   * Helper: Extract metadata from session state
   */
  private extractMetadata(state: SessionState): {
    status: 'active' | 'completed' | 'abandoned';
    stepsCompleted: number;
    tags: string[];
    completedAt?: Date;
  } {
    const stepsCompleted = state.currentStep;
    const isComplete = state.currentStep >= state.totalSteps;

    return {
      status: isComplete ? 'completed' : 'active',
      stepsCompleted,
      tags: state.tags || [],
      completedAt: isComplete && state.endTime ? new Date(state.endTime) : undefined,
    };
  }

  /**
   * Helper: Convert database row to SessionMetadata
   */
  private rowToMetadata(row: SessionRow): SessionMetadata {
    return {
      id: row.id,
      name: row.name || undefined,
      problem: row.problem,
      technique: row.technique as SessionMetadata['technique'],
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      completedAt: row.completed_at ? new Date(row.completed_at) : undefined,
      status: row.status as SessionMetadata['status'],
      stepsCompleted: row.steps_completed,
      totalSteps: row.total_steps,
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      insights: row.insights_count || 0,
      branches: row.branches_count || 0,
      metrics: row.metrics as SessionMetadata['metrics'],
    };
  }

  /**
   * Helper: Calculate session expiry (24 hours from now)
   */
  private calculateExpiry(): Date {
    const expiry = new Date();
    expiry.setHours(expiry.getHours() + 24);
    return expiry;
  }
}
