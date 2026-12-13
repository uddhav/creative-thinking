/**
 * Filesystem implementation of PersistenceAdapter
 */
import { promises as fs } from 'fs';
import { historyInput } from './types.js';
import path from 'path';
import { randomUUID } from 'crypto';
import os from 'os';
import { DELETION_MARKER_KEEP_MS, LEGACY_INCARNATION, PersistenceError, PersistenceErrorCode, acceptsVersion, nextVersion, versionConflict, } from './types.js';
import { ExportFactory } from '../export/index.js';
import { ErrorFactory } from '../errors/enhanced-errors.js';
/**
 * A temp path in the same directory as `target`, so `fs.rename` stays on one
 * filesystem and stays atomic.
 */
function tempPathBeside(target) {
    return path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
}
/** How long to wait for another writer's lock before giving up. */
const LOCK_WAIT_MS = 2000;
/** A lock older than this was left by a writer that died; take it over. */
const LOCK_STALE_MS = 30_000;
/**
 * Run `fn` while holding an exclusive lock file beside `target`.
 *
 * Two server processes can share one PERSISTENCE_PATH, and a versioned save
 * has to read the stored version and replace the file with nothing in
 * between. `open(..., 'wx')` fails when the file exists, on every platform
 * Node supports, which makes the lock file a cross-process mutex. Dot-prefixed
 * and without a .json suffix, so listing and stats skip it.
 */
async function withFileLock(target, fn) {
    const lockPath = path.join(path.dirname(target), `.${path.basename(target)}.lock`);
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
        try {
            const handle = await fs.open(lockPath, 'wx', 0o600);
            await handle.close();
            break;
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
            const stats = await fs.stat(lockPath).catch(() => null);
            if (stats && Date.now() - stats.mtimeMs > LOCK_STALE_MS) {
                await fs.unlink(lockPath).catch(() => { });
                continue;
            }
            if (Date.now() > deadline) {
                throw new PersistenceError(`Timed out waiting for another writer to finish with ${path.basename(target)}`, PersistenceErrorCode.IO_ERROR);
            }
            await new Promise(resolve => setTimeout(resolve, 10 + Math.random() * 20));
        }
    }
    try {
        return await fn();
    }
    finally {
        await fs.unlink(lockPath).catch(() => { });
    }
}
/**
 * Filesystem-based persistence adapter
 * Stores sessions as JSON files in a directory structure
 */
export class FilesystemAdapter {
    basePath = '';
    initialized = false;
    config = null;
    async initialize(config) {
        if (this.initialized) {
            throw new PersistenceError('Adapter already initialized', PersistenceErrorCode.ALREADY_EXISTS);
        }
        this.config = config;
        // Validate and sanitize the base path
        const providedPath = config.options.path || '.creative-thinking';
        // Check for path traversal patterns before normalization
        if (providedPath.includes('..') || providedPath.includes('~')) {
            throw new PersistenceError('Invalid base path: Path traversal detected', PersistenceErrorCode.PERMISSION_DENIED);
        }
        // Resolve to absolute path and normalize
        // If path is relative, use home directory as base instead of cwd
        if (!path.isAbsolute(providedPath)) {
            // Use home directory as the base for relative paths
            this.basePath = path.resolve(os.homedir(), providedPath);
        }
        else {
            this.basePath = path.resolve(path.normalize(providedPath));
        }
        // Additional check after resolution
        if (!path.isAbsolute(this.basePath)) {
            throw new PersistenceError('Invalid base path: Must be an absolute path', PersistenceErrorCode.PERMISSION_DENIED);
        }
        // Prevent usage of root directory
        if (this.basePath === '/' ||
            (this.basePath.match(/^\/[^/]+$/) && !this.basePath.startsWith('/home'))) {
            throw new PersistenceError('Invalid base path: Cannot use root directory for persistence', PersistenceErrorCode.PERMISSION_DENIED);
        }
        // Create base directory if it doesn't exist
        try {
            await fs.mkdir(this.basePath, { recursive: true });
            await fs.mkdir(path.join(this.basePath, 'sessions'), { recursive: true });
            await fs.mkdir(path.join(this.basePath, 'metadata'), { recursive: true });
            await fs.mkdir(path.join(this.basePath, 'plans'), { recursive: true });
            this.initialized = true;
        }
        catch (error) {
            // Use enhanced error for better recovery guidance
            const enhancedError = ErrorFactory.fileIOError('initialize', this.basePath, error);
            throw new PersistenceError(enhancedError.message, PersistenceErrorCode.IO_ERROR, {
                ...enhancedError.toJSON(),
                originalError: error,
            });
        }
    }
    async save(sessionId, state, options) {
        this.ensureInitialized();
        const expected = options?.expectedVersion;
        if (expected === undefined) {
            return this.writeSession(sessionId, state);
        }
        const sessionPath = this.getSessionPath(sessionId);
        return withFileLock(sessionPath, async () => {
            const head = await this.readHead(sessionPath);
            const found = head?.version ?? null;
            if (!acceptsVersion(expected, found)) {
                throw versionConflict(sessionId, expected, found);
            }
            // A first save into an empty slot is refused when this very life of the
            // session was deleted: it is a step that was in flight at the delete.
            // A session started again under the id has a new incarnation and passes.
            if (head === null) {
                const incarnation = state.incarnation ?? LEGACY_INCARNATION;
                const markers = await this.readMarkers(sessionId);
                if (markers.some(m => m.incarnation === incarnation)) {
                    throw versionConflict(sessionId, expected, null);
                }
            }
            await this.writeSession(sessionId, {
                ...state,
                version: options?.newVersion ?? nextVersion(expected),
            });
        });
    }
    async getVersion(sessionId) {
        this.ensureInitialized();
        return this.readVersion(this.getSessionPath(sessionId));
    }
    /** The record's version: null with no file, 0 for a file from before versioning. */
    async readVersion(sessionPath) {
        return (await this.readHead(sessionPath))?.version ?? null;
    }
    /**
     * The record's version and incarnation, or null with no file. A file from
     * before either field existed reads as version 0, `LEGACY_INCARNATION`.
     */
    async readHead(sessionPath) {
        let raw;
        try {
            raw = await fs.readFile(sessionPath, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return null;
            throw new PersistenceError(`Failed to read session version: ${String(error)}`, PersistenceErrorCode.IO_ERROR, error);
        }
        try {
            const parsed = JSON.parse(raw);
            const { version, incarnation } = parsed.data ?? {};
            return {
                version: typeof version === 'number' ? version : 0,
                incarnation: typeof incarnation === 'number' ? incarnation : LEGACY_INCARNATION,
            };
        }
        catch (error) {
            throw new PersistenceError(`Session file is not valid JSON: ${path.basename(sessionPath)}`, PersistenceErrorCode.CORRUPTION, error);
        }
    }
    async writeSession(sessionId, state) {
        const sessionPath = this.getSessionPath(sessionId);
        const metadataPath = this.getMetadataPath(sessionId);
        // Keep track of temp files for cleanup
        let tempSessionPath = null;
        let tempMetadataPath = null;
        try {
            // Save full session state
            const sessionData = {
                version: '1.0.0',
                format: 'json',
                compressed: false,
                encrypted: false,
                data: state,
            };
            // Serialize and check size limit (10MB max)
            const serialized = JSON.stringify(sessionData, null, 2);
            const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
            if (Buffer.byteLength(serialized, 'utf8') > MAX_FILE_SIZE) {
                throw new PersistenceError(`Session data too large: exceeds ${MAX_FILE_SIZE} bytes limit`, PersistenceErrorCode.STORAGE_FULL);
            }
            // Atomic writes: write a temp file, then rename it over the target.
            // The temp file sits beside its target, because rename(2) cannot cross
            // filesystems: a temp file in os.tmpdir() fails with EXDEV whenever
            // PERSISTENCE_PATH is on another device (a mounted volume, a network
            // share). Dot-prefixed and .tmp-suffixed so no reader takes it for data.
            tempSessionPath = tempPathBeside(sessionPath);
            tempMetadataPath = tempPathBeside(metadataPath);
            // Write session data atomically with restrictive permissions (0600)
            await fs.writeFile(tempSessionPath, serialized, {
                encoding: 'utf8',
                mode: 0o600, // Owner read/write only
            });
            await fs.rename(tempSessionPath, sessionPath);
            tempSessionPath = null; // Mark as successfully moved
            // Save metadata for fast listing
            const metadata = this.extractMetadata(state);
            const metadataJson = JSON.stringify(metadata, null, 2);
            // Write metadata atomically with restrictive permissions
            await fs.writeFile(tempMetadataPath, metadataJson, {
                encoding: 'utf8',
                mode: 0o600, // Owner read/write only
            });
            await fs.rename(tempMetadataPath, metadataPath);
            tempMetadataPath = null; // Mark as successfully moved
        }
        catch (error) {
            // Clean up any temporary files that may have been created
            if (tempSessionPath) {
                await fs.unlink(tempSessionPath).catch(() => { });
            }
            if (tempMetadataPath) {
                await fs.unlink(tempMetadataPath).catch(() => { });
            }
            // Re-throw PersistenceError as-is to preserve specific error messages
            if (error instanceof PersistenceError) {
                throw error;
            }
            // Use enhanced error for better recovery guidance
            const enhancedError = ErrorFactory.fileIOError('save', sessionPath, error);
            throw new PersistenceError(enhancedError.message, PersistenceErrorCode.IO_ERROR, {
                ...enhancedError.toJSON(),
                originalError: error,
            });
        }
    }
    async load(sessionId) {
        this.ensureInitialized();
        const sessionPath = this.getSessionPath(sessionId);
        try {
            const data = await fs.readFile(sessionPath, 'utf8');
            const parsed = JSON.parse(data);
            // Version checking for future migrations
            if (parsed.version !== '1.0.0') {
                console.warn(`Loading session with version ${parsed.version}, current version is 1.0.0`);
            }
            return parsed.data;
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                return null;
            }
            // Use enhanced error for better recovery guidance
            const enhancedError = ErrorFactory.fileIOError('load', sessionPath, error);
            throw new PersistenceError(enhancedError.message, PersistenceErrorCode.IO_ERROR, {
                ...enhancedError.toJSON(),
                originalError: error,
            });
        }
    }
    async delete(sessionId) {
        this.ensureInitialized();
        // Under the same lock as a versioned save, so a delete cannot land between
        // a save's version check and its rename and be undone by it. The marker
        // is written under the same lock, so a first save either lands before the
        // delete (and is deleted with it) or sees the marker.
        const sessionPath = this.getSessionPath(sessionId);
        return withFileLock(sessionPath, async () => {
            const head = await this.readHead(sessionPath).catch(() => null);
            const removed = await this.deleteFiles(sessionId);
            if (head) {
                const now = Date.now();
                const kept = (await this.readMarkers(sessionId)).filter(m => now - m.deletedAt < DELETION_MARKER_KEEP_MS && m.incarnation !== head.incarnation);
                await this.writeMarkers(sessionId, [
                    ...kept,
                    { incarnation: head.incarnation, deletedAt: now },
                ]);
            }
            return removed;
        });
    }
    /** Deletion markers for one id, oldest first; none when the file is missing or unreadable. */
    async readMarkers(sessionId) {
        try {
            const parsed = JSON.parse(await fs.readFile(this.getMarkerPath(sessionId), 'utf8'));
            if (!Array.isArray(parsed.markers))
                return [];
            return parsed.markers.filter((m) => typeof m?.incarnation === 'number' &&
                typeof m?.deletedAt === 'number');
        }
        catch {
            return [];
        }
    }
    /** Replace one id's markers; an empty list removes the file. */
    async writeMarkers(sessionId, markers) {
        const markerPath = this.getMarkerPath(sessionId);
        if (markers.length === 0) {
            await fs.unlink(markerPath).catch(() => { });
            return;
        }
        await fs.mkdir(path.dirname(markerPath), { recursive: true });
        const tempPath = tempPathBeside(markerPath);
        try {
            await fs.writeFile(tempPath, JSON.stringify({ markers }), { encoding: 'utf8', mode: 0o600 });
            await fs.rename(tempPath, markerPath);
        }
        catch (error) {
            await fs.unlink(tempPath).catch(() => { });
            throw new PersistenceError(`Failed to record the deletion of session ${sessionId}: ${String(error)}`, PersistenceErrorCode.IO_ERROR, error);
        }
    }
    /** Drop markers older than `DELETION_MARKER_KEEP_MS` across every id. */
    async pruneMarkers() {
        const dir = path.join(this.basePath, 'deleted');
        let files;
        try {
            files = await fs.readdir(dir);
        }
        catch {
            return;
        }
        const now = Date.now();
        for (const file of files) {
            if (!file.endsWith('.json') || file.startsWith('.'))
                continue;
            const sessionId = file.slice(0, -'.json'.length);
            try {
                const sessionPath = this.getSessionPath(sessionId);
                await withFileLock(sessionPath, async () => {
                    const markers = await this.readMarkers(sessionId);
                    const kept = markers.filter(m => now - m.deletedAt < DELETION_MARKER_KEEP_MS);
                    if (kept.length !== markers.length)
                        await this.writeMarkers(sessionId, kept);
                });
            }
            catch {
                // A name that is not a valid id, or a busy lock: try again next sweep.
            }
        }
    }
    async deleteFiles(sessionId) {
        const sessionPath = this.getSessionPath(sessionId);
        const metadataPath = this.getMetadataPath(sessionId);
        // Both files, whatever happened to the other. A sweep cut off between the
        // two unlinks used to leave a metadata file with no session behind it, and
        // returning on the session's ENOENT meant no later sweep ever reclaimed it:
        // hidden from `list` (the load fails and the entry is dropped), permanent.
        let removed = false;
        try {
            await fs.unlink(sessionPath);
            removed = true;
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                throw new PersistenceError(`Failed to delete session ${sessionId}: ${String(error)}`, PersistenceErrorCode.IO_ERROR, error);
            }
        }
        try {
            await fs.unlink(metadataPath);
            removed = true;
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                throw new PersistenceError(`Failed to delete session metadata ${sessionId}: ${String(error)}`, PersistenceErrorCode.IO_ERROR, error);
            }
        }
        return removed;
    }
    async exists(sessionId) {
        this.ensureInitialized();
        const sessionPath = this.getSessionPath(sessionId);
        try {
            await fs.access(sessionPath);
            return true;
        }
        catch {
            return false;
        }
    }
    async list(options) {
        this.ensureInitialized();
        const metadataDir = path.join(this.basePath, 'metadata');
        try {
            const files = await fs.readdir(metadataDir);
            const metadataPromises = files
                .filter(file => file.endsWith('.json'))
                .map(async (file) => {
                const content = await fs.readFile(path.join(metadataDir, file), 'utf8');
                const metadata = JSON.parse(content);
                // Convert date strings back to Date objects
                if (metadata.createdAt)
                    metadata.createdAt = new Date(metadata.createdAt);
                if (metadata.updatedAt)
                    metadata.updatedAt = new Date(metadata.updatedAt);
                if (metadata.completedAt)
                    metadata.completedAt = new Date(metadata.completedAt);
                return metadata;
            });
            let metadata = await Promise.all(metadataPromises);
            // Apply filters
            if (options?.filter) {
                metadata = this.applyFilters(metadata, options.filter);
            }
            // Apply sorting
            if (options?.sortBy) {
                metadata = this.applySorting(metadata, options.sortBy, options.sortOrder);
            }
            // Apply pagination
            if (options?.offset !== undefined || options?.limit !== undefined) {
                const offset = options.offset || 0;
                const limit = options.limit || metadata.length;
                metadata = metadata.slice(offset, offset + limit);
            }
            return metadata;
        }
        catch (error) {
            throw new PersistenceError(`Failed to list sessions: ${String(error)}`, PersistenceErrorCode.IO_ERROR, error);
        }
    }
    async search(query) {
        this.ensureInitialized();
        // For filesystem adapter, we need to load each session to search
        // This is inefficient but works for small to medium datasets
        const allMetadata = await this.list();
        const results = [];
        for (const metadata of allMetadata) {
            const session = await this.load(metadata.id);
            if (!session)
                continue;
            let matches = false;
            // Search in different fields
            if (query.text) {
                const searchText = query.text.toLowerCase();
                const searchableContent = [
                    session.problem,
                    ...session.history.map(h => JSON.stringify(historyInput(h))),
                    ...session.insights,
                ]
                    .join(' ')
                    .toLowerCase();
                matches = searchableContent.includes(searchText);
            }
            if (query.problem && session.problem.toLowerCase().includes(query.problem.toLowerCase())) {
                matches = query.matchAll ? matches : true;
            }
            if (matches) {
                results.push(metadata);
            }
        }
        return results;
    }
    async saveBatch(sessions) {
        const promises = Array.from(sessions.entries()).map(([id, state]) => this.save(id, state));
        await Promise.all(promises);
    }
    /**
     * Remove sessions without leaving deletion markers. Its one caller is the
     * retention sweep, which removes sessions nobody has touched for days;
     * markers are for a delete a user asked for, where a step may be in flight.
     */
    async deleteBatch(sessionIds) {
        const results = await Promise.all(sessionIds.map(id => withFileLock(this.getSessionPath(id), () => this.deleteFiles(id))));
        return results.filter(Boolean).length;
    }
    async export(sessionId, format) {
        this.ensureInitialized();
        const session = await this.load(sessionId);
        if (!session) {
            throw new PersistenceError(`Session ${sessionId} not found`, PersistenceErrorCode.NOT_FOUND);
        }
        try {
            // Use the new export factory
            const result = await ExportFactory.export(session, format);
            // Convert string content to Buffer if needed
            if (typeof result.content === 'string') {
                return Buffer.from(result.content);
            }
            return result.content;
        }
        catch (error) {
            throw new PersistenceError(`Export failed: ${error instanceof Error ? error.message : String(error)}`, PersistenceErrorCode.EXPORT_FAILED);
        }
    }
    async import(data, format) {
        this.ensureInitialized();
        let session;
        try {
            switch (format) {
                case 'json':
                    session = JSON.parse(data.toString());
                    break;
                default:
                    throw new PersistenceError(`Import not supported for format: ${format}`, PersistenceErrorCode.INVALID_FORMAT);
            }
            // Generate new ID for imported session
            session.id = `session_${randomUUID()}`;
            await this.save(session.id, session);
            return session.id;
        }
        catch (error) {
            throw new PersistenceError(`Failed to import session: ${String(error)}`, PersistenceErrorCode.INVALID_FORMAT, error);
        }
    }
    async getStats() {
        this.ensureInitialized();
        const sessionsDir = path.join(this.basePath, 'sessions');
        const files = await fs.readdir(sessionsDir);
        let totalSize = 0;
        let oldestTime;
        let newestTime;
        const sessionFiles = files.filter(file => file.endsWith('.json')); // skip in-flight temp files
        for (const file of sessionFiles) {
            const filePath = path.join(sessionsDir, file);
            const stats = await fs.stat(filePath);
            totalSize += stats.size;
            const mtime = stats.mtime.getTime();
            if (!oldestTime || mtime < oldestTime)
                oldestTime = mtime;
            if (!newestTime || mtime > newestTime)
                newestTime = mtime;
        }
        return {
            totalSessions: sessionFiles.length,
            totalSize,
            oldestSession: oldestTime ? new Date(oldestTime) : undefined,
            newestSession: newestTime ? new Date(newestTime) : undefined,
        };
    }
    async cleanup(olderThan) {
        this.ensureInitialized();
        const metadata = await this.list();
        const toDelete = metadata.filter(m => m.updatedAt < olderThan).map(m => m.id);
        const sessions = await this.deleteBatch(toDelete);
        // Plans: an mtime scan, not a metadata sidecar. A plan is written once, so
        // its mtime is its creation time; every file already on disk from before
        // plans went through the adapter is covered with no migration; and there
        // is no second file to keep consistent. A `cp` or restore resets mtime and
        // postpones deletion, which SOCKETES.md says.
        const plansDir = path.join(this.basePath, 'plans');
        let plans = 0;
        let files = [];
        try {
            files = await fs.readdir(plansDir);
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                await this.pruneMarkers();
                return sessions;
            }
            throw error;
        }
        for (const file of files) {
            if (!file.endsWith('.json'))
                continue;
            const full = path.join(plansDir, file);
            try {
                const stat = await fs.stat(full);
                if (stat.mtime < olderThan) {
                    await fs.unlink(full);
                    plans++;
                }
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
        }
        await this.pruneMarkers();
        return sessions + plans;
    }
    async savePlan(planId, plan) {
        this.ensureInitialized();
        const planPath = this.getPlanPath(planId);
        // Bare JSON, no {version, format, data} envelope: that is what the old
        // synchronous store wrote, so files from before and after this change are
        // one format and need no version sniffing. Same atomic write and 0600 mode
        // as sessions: the plan carries the caller's problem statement. The temp
        // file sits beside the target so the rename never crosses filesystems.
        const tempPath = tempPathBeside(planPath);
        try {
            await fs.writeFile(tempPath, JSON.stringify(plan), { encoding: 'utf8', mode: 0o600 });
            await fs.rename(tempPath, planPath);
        }
        catch (error) {
            await fs.unlink(tempPath).catch(() => { });
            const enhancedError = ErrorFactory.fileIOError('savePlan', planPath, error);
            throw new PersistenceError(enhancedError.message, PersistenceErrorCode.IO_ERROR, {
                ...enhancedError.toJSON(),
                originalError: error,
            });
        }
    }
    async loadPlan(planId) {
        this.ensureInitialized();
        const planPath = this.getPlanPath(planId);
        try {
            const content = await fs.readFile(planPath, 'utf8');
            return JSON.parse(content);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return null;
            const enhancedError = ErrorFactory.fileIOError('loadPlan', planPath, error);
            throw new PersistenceError(enhancedError.message, PersistenceErrorCode.IO_ERROR, {
                ...enhancedError.toJSON(),
                originalError: error,
            });
        }
    }
    async deletePlan(planId) {
        this.ensureInitialized();
        const planPath = this.getPlanPath(planId);
        try {
            await fs.unlink(planPath);
            return true;
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return false;
            throw new PersistenceError(`Failed to delete plan ${planId}: ${String(error)}`, PersistenceErrorCode.IO_ERROR, error);
        }
    }
    // eslint-disable-next-line @typescript-eslint/require-await
    async close() {
        // No resources to clean up for filesystem adapter
        this.initialized = false;
    }
    // Private helper methods
    ensureInitialized() {
        if (!this.initialized) {
            throw new PersistenceError('Adapter not initialized', PersistenceErrorCode.INVALID_FORMAT);
        }
    }
    validateSessionId(sessionId) {
        // Allow only alphanumeric, underscore, and hyphen
        const validIdPattern = /^[a-zA-Z0-9_-]+$/;
        if (!sessionId || !validIdPattern.test(sessionId)) {
            throw new PersistenceError('Invalid session ID: Must contain only alphanumeric characters, underscores, and hyphens', PersistenceErrorCode.INVALID_FORMAT);
        }
        if (sessionId.length > 255) {
            throw new PersistenceError('Invalid session ID: Too long (max 255 characters)', PersistenceErrorCode.INVALID_FORMAT);
        }
    }
    getSessionPath(sessionId) {
        this.validateSessionId(sessionId);
        const safePath = path.join(this.basePath, 'sessions', `${sessionId}.json`);
        // Double-check the resulting path is within basePath
        const resolvedPath = path.resolve(safePath);
        if (!resolvedPath.startsWith(this.basePath)) {
            throw new PersistenceError('Invalid session path: Path traversal detected', PersistenceErrorCode.PERMISSION_DENIED);
        }
        return resolvedPath;
    }
    getPlanPath(planId) {
        // The session id rule is a superset of the plan id charset, and the
        // containment check below is defence in depth: the regex in
        // core/session/planStore.ts is what decides which ids may name a file.
        this.validateSessionId(planId);
        const safePath = path.join(this.basePath, 'plans', `${planId}.json`);
        const resolvedPath = path.resolve(safePath);
        if (!resolvedPath.startsWith(this.basePath)) {
            throw new PersistenceError('Invalid plan path: Path traversal detected', PersistenceErrorCode.PERMISSION_DENIED);
        }
        return resolvedPath;
    }
    getMarkerPath(sessionId) {
        this.validateSessionId(sessionId);
        return path.join(this.basePath, 'deleted', `${sessionId}.json`);
    }
    getMetadataPath(sessionId) {
        this.validateSessionId(sessionId);
        const safePath = path.join(this.basePath, 'metadata', `${sessionId}.json`);
        // Double-check the resulting path is within basePath
        const resolvedPath = path.resolve(safePath);
        if (!resolvedPath.startsWith(this.basePath)) {
            throw new PersistenceError('Invalid metadata path: Path traversal detected', PersistenceErrorCode.PERMISSION_DENIED);
        }
        return resolvedPath;
    }
    extractMetadata(state) {
        const now = new Date();
        const status = state.endTime ? 'completed' : 'active';
        return {
            id: state.id,
            name: state.name,
            problem: state.problem,
            technique: state.technique,
            createdAt: state.startTime ? new Date(state.startTime) : now,
            updatedAt: now,
            completedAt: state.endTime ? new Date(state.endTime) : undefined,
            status,
            stepsCompleted: state.currentStep,
            totalSteps: state.totalSteps,
            tags: state.tags || [],
            insights: state.insights.length,
            branches: Object.keys(state.branches).length,
            metrics: state.metrics,
        };
    }
    applyFilters(metadata, filter) {
        return metadata.filter(m => {
            if (filter?.technique && m.technique !== filter.technique)
                return false;
            if (filter?.status && m.status !== filter.status)
                return false;
            if (filter?.tags && filter.tags.length > 0) {
                const hasAllTags = filter.tags.every(tag => m.tags.includes(tag));
                if (!hasAllTags)
                    return false;
            }
            if (filter?.dateRange) {
                if (m.updatedAt < filter.dateRange.start || m.updatedAt > filter.dateRange.end) {
                    return false;
                }
            }
            return true;
        });
    }
    applySorting(metadata, sortBy, sortOrder = 'desc') {
        const sorted = [...metadata].sort((a, b) => {
            let comparison = 0;
            switch (sortBy) {
                case 'created':
                    comparison = a.createdAt.getTime() - b.createdAt.getTime();
                    break;
                case 'updated':
                    comparison = a.updatedAt.getTime() - b.updatedAt.getTime();
                    break;
                case 'name':
                    comparison = (a.name || '').localeCompare(b.name || '');
                    break;
                case 'technique':
                    comparison = a.technique.localeCompare(b.technique);
                    break;
            }
            return sortOrder === 'asc' ? comparison : -comparison;
        });
        return sorted;
    }
}
//# sourceMappingURL=filesystem-adapter.js.map