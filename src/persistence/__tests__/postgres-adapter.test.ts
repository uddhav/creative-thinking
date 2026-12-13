/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PostgresAdapter } from '../postgres-adapter.js';
import { PersistenceError, PersistenceErrorCode } from '../types.js';
import type { Pool, PoolClient, QueryResult } from 'pg';

// Mock pg module
vi.mock('pg', () => {
  const createMockClient = () => ({
    query: vi.fn(),
    release: vi.fn(),
  });

  const createMockPool = () => ({
    connect: vi.fn().mockResolvedValue(createMockClient()),
    query: vi.fn(),
    end: vi.fn().mockResolvedValue(undefined),
  });

  return {
    default: {
      // `new Pool()` in the adapter constructs this. Vitest 4 refuses to
      // construct an arrow-function implementation, so the factory is wrapped
      // in a real `function` that returns the same object.
      Pool: vi.fn().mockImplementation(function () {
        return createMockPool();
      }),
    },
  };
});

describe('PostgresAdapter', () => {
  let adapter: PostgresAdapter;
  let mockPool: Pool;
  let mockClient: PoolClient;

  beforeEach(() => {
    adapter = new PostgresAdapter();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    try {
      await adapter.close();
    } catch {
      // Ignore cleanup errors
    }
  });

  describe('initialize', () => {
    it('should initialize successfully with connection string', async () => {
      const connectionString = 'postgres://localhost/test';

      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString },
      });

      // Verify connection was established
      expect(adapter).toBeDefined();
    });

    it('should initialize with DATABASE_URL env var', async () => {
      process.env.DATABASE_URL = 'postgres://localhost/test';

      await adapter.initialize({
        adapter: 'postgres',
        options: {},
      });

      delete process.env.DATABASE_URL;
      expect(adapter).toBeDefined();
    });

    it('should throw error without connection string', async () => {
      await expect(
        adapter.initialize({
          adapter: 'postgres',
          options: {},
        })
      ).rejects.toThrow(PersistenceError);
    });

    it('should only initialize once', async () => {
      const connectionString = 'postgres://localhost/test';

      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString },
      });

      // Second initialization should be no-op
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString },
      });

      expect(adapter).toBeDefined();
    });
  });

  describe('save and load', () => {
    beforeEach(async () => {
      // Initialize adapter
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      // Get mock pool instance
      mockPool = (adapter as any).pool;
    });

    it('should save session correctly', async () => {
      const sessionId = 'test-session-123';
      const testState = {
        id: sessionId,
        problem: 'How to improve team collaboration',
        technique: 'six_hats' as const,
        currentStep: 3,
        totalSteps: 6,
        history: [],
        branches: {},
        insights: ['Initial insight'],
        startTime: Date.now(),
        metrics: {
          outputCompleteness: 0.5,
          risksCaught: 2,
          antifragileFeatures: 1,
        },
        tags: ['teamwork', 'productivity'],
        name: 'Team Collaboration Session',
      };

      // Mock successful query
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 1,
      } as unknown as QueryResult);

      await adapter.save(sessionId, testState);

      expect(mockPool.query).toHaveBeenCalled();
    });

    it('should load session correctly', async () => {
      const sessionId = 'test-session-123';
      const testState = {
        id: sessionId,
        problem: 'How to improve team collaboration',
        technique: 'six_hats' as const,
        currentStep: 3,
        totalSteps: 6,
        history: [],
        branches: {},
        insights: ['Initial insight'],
      };

      // Mock query result
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [{ state: testState }],
        rowCount: 1,
      } as unknown as QueryResult);

      const loaded = await adapter.load(sessionId);

      expect(loaded).toBeDefined();
      expect(loaded?.id).toBe(sessionId);
      expect(loaded?.problem).toBe(testState.problem);
      expect(loaded?.technique).toBe(testState.technique);
    });

    it('should return null for non-existent session', async () => {
      // Mock empty result
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      const loaded = await adapter.load('non-existent');

      expect(loaded).toBeNull();
    });

    it('should handle save errors', async () => {
      const sessionId = 'error-session';
      const testState = {
        id: sessionId,
        problem: 'test',
        technique: 'six_hats' as const,
        currentStep: 1,
        totalSteps: 6,
        history: [],
        branches: {},
        insights: [],
      };

      // Mock query error
      vi.mocked(mockPool.query).mockRejectedValue(new Error('Database error'));

      await expect(adapter.save(sessionId, testState)).rejects.toThrow(PersistenceError);
    });
  });

  describe('delete', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;
    });

    const clientAnswering = async (deleted: Array<{ incarnation: string }>) => {
      const client = await mockPool.connect();
      vi.mocked(client.query).mockClear();
      vi.mocked(client.query as (sql: string) => Promise<unknown>).mockImplementation(
        (sql: string) =>
          Promise.resolve(
            String(sql).includes('DELETE FROM creative_sessions')
              ? { rows: deleted, rowCount: deleted.length }
              : { rows: [], rowCount: 0 }
          )
      );
      return client;
    };

    it('should delete session successfully', async () => {
      await clientAnswering([{ incarnation: '5' }]);
      const result = await adapter.delete('delete-test');
      expect(result).toBe(true);
    });

    it('should return false for non-existent session', async () => {
      const client = await clientAnswering([]);
      const result = await adapter.delete('non-existent');
      expect(result).toBe(false);
      const sql = vi.mocked(client.query).mock.calls.map(c => String(c[0]));
      expect(sql.some(q => q.includes('INSERT INTO creative_session_deletions'))).toBe(false);
    });

    it('leaves a marker naming the deleted incarnation, under the session lock', async () => {
      const client = await clientAnswering([{ incarnation: '5' }]);
      await adapter.delete('delete-test');
      const calls = vi.mocked(client.query).mock.calls as unknown as Array<[string, unknown[]]>;
      const sql = calls.map(c => String(c[0]));

      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('pg_advisory_xact_lock($1, hashtext($2))');
      expect(sql[2]).toContain('RETURNING');
      const insert = calls.find(c =>
        String(c[0]).includes('INSERT INTO creative_session_deletions')
      );
      expect(insert?.[1]).toEqual(['delete-test', 5]);
      expect(
        sql.some(q => q.includes('DELETE FROM creative_session_deletions WHERE deleted_at'))
      ).toBe(true);
      expect(sql.at(-1)).toBe('COMMIT');
      expect(client.release).toHaveBeenCalled();
    });
  });

  describe('exists', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;
    });

    it('should return true for existing session', async () => {
      // Mock session exists
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [{ exists: true }],
        rowCount: 1,
      } as unknown as QueryResult);

      const exists = await adapter.exists('existing-session');

      expect(exists).toBe(true);
    });

    it('should return false for non-existent session', async () => {
      // Mock session doesn't exist
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      const exists = await adapter.exists('non-existent');

      expect(exists).toBe(false);
    });
  });

  describe('list', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;
    });

    it('should list sessions with filtering', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Session 1',
          problem: 'Problem 1',
          technique: 'six_hats',
          status: 'completed',
          created_at: new Date(),
          updated_at: new Date(),
          completed_at: new Date(),
          steps_completed: 6,
          total_steps: 6,
          insights_count: 3,
          branches_count: 1,
          tags: ['tag1', 'tag2'],
          metrics: {},
        },
        {
          id: 'session-2',
          name: 'Session 2',
          problem: 'Problem 2',
          technique: 'scamper',
          status: 'active',
          created_at: new Date(),
          updated_at: new Date(),
          completed_at: null,
          steps_completed: 3,
          total_steps: 7,
          insights_count: 1,
          branches_count: 0,
          tags: ['tag2', 'tag3'],
          metrics: {},
        },
      ];

      // Mock query result
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: mockSessions,
        rowCount: mockSessions.length,
      } as unknown as QueryResult);

      const sessions = await adapter.list({ limit: 10 });

      expect(sessions).toHaveLength(2);
      expect(sessions[0].id).toBe('session-1');
    });

    it('should apply filters correctly', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      await adapter.list({
        filter: {
          technique: 'six_hats',
          status: 'completed',
          tags: ['tag1'],
        },
      });

      expect(mockPool.query).toHaveBeenCalled();
    });
  });

  describe('search', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;
    });

    it('should search by problem text', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      await adapter.search({
        problem: 'collaboration',
      });

      expect(mockPool.query).toHaveBeenCalled();
    });

    it('should search by outputs', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      await adapter.search({
        outputs: 'innovation',
      });

      expect(mockPool.query).toHaveBeenCalled();
    });

    it('should support matchAll option', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      await adapter.search({
        problem: 'team',
        outputs: 'collaboration',
        matchAll: true,
      });

      expect(mockPool.query).toHaveBeenCalled();
    });
  });

  describe('batch operations', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;

      // Mock client for transactions
      mockClient = {
        query: vi.fn().mockResolvedValue({ rows: [], rowCount: 1 }),
        release: vi.fn(),
      } as unknown as PoolClient;

      vi.mocked(mockPool.connect).mockResolvedValue(mockClient);
    });

    it('should save multiple sessions in batch', async () => {
      const sessions = new Map([
        [
          'session-1',
          {
            id: 'session-1',
            problem: 'Problem 1',
            technique: 'six_hats' as const,
            currentStep: 1,
            totalSteps: 6,
            history: [],
            branches: {},
            insights: [],
          },
        ],
        [
          'session-2',
          {
            id: 'session-2',
            problem: 'Problem 2',
            technique: 'scamper' as const,
            currentStep: 1,
            totalSteps: 7,
            history: [],
            branches: {},
            insights: [],
          },
        ],
      ]);

      // Mock save to use mockPool.query directly
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 1,
      } as unknown as QueryResult);

      await adapter.saveBatch(sessions);

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should rollback on batch save error', async () => {
      const sessions = new Map([
        [
          'session-1',
          {
            id: 'session-1',
            problem: 'Problem 1',
            technique: 'six_hats' as const,
            currentStep: 1,
            totalSteps: 6,
            history: [],
            branches: {},
            insights: [],
          },
        ],
      ]);

      // Mock error after BEGIN
      vi.mocked(mockClient.query)
        .mockResolvedValueOnce({ rows: [], rowCount: 0 } as unknown as QueryResult) // BEGIN
        .mockRejectedValueOnce(new Error('Save failed'));

      await expect(adapter.saveBatch(sessions)).rejects.toThrow(PersistenceError);

      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should delete multiple sessions in batch', async () => {
      const sessionIds = ['session-1', 'session-2', 'session-3'];

      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 3,
      } as unknown as QueryResult);

      const deletedCount = await adapter.deleteBatch(sessionIds);

      expect(deletedCount).toBe(3);
      expect(mockPool.query).toHaveBeenCalled();
    });
  });

  describe('export and import', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;
    });

    it('should export session as JSON', async () => {
      const sessionId = 'export-test';
      const testState = {
        id: sessionId,
        problem: 'test',
        technique: 'six_hats' as const,
        currentStep: 1,
        totalSteps: 6,
        history: [],
        branches: {},
        insights: [],
      };

      // Mock load
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [{ state: testState }],
        rowCount: 1,
      } as unknown as QueryResult);

      const exported = await adapter.export(sessionId, 'json');

      expect(exported).toBeInstanceOf(Buffer);
      const parsed = JSON.parse(exported.toString());
      expect(parsed.id).toBe(sessionId);
    });

    it('should throw error for non-existent session export', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);

      await expect(adapter.export('non-existent', 'json')).rejects.toThrow(PersistenceError);
    });

    it('should import session from JSON', async () => {
      const testState = {
        id: 'import-test',
        problem: 'test',
        technique: 'six_hats' as const,
        currentStep: 1,
        totalSteps: 6,
        history: [],
        branches: {},
        insights: [],
      };

      const data = Buffer.from(JSON.stringify(testState));

      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 1,
      } as unknown as QueryResult);

      const importedId = await adapter.import(data, 'json');

      expect(importedId).toBe('import-test');
    });
  });

  describe('stats and cleanup', () => {
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;
    });

    it('should get storage stats', async () => {
      const now = new Date();
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [
          {
            total: '10',
            oldest: now,
            newest: now,
            size: '1024000',
          },
        ],
        rowCount: 1,
      } as unknown as QueryResult);

      const stats = await adapter.getStats();

      expect(stats.totalSessions).toBe(10);
      expect(stats.totalSize).toBe(1024000);
      expect(stats.oldestSession).toBeDefined();
      expect(stats.newestSession).toBeDefined();
    });

    it('should cleanup old sessions', async () => {
      const olderThan = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // 30 days ago

      // cleanup issues two counted DELETEs, sessions then plans (#357), and
      // prunes old deletion markers; the count is the first two summed.
      vi.mocked(mockPool.query)
        .mockResolvedValueOnce({ rows: [], rowCount: 5 } as unknown as QueryResult)
        .mockResolvedValueOnce({ rows: [], rowCount: 0 } as unknown as QueryResult)
        .mockResolvedValueOnce({ rows: [], rowCount: 9 } as unknown as QueryResult);

      const deletedCount = await adapter.cleanup(olderThan);

      expect(deletedCount).toBe(5);
      expect(mockPool.query).toHaveBeenCalledTimes(3);
      expect(String(vi.mocked(mockPool.query).mock.calls[2][0])).toContain(
        'DELETE FROM creative_session_deletions'
      );
    });
  });

  describe('plans and retention (#357, #358)', () => {
    // The pg module is mocked, so these pin the SQL the adapter issues: the
    // only coverage a CI without postgres can have. Copy assertions from the
    // code, never from prose; the sessions predicate keeps its
    // `expires_at IS NULL OR` branch for rows not written by this adapter.
    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });
      mockPool = (adapter as any).pool;
      mockClient = await mockPool.connect();
    });

    it('creates the creative_plans table on initialize', () => {
      const ddl = vi
        .mocked(mockClient.query)
        .mock.calls.map(call => String(call[0]))
        .join('\n');
      expect(ddl).toContain('CREATE TABLE IF NOT EXISTS creative_plans');
      expect(ddl).toContain('idx_plans_updated');
    });

    it('upserts a plan into creative_plans by id', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 1,
      } as unknown as QueryResult);
      const plan = {
        planId: 'plan_pg_1',
        problem: 'p',
        techniques: ['six_hats' as const],
        workflow: [],
        totalSteps: 7,
        executionMode: 'sequential' as const,
        createdAt: Date.now(),
      };
      await adapter.savePlan('plan_pg_1', plan);
      const [sql, params] = vi.mocked(mockPool.query).mock.calls.at(-1) as [string, unknown[]];
      expect(sql).toContain('INSERT INTO creative_plans');
      expect(sql).toContain('ON CONFLICT (id) DO UPDATE');
      expect(params[0]).toBe('plan_pg_1');
      expect(JSON.parse(params[1] as string)).toMatchObject({ planId: 'plan_pg_1' });
    });

    it('reads a plan back from creative_plans, null when absent', async () => {
      vi.mocked(mockPool.query).mockResolvedValueOnce({
        rows: [{ plan: { planId: 'plan_pg_2', techniques: [], workflow: [] } }],
        rowCount: 1,
      } as unknown as QueryResult);
      const found = await adapter.loadPlan('plan_pg_2');
      expect(found?.planId).toBe('plan_pg_2');
      const [sql, params] = vi.mocked(mockPool.query).mock.calls.at(-1) as [string, unknown[]];
      expect(sql).toContain('FROM creative_plans');
      expect(params).toEqual(['plan_pg_2']);

      vi.mocked(mockPool.query).mockResolvedValueOnce({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);
      expect(await adapter.loadPlan('plan_missing')).toBeNull();
    });

    it('deletes a plan and reports whether a row went', async () => {
      vi.mocked(mockPool.query).mockResolvedValueOnce({
        rows: [],
        rowCount: 1,
      } as unknown as QueryResult);
      expect(await adapter.deletePlan('plan_pg_3')).toBe(true);
      vi.mocked(mockPool.query).mockResolvedValueOnce({
        rows: [],
        rowCount: 0,
      } as unknown as QueryResult);
      expect(await adapter.deletePlan('plan_pg_3')).toBe(false);
    });

    it('cleanup sweeps sessions with the expires_at clause and plans by updated_at', async () => {
      vi.mocked(mockPool.query)
        .mockResolvedValueOnce({ rows: [], rowCount: 3 } as unknown as QueryResult)
        .mockResolvedValueOnce({ rows: [], rowCount: 2 } as unknown as QueryResult)
        .mockResolvedValueOnce({ rows: [], rowCount: 0 } as unknown as QueryResult);
      const olderThan = new Date(Date.now() - 7 * 86_400_000);
      expect(await adapter.cleanup(olderThan)).toBe(5);
      const calls = vi.mocked(mockPool.query).mock.calls.slice(-3, -1) as Array<
        [string, unknown[]]
      >;
      expect(calls[0][0]).toContain('DELETE FROM creative_sessions');
      expect(calls[0][0]).toContain('(expires_at IS NULL OR expires_at < NOW())');
      expect(calls[1][0]).toContain('DELETE FROM creative_plans');
      expect(calls[1][0]).toContain('updated_at < $1');
      expect(calls[0][1]).toEqual([olderThan]);
      expect(calls[1][1]).toEqual([olderThan]);
    });

    it('save still binds a Date for expires_at, which only the sweep honours', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({
        rows: [],
        rowCount: 1,
      } as unknown as QueryResult);
      await adapter.save('s_expiry', {
        id: 's_expiry',
        problem: 'p',
        technique: 'six_hats',
        currentStep: 1,
        totalSteps: 7,
        startTime: Date.now(),
        insights: [],
        branches: {},
        history: [],
      } as unknown as Parameters<typeof adapter.save>[1]);
      const [, params] = vi.mocked(mockPool.query).mock.calls.at(-1) as [string, unknown[]];
      expect(params[13]).toBeInstanceOf(Date);
    });
  });

  describe('close', () => {
    it('should close pool connection', async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      mockPool = (adapter as any).pool;

      await adapter.close();

      expect(mockPool.end).toHaveBeenCalled();
    });

    it('should handle double close gracefully', async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });

      await adapter.close();
      await adapter.close(); // Should not throw

      expect(adapter).toBeDefined();
    });
  });
  describe('versioned saves', () => {
    const state = {
      id: 'v-session',
      problem: 'Keep two writers from losing each other',
      technique: 'six_hats' as const,
      currentStep: 1,
      totalSteps: 6,
      history: [],
      branches: {},
      insights: [],
    };

    beforeEach(async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });
      mockPool = (adapter as any).pool;
    });

    const lastSave = () => {
      const call = vi.mocked(mockPool.query).mock.calls[0] as unknown as [string, unknown[]];
      return { sql: call[0], values: call[1] };
    };

    const firstSaveClient = async (marked: boolean) => {
      const client = await mockPool.connect();
      vi.mocked(client.query).mockClear();
      vi.mocked(client.query as (sql: string) => Promise<unknown>).mockImplementation(
        (sql: string) =>
          Promise.resolve(
            String(sql).includes('FROM creative_session_deletions')
              ? { rows: marked ? [{ '?column?': 1 }] : [], rowCount: marked ? 1 : 0 }
              : { rows: [], rowCount: 1 }
          )
      );
      return client;
    };

    it('creates or replaces a pre-versioning row only at expected version 0', async () => {
      const client = await firstSaveClient(false);

      await adapter.save(
        state.id,
        { ...state, incarnation: 31 },
        { expectedVersion: 0, newVersion: 77 }
      );

      const calls = vi.mocked(client.query).mock.calls as unknown as Array<[string, unknown[]]>;
      expect(String(calls[0][0])).toBe('BEGIN');
      expect(String(calls[1][0])).toContain('pg_advisory_xact_lock($1, hashtext($2))');
      expect(calls[2][1]).toEqual([state.id, 31]);
      const [sql, values] = calls[3];
      expect(String(calls.at(-1)?.[0])).toBe('COMMIT');
      expect(sql).toContain('ON CONFLICT (id) DO UPDATE');
      expect(sql).toMatch(
        /WHERE COALESCE\(\(creative_sessions\.state->>'version'\)::bigint, 0\) = 0/
      );
      expect(JSON.parse(values[5] as string).version).toBe(77);
    });

    it('refuses a first save from a deleted incarnation, and writes nothing', async () => {
      const client = await firstSaveClient(true);
      vi.mocked(mockPool.query).mockResolvedValue({ rows: [], rowCount: 0 } as any); // getVersion

      const error = await adapter
        .save(state.id, { ...state, incarnation: 31 }, { expectedVersion: 0 })
        .catch((e: unknown) => e);

      expect((error as PersistenceError).code).toBe(PersistenceErrorCode.CONFLICT);
      expect((error as PersistenceError).details).toMatchObject({ storedVersion: null });
      const sql = vi.mocked(client.query).mock.calls.map(c => String(c[0]));
      expect(sql.some(q => q.includes('INSERT INTO creative_sessions'))).toBe(false);
    });

    it('checks a record from before incarnations as the legacy life', async () => {
      const client = await firstSaveClient(false);
      await adapter.save(state.id, state, { expectedVersion: 0 });
      const calls = vi.mocked(client.query).mock.calls as unknown as Array<[string, unknown[]]>;
      expect(calls[2][1]).toEqual([state.id, 0]);
    });

    it('only updates, never inserts, past version 0', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({ rows: [], rowCount: 1 } as any);

      await adapter.save(state.id, state, { expectedVersion: 5 });

      const { sql, values } = lastSave();
      expect(sql).not.toContain('INSERT');
      expect(sql).toMatch(/UPDATE creative_sessions SET/);
      expect(sql).toMatch(/= \$15::bigint/);
      expect(values[14]).toBe(5);
      expect(JSON.parse(values[5] as string).version).toBe(6);
    });

    it('reports a refused write as a CONFLICT naming the stored version', async () => {
      vi.mocked(mockPool.query)
        .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any) // the conditional write
        .mockResolvedValueOnce({ rows: [{ version: '9' }], rowCount: 1 } as any); // getVersion

      const error = await adapter
        .save(state.id, state, { expectedVersion: 5 })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(PersistenceError);
      expect((error as PersistenceError).code).toBe(PersistenceErrorCode.CONFLICT);
      expect((error as PersistenceError).details).toMatchObject({
        expectedVersion: 5,
        storedVersion: 9,
      });
    });

    it('reads a row without a version as version 0, and no row as null', async () => {
      vi.mocked(mockPool.query)
        .mockResolvedValueOnce({ rows: [{ version: '0' }], rowCount: 1 } as any)
        .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any);

      expect(await adapter.getVersion(state.id)).toBe(0);
      expect(await adapter.getVersion(state.id)).toBeNull();
    });

    it('keeps the old overwrite for saves that name no version', async () => {
      vi.mocked(mockPool.query).mockResolvedValue({ rows: [], rowCount: 1 } as any);

      await adapter.save(state.id, state);

      const { sql, values } = lastSave();
      expect(sql).toContain('ON CONFLICT (id) DO UPDATE');
      expect(sql).not.toContain('WHERE');
      expect(values).toHaveLength(14);
    });
  });

  describe('schema setup', () => {
    it('runs behind an advisory lock in one transaction', async () => {
      await adapter.initialize({
        adapter: 'postgres',
        options: { connectionString: 'postgres://localhost/test' },
      });
      const client = await ((adapter as any).pool as Pool).connect();
      const sql = vi.mocked(client.query).mock.calls.map(c => String(c[0]));

      expect(sql[0]).toBe('BEGIN');
      expect(sql[1]).toContain('pg_advisory_xact_lock');
      expect(sql.at(-1)).toBe('COMMIT');
      expect(client.release).toHaveBeenCalled();
    });

    it('returns the client and fails, rather than hanging, when setup errors', async () => {
      // pool.end() waits for every client to come back. The old code skipped
      // release on a DDL error, so a start that raced another instance's
      // schema setup ("tuple concurrently updated") never finished.
      const pg = await import('pg');
      const failing = {
        query: vi.fn((sql: string) =>
          String(sql).includes('CREATE TABLE')
            ? Promise.reject(new Error('tuple concurrently updated'))
            : Promise.resolve({ rows: [], rowCount: 0 })
        ),
        release: vi.fn(),
      };
      const end = vi.fn().mockResolvedValue(undefined);
      vi.mocked(pg.default.Pool).mockImplementationOnce(function () {
        return { connect: vi.fn().mockResolvedValue(failing), query: vi.fn(), end };
      });

      await expect(
        adapter.initialize({
          adapter: 'postgres',
          options: { connectionString: 'postgres://localhost/test' },
        })
      ).rejects.toThrow(PersistenceError);

      expect(failing.query).toHaveBeenCalledWith('ROLLBACK');
      expect(failing.release).toHaveBeenCalledTimes(1);
      expect(end).toHaveBeenCalled();
    });
  });
});
