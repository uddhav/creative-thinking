/**
 * SessionPersistence - Handles session persistence operations
 * Extracted from SessionManager to improve maintainability
 */

import type { SessionData, ThinkingOperationData } from '../../types/index.js';
import type { PersistenceAdapter } from '../../persistence/adapter.js';
import type { SessionState, PersistenceConfig } from '../../persistence/types.js';
import {
  historyInput,
  isVersionConflict,
  nextVersion,
  newIncarnation,
  LEGACY_INCARNATION,
  STALE_COPY,
  PersistenceError as StorePersistenceError,
  PersistenceErrorCode,
  type LateralThinkingInput,
} from '../../persistence/types.js';
import type { PersistedReflexivity } from '../ReflexivityTracker.js';
import type { PlanThinkingSessionOutput } from '../../types/planning.js';
import { createAdapter, getDefaultConfig } from '../../persistence/factory.js';
import { PersistenceError, ErrorCode } from '../../errors/types.js';

export class SessionPersistence {
  private persistenceAdapter: PersistenceAdapter | null = null;
  private initializationPromise: Promise<void> | null = null;
  private isInitialized = false;
  /** When a configured backend last failed to start, or null. */
  private initFailedAt: number | null = null;

  /** Wait this long after a failed start before trying the backend again. */
  static readonly RETRY_AFTER_MS = 5000;

  /**
   * Initialize persistence adapter
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      if (
        this.initFailedAt === null ||
        Date.now() - this.initFailedAt < SessionPersistence.RETRY_AFTER_MS
      ) {
        return;
      }
      // A configured backend failed to start: a database still waking up, a
      // network blip at boot. Settling for memory for the life of the process
      // turned one slow start into silent data loss, so try again.
      this.isInitialized = false;
      this.initializationPromise = null;
      this.initFailedAt = null;
    }
    if (this.initializationPromise) return this.initializationPromise;

    this.initializationPromise = this.initializePersistence();
    await this.initializationPromise;
    this.isInitialized = true;
  }

  /**
   * Initialize the persistence adapter
   */
  private async initializePersistence(): Promise<void> {
    // Check if persistence is explicitly configured
    const persistenceType = process.env.PERSISTENCE_TYPE as
      PersistenceConfig['adapter'] | undefined;

    if (!persistenceType) {
      // No persistence configured - use memory-only
      console.error('[SessionManager] No persistence configured. Using in-memory storage only.');
      return;
    }

    const persistenceConfig = getDefaultConfig(persistenceType);
    if (!persistenceConfig || persistenceConfig.adapter === 'memory') {
      console.error('[SessionManager] Using in-memory persistence (no data will be saved to disk)');
      return;
    }

    try {
      this.persistenceAdapter = await createAdapter(persistenceConfig);
      console.error('[SessionManager] Persistence adapter initialized successfully');
    } catch (error) {
      this.initFailedAt = Date.now();
      console.error(
        `[SessionManager] Failed to initialize persistence; memory only until a retry ` +
          `succeeds (next try after ${SessionPersistence.RETRY_AFTER_MS / 1000}s):`,
        error
      );
    }
  }

  /**
   * What persistence is doing right now, for health checks. `failed` means a
   * backend is configured but not connected; the next save or load retries.
   */
  getStatus(): { type: string; state: 'memory' | 'pending' | 'ready' | 'failed' } {
    const type = process.env.PERSISTENCE_TYPE || 'memory';
    if (this.persistenceAdapter) return { type, state: 'ready' };
    if (this.initFailedAt !== null) return { type, state: 'failed' };
    if (!this.isInitialized) return { type, state: 'pending' };
    return { type, state: 'memory' };
  }

  /**
   * Save session to persistent storage
   */
  async saveSession(
    sessionId: string,
    session: SessionData,
    reflexivity?: PersistedReflexivity
  ): Promise<void> {
    await this.initialize();

    if (!this.persistenceAdapter) {
      throw new PersistenceError(
        ErrorCode.PERSISTENCE_NOT_AVAILABLE,
        'Persistence adapter is not available'
      );
    }

    if (session.persistedVersion === STALE_COPY) {
      throw new StorePersistenceError(
        `Session ${sessionId}: this copy lost a race with another save and was dropped`,
        PersistenceErrorCode.CONFLICT,
        { sessionId, expectedVersion: STALE_COPY, storedVersion: null }
      );
    }

    try {
      // Fixed at the first save, before the write, so every save from this
      // copy names the same life of the session, including one that started
      // while an earlier save was still in flight.
      session.incarnation ??= newIncarnation();
      const sessionState = this.convertToSessionState(sessionId, session, reflexivity);
      // Conditional on the version this copy was read at, so a copy that
      // another process has moved past, or deleted, cannot overwrite it.
      const expectedVersion = session.persistedVersion ?? 0;
      const newVersion = nextVersion(expectedVersion);
      await this.persistenceAdapter.save(sessionId, sessionState, { expectedVersion, newVersion });
      session.persistedVersion = newVersion;
    } catch (error) {
      // A conflict passes through as the store's own error, so the caller can
      // tell "someone else wrote first" from "the write failed".
      if (isVersionConflict(error)) {
        // Steps still running may hold this same copy; none may save from it.
        session.persistedVersion = STALE_COPY;
        throw error;
      }
      if (error instanceof PersistenceError) {
        throw error;
      }
      throw new PersistenceError(
        ErrorCode.PERSISTENCE_ERROR,
        `Failed to save session ${sessionId}`,
        'saveSession',
        { originalError: error }
      );
    }
  }

  /**
   * Load session from persistent storage.
   *
   * Reflexivity is returned alongside rather than on the SessionData, because
   * it belongs to `ReflexivityTracker` and not to the session record — only
   * `SessionManager`, which owns both, can put it back.
   */
  async loadSessionWithReflexivity(
    sessionId: string
  ): Promise<{ session: SessionData; reflexivity?: PersistedReflexivity }> {
    await this.initialize();

    if (!this.persistenceAdapter) {
      throw new PersistenceError(
        ErrorCode.PERSISTENCE_NOT_AVAILABLE,
        'Persistence adapter is not available'
      );
    }

    try {
      const sessionState = await this.persistenceAdapter.load(sessionId);
      if (!sessionState) {
        throw new PersistenceError(
          ErrorCode.SESSION_NOT_FOUND,
          `Session ${sessionId} not found`,
          'loadSession',
          { sessionId }
        );
      }
      return {
        session: this.convertFromSessionState(sessionState),
        reflexivity: sessionState.reflexivity,
      };
    } catch (error) {
      if (error instanceof PersistenceError) {
        throw error;
      }
      throw new PersistenceError(
        ErrorCode.PERSISTENCE_ERROR,
        `Failed to load session ${sessionId}`,
        'loadSession',
        { originalError: error }
      );
    }
  }

  /**
   * Load session from persistent storage, discarding tracker state.
   *
   * Kept for callers that only want the session record.
   */
  async loadSession(sessionId: string): Promise<SessionData> {
    return (await this.loadSessionWithReflexivity(sessionId)).session;
  }

  /**
   * List persisted sessions with optional filtering
   */
  async listPersistedSessions(options?: {
    limit?: number;
    offset?: number;
    sortBy?: 'created' | 'updated' | 'name' | 'technique';
    order?: 'asc' | 'desc';
  }): Promise<SessionState[]> {
    await this.initialize();

    if (!this.persistenceAdapter) {
      return [];
    }

    try {
      const metadata = await this.persistenceAdapter.list(options);
      // Convert SessionMetadata[] to SessionState[] by loading each session
      const sessionStates: SessionState[] = [];
      for (const meta of metadata) {
        try {
          const state = await this.persistenceAdapter.load(meta.id);
          if (state) {
            sessionStates.push(state);
          }
        } catch (error) {
          console.error(`[SessionManager] Failed to load session ${meta.id} for listing:`, error);
        }
      }
      return sessionStates;
    } catch (error) {
      console.error('[SessionManager] Failed to list persisted sessions:', error);
      return [];
    }
  }

  /**
   * Delete a persisted session
   */
  async deletePersistedSession(sessionId: string): Promise<void> {
    await this.initialize();

    if (!this.persistenceAdapter) {
      return;
    }

    try {
      await this.persistenceAdapter.delete(sessionId);
    } catch (error) {
      console.error(`[SessionManager] Failed to delete persisted session ${sessionId}:`, error);
    }
  }

  /**
   * Persist a plan. A no-op without an adapter: "persisted iff an adapter came
   * up" is the predicate sessions already use, and it replaces the old
   * env-name gate in planStore.ts, which had to special-case postgres.
   */
  async savePlan(planId: string, plan: PlanThinkingSessionOutput): Promise<void> {
    await this.initialize();
    if (!this.persistenceAdapter) return;
    await this.persistenceAdapter.savePlan(planId, plan);
  }

  /** The stored plan, or null without an adapter or without a record. */
  async loadPlan(planId: string): Promise<PlanThinkingSessionOutput | null> {
    await this.initialize();
    if (!this.persistenceAdapter) return null;
    return this.persistenceAdapter.loadPlan(planId);
  }

  /** Remove a plan; false without an adapter or without a record. */
  async deletePlan(planId: string): Promise<boolean> {
    await this.initialize();
    if (!this.persistenceAdapter) return false;
    return this.persistenceAdapter.deletePlan(planId);
  }

  /**
   * Delete sessions and plans whose last write predates `olderThan`. The one
   * caller is the PERSISTENCE_TTL_DAYS sweep in SessionManager (#357).
   */
  async sweep(olderThan: Date): Promise<number> {
    await this.initialize();
    if (!this.persistenceAdapter) return 0;
    return this.persistenceAdapter.cleanup(olderThan);
  }

  /**
   * The stored version of a session, or undefined when the store cannot say
   * (no adapter, or one without versioning). null means no record.
   */
  async getStoredVersion(sessionId: string): Promise<number | null | undefined> {
    await this.initialize();
    if (!this.persistenceAdapter?.getVersion) return undefined;
    return this.persistenceAdapter.getVersion(sessionId);
  }

  /**
   * Get the persistence adapter
   */
  getPersistenceAdapter(): PersistenceAdapter | null {
    return this.persistenceAdapter;
  }

  /**
   * Convert SessionData to SessionState for persistence
   */
  private convertToSessionState(
    sessionId: string,
    session: SessionData,
    reflexivity?: PersistedReflexivity
  ): SessionState {
    return {
      id: sessionId,
      ...(reflexivity ? { reflexivity } : {}),
      problem: session.problem,
      technique: session.technique,
      currentStep: session.history.length,
      totalSteps: session.history.length,
      startTime: session.startTime,
      endTime: session.endTime,
      insights: session.insights,
      branches: session.branches,
      metrics: session.metrics,
      tags: session.tags,
      name: session.name,
      pathMemory: session.pathMemory,
      incarnation: session.incarnation,
      // Each entry once, flat. It used to be written twice, as `input` and
      // `output`, byte-identical, doubling the largest section of every
      // session file (#415); the reader accepts both shapes.
      history: session.history.map((entry, index) => ({
        ...(entry as unknown as LateralThinkingInput),
        step: index + 1,
        timestamp: entry.timestamp || new Date().toISOString(),
      })),
    };
  }

  /**
   * Convert SessionState back to SessionData
   */
  private convertFromSessionState(sessionState: SessionState): SessionData {
    return {
      technique: sessionState.technique,
      problem: sessionState.problem,
      startTime: sessionState.startTime,
      endTime: sessionState.endTime,
      lastActivityTime: Date.now(), // Default to current time since SessionState doesn't have this
      insights: sessionState.insights,
      branches: sessionState.branches as Record<string, ThinkingOperationData[]>,
      metrics: sessionState.metrics,
      tags: sessionState.tags,
      name: sessionState.name,
      pathMemory: sessionState.pathMemory,
      persistedVersion: sessionState.version ?? 0,
      incarnation: sessionState.incarnation ?? LEGACY_INCARNATION,
      // Convert history back to ThinkingOperationData format
      history: sessionState.history.map(entry => ({
        ...historyInput(entry),
        timestamp: entry.timestamp,
      })) as (ThinkingOperationData & { timestamp: string })[],
    };
  }
}
