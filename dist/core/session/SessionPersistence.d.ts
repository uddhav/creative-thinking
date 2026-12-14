/**
 * SessionPersistence - Handles session persistence operations
 * Extracted from SessionManager to improve maintainability
 */
import type { SessionData } from '../../types/index.js';
import type { PersistenceAdapter } from '../../persistence/adapter.js';
import type { SessionState } from '../../persistence/types.js';
import type { PersistedReflexivity } from '../ReflexivityTracker.js';
import type { PlanThinkingSessionOutput } from '../../types/planning.js';
export declare class SessionPersistence {
    private persistenceAdapter;
    private initializationPromise;
    private isInitialized;
    /** When a configured backend last failed to start, or null. */
    private initFailedAt;
    /** Wait this long after a failed start before trying the backend again. */
    static readonly RETRY_AFTER_MS = 5000;
    /**
     * Initialize persistence adapter
     */
    initialize(): Promise<void>;
    /**
     * Initialize the persistence adapter
     */
    private initializePersistence;
    /**
     * What persistence is doing right now, for health checks. `failed` means a
     * backend is configured but not connected; the next save or load retries.
     */
    getStatus(): {
        type: string;
        state: 'memory' | 'pending' | 'ready' | 'failed';
    };
    /**
     * Save session to persistent storage
     */
    saveSession(sessionId: string, session: SessionData, reflexivity?: PersistedReflexivity): Promise<void>;
    /**
     * Load session from persistent storage.
     *
     * Reflexivity is returned alongside rather than on the SessionData, because
     * it belongs to `ReflexivityTracker` and not to the session record — only
     * `SessionManager`, which owns both, can put it back.
     */
    loadSessionWithReflexivity(sessionId: string): Promise<{
        session: SessionData;
        reflexivity?: PersistedReflexivity;
    }>;
    /**
     * Load session from persistent storage, discarding tracker state.
     *
     * Kept for callers that only want the session record.
     */
    loadSession(sessionId: string): Promise<SessionData>;
    /**
     * List persisted sessions with optional filtering
     */
    listPersistedSessions(options?: {
        limit?: number;
        offset?: number;
        sortBy?: 'created' | 'updated' | 'name' | 'technique';
        order?: 'asc' | 'desc';
    }): Promise<SessionState[]>;
    /**
     * Delete a persisted session
     */
    deletePersistedSession(sessionId: string): Promise<void>;
    /**
     * Persist a plan. A no-op without an adapter: "persisted iff an adapter came
     * up" is the predicate sessions already use, and it replaces the old
     * env-name gate in planStore.ts, which had to special-case postgres.
     */
    savePlan(planId: string, plan: PlanThinkingSessionOutput): Promise<void>;
    /** The stored plan, or null without an adapter or without a record. */
    loadPlan(planId: string): Promise<PlanThinkingSessionOutput | null>;
    /** Remove a plan; false without an adapter or without a record. */
    deletePlan(planId: string): Promise<boolean>;
    /**
     * Delete sessions and plans whose last write predates `olderThan`. The one
     * caller is the PERSISTENCE_TTL_DAYS sweep in SessionManager (#357).
     */
    sweep(olderThan: Date): Promise<number>;
    /**
     * The stored version of a session, or undefined when the store cannot say
     * (no adapter, or one without versioning). null means no record.
     */
    getStoredVersion(sessionId: string): Promise<number | null | undefined>;
    /**
     * Get the persistence adapter
     */
    getPersistenceAdapter(): PersistenceAdapter | null;
    /**
     * Convert SessionData to SessionState for persistence
     */
    private convertToSessionState;
    /**
     * Convert SessionState back to SessionData
     */
    private convertFromSessionState;
}
//# sourceMappingURL=SessionPersistence.d.ts.map