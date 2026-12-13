/**
 * Core types and interfaces for session persistence
 */
import type { PathMemory } from '../ergodicity/types.js';
import type { PersistedReflexivity } from '../core/ReflexivityTracker.js';
export type LateralTechnique = 'six_hats' | 'po' | 'random_entry' | 'scamper' | 'concept_extraction' | 'yes_and' | 'design_thinking' | 'triz' | 'neural_state' | 'temporal_work' | 'collective_intel' | 'disney_method' | 'nine_windows' | 'quantum_superposition' | 'temporal_creativity' | 'paradoxical_problem' | 'meta_learning' | 'biomimetic_path' | 'first_principles' | 'cultural_integration' | 'neuro_computational' | 'criteria_based_analysis' | 'linguistic_forensics' | 'competing_hypotheses' | 'reverse_benchmarking' | 'context_reframing' | 'perception_optimization' | 'anecdotal_signal' | 'cognitive_bias_audit' | 'latticework' | 'keeper_test' | 'steelman_red_team';
/**
 * Represents input data for a lateral thinking step
 */
export interface LateralThinkingInput {
    technique: LateralTechnique;
    problem: string;
    currentStep: number;
    totalSteps: number;
    output: string;
    nextStepNeeded: boolean;
    hatColor?: string;
    provocation?: string;
    principles?: string[];
    randomStimulus?: string;
    connections?: string[];
    scamperAction?: string;
    modificationHistory?: Array<{
        action: string;
        modification?: string;
        timestamp: string;
        impact: {
            reversible: boolean;
            dependenciesCreated: string[];
            optionsClosed: string[];
            optionsOpened: string[];
            flexibilityRetention: number;
            commitmentLevel: string;
            recoveryPath?: string;
        };
        cumulativeFlexibility: number;
    }>;
    pathImpact?: {
        reversible: boolean;
        dependenciesCreated: string[];
        optionsClosed: string[];
        optionsOpened: string[];
        flexibilityRetention: number;
        commitmentLevel: string;
        recoveryPath?: string;
    };
    alternativeSuggestions?: string[];
    successExample?: string;
    extractedConcepts?: string[];
    abstractedPatterns?: string[];
    applications?: string[];
    initialIdea?: string;
    additions?: string[];
    evaluations?: string[];
    synthesis?: string;
    designStage?: string;
    empathyInsights?: string[];
    problemStatement?: string;
    failureModesPredicted?: string[];
    ideaList?: string[];
    prototypeDescription?: string;
    stressTestResults?: string[];
    userFeedback?: string[];
    failureInsights?: string[];
    contradiction?: string;
    inventivePrinciples?: string[];
    viaNegativaRemovals?: string[];
    minimalSolution?: string;
    opposingHolders?: string[];
    decisiveFindings?: string[];
    risks?: string[];
    failureModes?: string[];
    mitigations?: string[];
    antifragileProperties?: string[];
    blackSwans?: string[];
    dominantNetwork?: 'dmn' | 'ecn';
    suppressionDepth?: number;
    switchingRhythm?: string[];
    integrationInsights?: string[];
    temporalLandscape?: {
        fixedDeadlines?: string[];
        flexibleWindows?: string[];
        pressurePoints?: string[];
        deadZones?: string[];
        kairosOpportunities?: string[];
    };
    circadianAlignment?: string[];
    pressureTransformation?: string[];
    asyncSyncBalance?: string[];
    temporalEscapeRoutes?: string[];
    culturalFrameworks?: string[];
    bridgeBuilding?: string[];
    respectfulSynthesis?: string[];
    parallelPaths?: string[];
    wisdomSources?: string[];
    emergentPatterns?: string[];
    synergyCombinations?: string[];
    collectiveInsights?: string[];
    sessionId?: string;
    isRevision?: boolean;
    revisesStep?: number;
    branchFromStep?: number;
    branchId?: string;
}
/**
 * Session state structure for persistence
 */
/** A persisted history entry: the step data flat with `technique` at the top level (current), or wrapped as `{ input, output }` (older files). */
export type PersistedHistoryEntry = {
    step: number;
    timestamp: string;
} & ({
    input: LateralThinkingInput;
    output?: LateralThinkingInput;
} | LateralThinkingInput);
/**
 * The step data of a persisted entry, whichever shape the file holds. A flat
 * entry always carries `technique` at the top level and the old wrapper never
 * did; keying on a field named `input` would misread a flat entry whose
 * caller sent a field of that name (the execute schema admits unknown
 * fields, and every one lands on the entry). The flat entry's `step` (the
 * file's own index) is dropped: a reloaded entry then has the same keys as a
 * fresh one.
 */
export declare function historyInput(entry: PersistedHistoryEntry): LateralThinkingInput;
export interface SessionState {
    id: string;
    problem: string;
    technique: LateralTechnique;
    currentStep: number;
    totalSteps: number;
    /**
     * One entry per step, written flat. Older files hold each entry twice,
     * `{ input, output }` byte-identical, and still load:
     * readers go through `historyInput`, which accepts both shapes.
     */
    history: PersistedHistoryEntry[];
    branches: Record<string, LateralThinkingInput[]>;
    insights: string[];
    startTime?: number;
    endTime?: number;
    metrics?: {
        /**
         * 0-1 coverage of the outputs the technique asks for.
         * Sessions persisted before this replaced `creativityScore` simply lack the
         * field; consumers read it with `?? 0`, and it is recomputed on load.
         */
        outputCompleteness?: number;
        risksCaught?: number;
        antifragileFeatures?: number;
    };
    tags?: string[];
    name?: string;
    /**
     * What the session has spent, and on what.
     *
     * Left out of the saved shape until now, so a resumed session restarted at
     * flexibility 1.0 with an empty path history. That was survivable only while
     * the caller could reassert `flexibilityScore` on the next step; now that the
     * number is measured, dropping this is dropping the measurement.
     */
    pathMemory?: PathMemory;
    /**
     * What the session has foreclosed, and how many times it has acted.
     *
     * `ReflexivityTracker` held this in process-local Maps, so one process per
     * step meant an empty dedup set on every invocation: a re-sent step
     * re-announced a commitment the session had already recorded, and the
     * constraint counters never reached the 5/10 warning buckets. Absent on
     * sessions written before this field existed, which restores as "no tracker
     * state yet" — the same position a fresh session starts from.
     */
    reflexivity?: PersistedReflexivity;
    /**
     * Which write of this record this is. A new record starts at a random
     * number and each save that names the version it read writes the next one
     * (see `nextVersion`); a store refuses the save when the stored number has
     * moved on. Records written before this field
     * existed lack it and read as version 0, so they load, resume and take
     * their first versioned write like any other.
     */
    version?: number;
    /**
     * Which life of this session id the record belongs to. A session gets a
     * random incarnation when it is first saved and keeps it across saves; a
     * session started again under a deleted id gets a new one. Deleting a
     * session leaves a marker naming its incarnation, and a first save from
     * that same incarnation is refused, so a step still in flight when the
     * session was deleted cannot bring it back. Records written before this
     * field existed lack it and count as `LEGACY_INCARNATION`.
     */
    incarnation?: number;
}
/**
 * Session metadata for listings (lightweight)
 */
export interface SessionMetadata {
    id: string;
    name?: string;
    problem: string;
    technique: LateralTechnique;
    createdAt: Date;
    updatedAt: Date;
    completedAt?: Date;
    status: 'active' | 'completed' | 'abandoned';
    stepsCompleted: number;
    totalSteps: number;
    tags: string[];
    insights: number;
    branches: number;
    metrics?: {
        /** 0-1 coverage of the outputs the technique asks for. */
        outputCompleteness?: number;
        risksCaught?: number;
        antifragileFeatures?: number;
    };
}
/**
 * Options for listing sessions
 */
export interface ListOptions {
    limit?: number;
    offset?: number;
    sortBy?: 'created' | 'updated' | 'name' | 'technique';
    sortOrder?: 'asc' | 'desc';
    filter?: {
        technique?: LateralTechnique;
        status?: 'active' | 'completed' | 'abandoned';
        dateRange?: {
            start: Date;
            end: Date;
        };
        tags?: string[];
    };
}
/**
 * Search query options
 */
export interface SearchQuery {
    text?: string;
    problem?: string;
    outputs?: string;
    insights?: string;
    matchAll?: boolean;
}
/**
 * Export format options
 */
export type ExportFormat = 'json' | 'markdown' | 'csv';
/**
 * Storage format metadata
 */
export interface StorageFormat {
    version: string;
    format: 'json' | 'binary';
    compressed?: boolean;
    encrypted?: boolean;
}
/**
 * Configuration for persistence adapters
 */
export interface PersistenceConfig {
    adapter: 'filesystem' | 'sqlite' | 'postgres' | 'memory';
    options: {
        path?: string;
        connectionString?: string;
        maxSize?: number;
        autoSave?: boolean;
        saveInterval?: number;
        compression?: boolean;
        encryption?: {
            enabled: boolean;
            key?: string;
        };
    };
}
/**
 * Error codes for persistence operations
 */
export declare enum PersistenceErrorCode {
    NOT_FOUND = "NOT_FOUND",
    ALREADY_EXISTS = "ALREADY_EXISTS",
    INVALID_FORMAT = "INVALID_FORMAT",
    STORAGE_FULL = "STORAGE_FULL",
    PERMISSION_DENIED = "PERMISSION_DENIED",
    CORRUPTION = "CORRUPTION",
    IO_ERROR = "IO_ERROR",
    EXPORT_FAILED = "EXPORT_FAILED",
    /** A versioned save named a version the store no longer holds. */
    CONFLICT = "CONFLICT"
}
/**
 * Custom error class for persistence operations
 */
export declare class PersistenceError extends Error {
    code: PersistenceErrorCode;
    details?: unknown | undefined;
    constructor(message: string, code: PersistenceErrorCode, details?: unknown | undefined);
}
/** Options for `PersistenceAdapter.save`. */
export interface SaveOptions {
    /**
     * The version the caller read. The save goes through only when the stored
     * record is still at this version, or, for 0, when there is no record or
     * the record predates versioning. Left out, the save overwrites whatever is
     * there, which is what batch saves and imports want.
     */
    expectedVersion?: number;
    /**
     * The version to write when `expectedVersion` is given. Defaults to
     * `nextVersion(expectedVersion)`; the caller passes it when it needs to
     * know the number it wrote.
     */
    newVersion?: number;
}
/**
 * `persistedVersion` of an in-memory copy whose save lost a race. Every later
 * save from that copy is refused without touching the store: other steps may
 * still hold the copy, and its content may already have been merged into the
 * stored record by a resend, so a "first save" from it after a delete would
 * bring deleted steps back. Found by TLC on SessionStoreImpl.tla.
 */
export declare const STALE_COPY = -1;
/** The incarnation of a record written before incarnations existed. */
export declare const LEGACY_INCARNATION = 0;
/** A new session's incarnation: random, so two lives of one id never share it. */
export declare function newIncarnation(): number;
/**
 * How long a deletion marker is kept. It only has to outlive every copy of
 * the session that could still try a first save: steps in flight (seconds)
 * and copies cached in server memory (SESSION_TTL, 24 hours by default).
 * Seven days leaves room for a longer SESSION_TTL. Markers older than this
 * are pruned when a session is deleted and by the retention sweep.
 */
export declare const DELETION_MARKER_KEEP_MS: number;
/**
 * The version a save made at `expected` writes.
 *
 * A record that starts out (expected 0) gets a random version, not 1. With a
 * plain counter, a session deleted and started again under the same id came
 * back at version 1, and a server still holding the old copy at version 1 saw
 * nothing stale: its next save brought the deleted history back over the new
 * session. A random start in 2^40 makes that repeat vanishingly unlikely; from
 * there the version counts up by one per save.
 */
export declare function nextVersion(expected: number): number;
/** The store refused a save because another writer got there first. */
export declare function versionConflict(sessionId: string, expected: number, found: number | null): PersistenceError;
export declare function isVersionConflict(error: unknown): error is PersistenceError;
/** Whether a store holding `found` (null for no record) accepts a write read at `expected`. */
export declare function acceptsVersion(expected: number, found: number | null): boolean;
//# sourceMappingURL=types.d.ts.map