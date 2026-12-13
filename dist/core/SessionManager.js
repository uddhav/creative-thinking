/**
 * Session Manager
 * Handles session lifecycle, persistence, and cleanup
 */
import { randomUUID } from 'crypto';
import { MemoryManager } from './MemoryManager.js';
import { SessionError, ErrorCode } from '../errors/types.js';
import { ErrorFactory } from '../errors/enhanced-errors.js';
import { SessionCleaner } from './session/SessionCleaner.js';
import { SessionPersistence } from './session/SessionPersistence.js';
import { SessionMetrics } from './session/SessionMetrics.js';
import { PlanManager } from './session/PlanManager.js';
import { hydratePlan } from './session/planStore.js';
import { SessionIndex } from './session/SessionIndex.js';
import { SkipDetector, } from './session/SkipDetector.js';
import { getSessionLock } from './session/SessionLock.js';
import { ReflexivityTracker } from './ReflexivityTracker.js';
import { getNLPService } from '../nlp/NLPService.js';
import { TelemetryCollector } from '../telemetry/TelemetryCollector.js';
// Constants for memory management
const MEMORY_THRESHOLD_FOR_GC = 0.8; // Trigger garbage collection when heap usage exceeds 80%
export class SessionManager {
    sessions = new Map();
    currentSessionId = null;
    memoryManager;
    sessionLock;
    reflexivityTracker;
    nlpService;
    telemetry = TelemetryCollector.getInstance();
    // Extracted components
    sessionCleaner;
    sessionPersistence;
    sessionMetrics;
    planManager;
    skipDetector;
    // Session index (lazy initialized)
    sessionIndex = null;
    // Store recommendations for tracking effectiveness (bounded to prevent unbounded growth)
    static MAX_RECOMMENDATION_ENTRIES = 100;
    lastRecommendations = new Map();
    config = {
        maxSessions: parseInt(process.env.MAX_SESSIONS || '100', 10),
        maxSessionSize: parseInt(process.env.MAX_SESSION_SIZE || String(1024 * 1024), 10), // 1MB default
        sessionTTL: parseInt(process.env.SESSION_TTL || String(24 * 60 * 60 * 1000), 10), // 24 hours
        cleanupInterval: parseInt(process.env.CLEANUP_INTERVAL || String(60 * 60 * 1000), 10), // 1 hour
        enableMemoryMonitoring: process.env.ENABLE_MEMORY_MONITORING === 'true',
    };
    constructor(samplingManager) {
        this.memoryManager = MemoryManager.getInstance({
            gcThreshold: MEMORY_THRESHOLD_FOR_GC,
            enableGC: true,
            onGCTriggered: () => {
                console.error('[Memory Usage] Triggering garbage collection...');
            },
        });
        // Initialize session lock for concurrent access control
        this.sessionLock = getSessionLock();
        // Initialize NLP service with optional sampling manager
        this.nlpService = getNLPService(samplingManager);
        // Initialize reflexivity tracker with NLP service
        this.reflexivityTracker = new ReflexivityTracker(this.nlpService);
        // Initialize core components only
        this.planManager = new PlanManager();
        this.skipDetector = new SkipDetector();
        // Parallel components will be initialized on first use (lazy initialization)
        this.sessionPersistence = new SessionPersistence();
        this.sessionCleaner = new SessionCleaner(this.sessions, this.planManager, this.config, this.memoryManager, (sessionId) => {
            // Non-blocking touch for cleanup - don't wait for lock
            this.touchSession(sessionId).catch(console.error);
        }, () => void this.sweepPersistence());
        this.sessionMetrics = new SessionMetrics(this.sessions, this.planManager.getAllPlans(), this.config);
        this.sessionCleaner.startCleanup();
        void this.sessionPersistence.initialize();
        // Retention runs once per process start and then on the cleaner tick. The
        // promise is kept so a short-lived process can wait for it: the CLI exits
        // inside its stdout write callback, and a sweep left to run on its own was
        // cut off in three of three `socketes discover` runs, sometimes after the
        // session file went and before its metadata did.
        this.startupSweep = this.sweepPersistence();
    }
    /** The construction-time retention sweep; resolves to the count removed. */
    startupSweep;
    /**
     * PERSISTENCE_TTL_DAYS, parsed once: a whole number of days, minimum 1.
     * Unset, empty, 0, negative, fractional or NaN all mean never delete, which
     * is the documented promise that plans and sessions survive month-long
     * gaps. A set-but-invalid value is said once on stderr rather than silently
     * meaning never.
     */
    persistenceTtlDays = SessionManager.parseTtlDays();
    static parseTtlDays() {
        const raw = process.env.PERSISTENCE_TTL_DAYS;
        if (raw === undefined || raw === '')
            return null;
        // A plain integer string only. Number() also accepts '1e2' and ' 2 ',
        // which then meant 100 and 2 days without anyone having written them.
        const days = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
        if (Number.isInteger(days) && days >= 1)
            return days;
        console.error(`[SessionManager] PERSISTENCE_TTL_DAYS="${raw}" is not a whole number of days (minimum 1); nothing will be deleted.`);
        return null;
    }
    /**
     * Delete persisted sessions and plans older than PERSISTENCE_TTL_DAYS.
     * Fire-and-forget from the constructor and the cleaner tick; never from the
     * memory-pressure path. Returns the count so tests can observe it.
     */
    async sweepPersistence() {
        if (this.persistenceTtlDays === null)
            return 0;
        const olderThan = new Date(Date.now() - this.persistenceTtlDays * 86_400_000);
        try {
            const removed = await this.sessionPersistence.sweep(olderThan);
            if (removed > 0) {
                console.error(`[SessionManager] Retention sweep removed ${removed} record(s) older than ${this.persistenceTtlDays} day(s)`);
            }
            return removed;
        }
        catch (error) {
            console.error('[SessionManager] Retention sweep failed:', error);
            return 0;
        }
    }
    /** The cleaner, for tests that drive the memory-pressure path directly. */
    getSessionCleaner() {
        return this.sessionCleaner;
    }
    /**
     * Lazy initialization for parallel execution components
     */
    getSessionIndex() {
        if (!this.sessionIndex) {
            this.sessionIndex = new SessionIndex();
        }
        return this.sessionIndex;
    }
    /**
     * Update session activity time
     */
    async touchSession(sessionId) {
        return this.sessionLock.withLock(sessionId, () => {
            const session = this.sessions.get(sessionId);
            if (session) {
                session.lastActivityTime = Date.now();
            }
            return Promise.resolve();
        });
    }
    /**
     * Clean up resources on shutdown
     */
    destroy() {
        console.error('[SessionManager] Starting cleanup...');
        // Stop the cleanup interval first
        this.sessionCleaner.stopCleanup();
        console.error('[SessionManager] Stopped cleanup interval');
        // Clear all session locks
        this.sessionLock.clearAllLocks();
        console.error('[SessionManager] Cleared all session locks');
        // Clear all sessions
        const sessionCount = this.sessions.size;
        this.sessions.clear();
        console.error(`[SessionManager] Cleared ${sessionCount} sessions`);
        // Clear all plans
        const planCount = this.planManager.getPlanCount();
        this.planManager.clearAllPlans();
        console.error(`[SessionManager] Cleared ${planCount} plans`);
        // Clear current session ID
        this.currentSessionId = null;
        // Clear session index if initialized
        if (this.sessionIndex) {
            this.sessionIndex = null;
            console.error('[SessionManager] Cleared session index');
        }
        // Clean up reflexivity tracker
        this.reflexivityTracker.destroy();
        console.error('[SessionManager] Destroyed reflexivity tracker');
        console.error('[SessionManager] Cleanup complete');
    }
    /**
     * Exposed for testing - triggers cleanup manually
     */
    cleanupOldSessions() {
        this.sessionCleaner.cleanupOldSessions();
    }
    /**
     * Create a new session
     */
    createSession(sessionData, providedSessionId) {
        let sessionId;
        if (providedSessionId) {
            // Validate provided session ID
            if (!this.isValidSessionId(providedSessionId)) {
                throw ErrorFactory.invalidInput('sessionId', 'alphanumeric with underscores, hyphens, and dots only (max 64 chars)', providedSessionId);
            }
            sessionId = providedSessionId;
        }
        else {
            // Generate new session ID
            sessionId = `session_${randomUUID()}`;
        }
        if (this.sessions.has(sessionId)) {
            throw new SessionError(ErrorCode.SESSION_ALREADY_EXISTS, `Session ${sessionId} already exists`);
        }
        // Check memory pressure before creating new session
        if (this.sessions.size >= this.config.maxSessions) {
            console.error(`[Session Manager] Maximum sessions (${this.config.maxSessions}) reached, triggering cleanup`);
            this.sessionCleaner.cleanupOldSessions();
            // If still over limit after cleanup, throw error
            if (this.sessions.size >= this.config.maxSessions) {
                throw ErrorFactory.memoryLimitExceeded(Math.round((this.sessions.size / this.config.maxSessions) * 100));
            }
        }
        this.sessions.set(sessionId, sessionData);
        this.currentSessionId = sessionId;
        // Track session creation with telemetry
        this.telemetry
            .trackSessionStart(sessionId, sessionData.problem.length)
            .catch(error => console.error('[SessionManager] Failed to track session start:', error));
        return sessionId;
    }
    /**
     * Validate session ID format
     */
    isValidSessionId(sessionId) {
        // Session IDs should be alphanumeric with underscores, hyphens, and dots
        return /^[a-zA-Z0-9._-]+$/.test(sessionId) && sessionId.length <= 64;
    }
    /**
     * Get a session by ID
     */
    getSession(sessionId) {
        return this.sessions.get(sessionId);
    }
    /**
     * Delete a session
     */
    deleteSession(sessionId) {
        if (this.currentSessionId === sessionId) {
            this.currentSessionId = null;
        }
        return this.sessions.delete(sessionId);
    }
    /**
     * List all sessions
     */
    listSessions() {
        return Array.from(this.sessions.entries());
    }
    // Plan management - delegate to PlanManager
    savePlan(planId, plan) {
        this.planManager.savePlan(planId, plan);
    }
    storePlan(planId, plan) {
        // Add createdAt if not present
        if (!plan.createdAt) {
            plan.createdAt = Date.now();
        }
        this.planManager.savePlan(planId, plan);
    }
    /**
     * Look a plan up, falling back to the persistence adapter for one this
     * process did not issue.
     *
     * The fallback lives here rather than at the call sites because there are
     * three of them and they need different things: `WorkflowGuard` treats a
     * found plan as proof that discovery ran, `ExecutionValidator` needs the
     * workflow, `index.ts` needs the problem text. Hydrating in only one of them
     * fixes execution and still refuses the call at the guard (#316).
     *
     * Async since plans went through the adapter (#358): one Map lookup when
     * the plan is in memory, which is the normal case, one adapter read on a
     * miss. Runs outside the session lock; two concurrent misses both load the
     * same immutable record, which is two reads and no corruption.
     */
    async getPlan(planId) {
        const inMemory = this.planManager.getPlan(planId);
        if (inMemory)
            return inMemory;
        await hydratePlan(this, planId);
        return this.planManager.getPlan(planId);
    }
    /**
     * The in-memory plan only, no adapter fallback. For the writer that has
     * just registered the plan and for tests of the cache itself. This is the
     * accessor `persistPlan` must use: reading through the async `getPlan`
     * there would hand `JSON.stringify` a Promise and write `{}` to every plan.
     */
    getInMemoryPlan(planId) {
        return this.planManager.getPlan(planId);
    }
    async savePlanToPersistence(planId, plan) {
        await this.sessionPersistence.savePlan(planId, plan);
    }
    async loadPlanFromPersistence(planId) {
        return this.sessionPersistence.loadPlan(planId);
    }
    // Current session management
    getCurrentSessionId() {
        return this.currentSessionId;
    }
    setCurrentSessionId(sessionId) {
        this.currentSessionId = sessionId;
    }
    setCurrentSession(sessionId) {
        this.setCurrentSessionId(sessionId);
    }
    // Persistence operations - delegate to SessionPersistence
    async saveSessionToPersistence(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            throw ErrorFactory.sessionNotFound(sessionId);
        }
        // Check session size before saving
        const size = this.sessionMetrics.getSessionSize(sessionId);
        if (size > this.config.maxSessionSize) {
            throw new SessionError(ErrorCode.SESSION_TOO_LARGE, `Session ${sessionId} exceeds maximum size (${size} > ${this.config.maxSessionSize})`);
        }
        await this.sessionPersistence.saveSession(sessionId, session, 
        // The tracker is process-local state that belongs to the session; this
        // manager owns both, so it is the only place that can pair them.
        this.reflexivityTracker.exportSessionState(sessionId));
    }
    async loadSessionFromPersistence(sessionId) {
        const { session, reflexivity } = await this.sessionPersistence.loadSessionWithReflexivity(sessionId);
        // Before the lock: the tracker keys off sessionId, not the session record,
        // and importSessionState declines to overwrite state this process already
        // built — so restoring here cannot race the in-memory copy.
        this.reflexivityTracker.importSessionState(sessionId, reflexivity);
        // Add to in-memory sessions with lock
        return this.sessionLock.withLock(sessionId, () => {
            this.sessions.set(sessionId, session);
            session.lastActivityTime = Date.now();
            return Promise.resolve(session);
        });
    }
    async listPersistedSessions(options) {
        return this.sessionPersistence.listPersistedSessions(options);
    }
    async deletePersistedSession(sessionId) {
        await this.sessionPersistence.deletePersistedSession(sessionId);
        // The cached copy goes too. Left behind, the next step on this id carried
        // the deleted history forward and saved it back: a delete that undid itself.
        this.forgetCachedSession(sessionId);
    }
    /**
     * Drop this process's copy of a session and the tracker state that rides
     * with it, so the next step reads the store afresh. The stored record is
     * left alone.
     */
    forgetCachedSession(sessionId) {
        this.deleteSession(sessionId);
        this.reflexivityTracker.clearSession(sessionId);
    }
    /**
     * Bring the cached copy in line with the store before a step uses it.
     *
     * The cache lives for a day, and another process sharing the store may have
     * saved newer steps, or deleted the session, in that time. Only copies that
     * came from or went to the store are checked: one that never did has no
     * version to compare, and its first save is refused if the id is taken.
     * Returns what it did, for tests and logs.
     */
    async refreshIfStale(sessionId) {
        const cached = this.sessions.get(sessionId);
        if (!cached || cached.persistedVersion === undefined)
            return 'unchecked';
        const stored = await this.sessionPersistence.getStoredVersion(sessionId);
        if (stored === undefined)
            return 'unchecked';
        if (stored === cached.persistedVersion)
            return 'unchanged';
        this.forgetCachedSession(sessionId);
        if (stored === null)
            return 'evicted';
        await this.loadSessionFromPersistence(sessionId);
        return 'reloaded';
    }
    getPersistenceAdapter() {
        return this.sessionPersistence.getPersistenceAdapter();
    }
    /**
     * Whether an adapter is configured, read only after initialisation has
     * settled. `getPersistenceAdapter` answers from whatever state init has
     * reached, which for a session operation issued right after start was
     * "none yet": a confirmed delete reported "nothing was deleted" while the
     * file was in fact gone.
     */
    async persistenceReady() {
        await this.sessionPersistence.initialize();
        return this.sessionPersistence.getPersistenceAdapter() !== null;
    }
    /**
     * Persistence state for a health check. Never waits: it nudges a retry of a
     * failed backend in the background and reports the state as it stands.
     */
    getPersistenceStatus() {
        void this.sessionPersistence.initialize().catch(() => undefined);
        return this.sessionPersistence.getStatus();
    }
    // Metrics operations - delegate to SessionMetrics
    getSessionSize(sessionId) {
        return this.sessionMetrics.getSessionSize(sessionId);
    }
    getTotalMemoryUsage() {
        return this.sessionMetrics.getTotalMemoryUsage();
    }
    getConfig() {
        return this.sessionMetrics.getConfig();
    }
    getSessionCount() {
        return this.sessionMetrics.getSessionCount();
    }
    getPlanCount() {
        return this.planManager.getPlanCount();
    }
    getMemoryStats() {
        return this.sessionMetrics.getMemoryStats();
    }
    /**
     * Get reflexivity-specific memory statistics
     * Provides type-safe access to reflexivity tracker's memory stats
     */
    getReflexivityMemoryStats() {
        return this.reflexivityTracker.getMemoryStats();
    }
    logMemoryMetrics() {
        this.sessionCleaner.logMemoryMetrics();
    }
    // ============= Parallel Execution Methods =============
    /**
     * Create a parallel session group from plans
     */
    /**
     * Mark a session as complete
     */
    markSessionComplete(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            throw ErrorFactory.sessionNotFound(sessionId);
        }
        // Regular session completion
        session.endTime = Date.now();
        // Note: Telemetry tracking for session completion is handled by
        // ExecutionResponseBuilder.handleSessionCompletion() which has richer metadata
    }
    /**
     * Get all sessions (simplified replacement for group functionality)
     */
    getAllSessions() {
        return this.sessions;
    }
    /**
     * Get sessions by technique
     */
    getSessionsByTechnique(technique) {
        const sessionIds = this.getSessionIndex().getSessionsByTechnique(technique);
        return sessionIds
            .map(id => this.sessions.get(id))
            .filter((session) => session !== undefined);
    }
    /**
     * Get simplified session statistics
     */
    getSessionStats() {
        const stats = this.getSessionIndex().getStats();
        return {
            totalSessions: stats.totalSessions,
            completedSessions: stats.statusDistribution['completed'] || 0,
            activeSessions: (stats.statusDistribution['running'] || 0) + (stats.statusDistribution['pending'] || 0),
        };
    }
    // ============= Skip Detection Methods =============
    /**
     * Analyze skip patterns for a specific session
     */
    analyzeSessionSkipPatterns(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return null;
        }
        // Get plan if available - need to look up via session metadata or current plan
        // Sessions don't store planId in history, so we'll check active plans
        let plan;
        // Try to find a plan that includes this session's technique
        for (const [_planId, p] of this.planManager.getAllPlans()) {
            if (p.techniques.includes(session.technique)) {
                plan = p;
                break;
            }
        }
        return this.skipDetector.analyzeSession(session, plan);
    }
    /**
     * Analyze skip patterns across all sessions for a user
     */
    analyzeUserSkipPatterns(limit = 10) {
        // Get recent sessions sorted by last activity
        const recentSessions = Array.from(this.sessions.values())
            .sort((a, b) => b.lastActivityTime - a.lastActivityTime)
            .slice(0, limit);
        if (recentSessions.length === 0) {
            return {
                consistentPatterns: [],
                problematicTechniques: [],
                overallSkipRate: 0,
                improvementTrend: 'stable',
            };
        }
        return this.skipDetector.analyzeUserPatterns(recentSessions);
    }
    /**
     * Get skip pattern recommendations for current session
     */
    getSkipPatternRecommendations(sessionId) {
        const analysis = this.analyzeSessionSkipPatterns(sessionId);
        return analysis?.recommendations || [];
    }
    /**
     * Check if session has concerning skip patterns
     */
    hasHighRiskSkipPatterns(sessionId) {
        const analysis = this.analyzeSessionSkipPatterns(sessionId);
        return analysis ? analysis.riskScore > 0.7 : false;
    }
    /**
     * Get the session lock instance for external use
     */
    getSessionLock() {
        return this.sessionLock;
    }
    /**
     * Get reflexivity data for a session
     */
    getSessionReflexivity(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return null;
        }
        return {
            realityState: this.reflexivityTracker.getRealityState(sessionId),
            actionHistory: this.reflexivityTracker.getActionHistory(sessionId),
            summary: this.reflexivityTracker.getSessionSummary(sessionId),
        };
    }
    /**
     * Track reflexivity for a step execution. Returns the edge-triggered
     * warning (if this step produced one) so the execution layer can emit it
     * once — to stderr and into the response — instead of two call sites
     * recomputing it at different points in the step.
     */
    trackReflexivity(sessionId, technique, stepNumber, stepType, reflexiveEffects, provenance = 'template', callerConstraints) {
        if (stepType) {
            // Use technique and step as action description
            const actionDescription = `${technique} step ${stepNumber}`;
            const { warning } = this.reflexivityTracker.trackStep(sessionId, technique, stepNumber, stepType, actionDescription, reflexiveEffects, provenance, callerConstraints);
            return warning;
        }
        return null;
    }
    /**
     * Store recommendations for a session (for later comparison with selected techniques)
     */
    setLastRecommendations(problemOrSessionId, recommendations) {
        // Evict oldest entry if at capacity (simple FIFO eviction)
        if (this.lastRecommendations.size >= SessionManager.MAX_RECOMMENDATION_ENTRIES &&
            !this.lastRecommendations.has(problemOrSessionId)) {
            const oldestKey = this.lastRecommendations.keys().next().value;
            if (oldestKey !== undefined) {
                this.lastRecommendations.delete(oldestKey);
            }
        }
        this.lastRecommendations.set(problemOrSessionId, recommendations);
    }
    /**
     * Get stored recommendations for a session
     */
    getLastRecommendations(problemOrSessionId) {
        return this.lastRecommendations.get(problemOrSessionId);
    }
    /**
     * Clear stored recommendations for a session
     */
    clearLastRecommendations(problemOrSessionId) {
        this.lastRecommendations.delete(problemOrSessionId);
    }
}
//# sourceMappingURL=SessionManager.js.map