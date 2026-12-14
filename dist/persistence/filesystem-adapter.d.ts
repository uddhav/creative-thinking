/**
 * Filesystem implementation of PersistenceAdapter
 */
import type { PersistenceAdapter } from './adapter.js';
import type { PlanThinkingSessionOutput } from '../types/planning.js';
import type { SaveOptions, SessionState, SessionMetadata, ListOptions, SearchQuery, ExportFormat, PersistenceConfig } from './types.js';
/**
 * Filesystem-based persistence adapter
 * Stores sessions as JSON files in a directory structure
 */
export declare class FilesystemAdapter implements PersistenceAdapter {
    private basePath;
    private initialized;
    private config;
    initialize(config: PersistenceConfig): Promise<void>;
    save(sessionId: string, state: SessionState, options?: SaveOptions): Promise<void>;
    getVersion(sessionId: string): Promise<number | null>;
    /** The record's version: null with no file, 0 for a file from before versioning. */
    private readVersion;
    /**
     * The record's version and incarnation, or null with no file. A file from
     * before either field existed reads as version 0, `LEGACY_INCARNATION`.
     */
    private readHead;
    private writeSession;
    load(sessionId: string): Promise<SessionState | null>;
    delete(sessionId: string): Promise<boolean>;
    /** Deletion markers for one id, oldest first; none when the file is missing or unreadable. */
    private readMarkers;
    /** Replace one id's markers; an empty list removes the file. */
    private writeMarkers;
    /** Drop markers older than `DELETION_MARKER_KEEP_MS` across every id. */
    private pruneMarkers;
    private deleteFiles;
    exists(sessionId: string): Promise<boolean>;
    list(options?: ListOptions): Promise<SessionMetadata[]>;
    search(query: SearchQuery): Promise<SessionMetadata[]>;
    saveBatch(sessions: Map<string, SessionState>): Promise<void>;
    /**
     * Remove sessions without leaving deletion markers. Its one caller is the
     * retention sweep, which removes sessions nobody has touched for days;
     * markers are for a delete a user asked for, where a step may be in flight.
     */
    deleteBatch(sessionIds: string[]): Promise<number>;
    export(sessionId: string, format: ExportFormat): Promise<Buffer>;
    import(data: Buffer, format: ExportFormat): Promise<string>;
    getStats(): Promise<{
        totalSessions: number;
        totalSize: number;
        oldestSession?: Date;
        newestSession?: Date;
    }>;
    cleanup(olderThan: Date): Promise<number>;
    savePlan(planId: string, plan: PlanThinkingSessionOutput): Promise<void>;
    loadPlan(planId: string): Promise<PlanThinkingSessionOutput | null>;
    deletePlan(planId: string): Promise<boolean>;
    close(): Promise<void>;
    private ensureInitialized;
    private validateSessionId;
    private getSessionPath;
    private getPlanPath;
    private getMarkerPath;
    private getMetadataPath;
    private extractMetadata;
    private applyFilters;
    private applySorting;
}
//# sourceMappingURL=filesystem-adapter.d.ts.map