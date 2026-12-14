/**
 * Core types and interfaces for session persistence
 */
import { randomInt } from 'node:crypto';
/**
 * The step data of a persisted entry, whichever shape the file holds. A flat
 * entry always carries `technique` at the top level and the old wrapper never
 * did; keying on a field named `input` would misread a flat entry whose
 * caller sent a field of that name (the execute schema admits unknown
 * fields, and every one lands on the entry). The flat entry's `step` (the
 * file's own index) is dropped: a reloaded entry then has the same keys as a
 * fresh one.
 */
export function historyInput(entry) {
    if ('technique' in entry) {
        const { step: _fileIndex, ...data } = entry;
        return data;
    }
    return entry.input;
}
/**
 * Error codes for persistence operations
 */
export var PersistenceErrorCode;
(function (PersistenceErrorCode) {
    PersistenceErrorCode["NOT_FOUND"] = "NOT_FOUND";
    PersistenceErrorCode["ALREADY_EXISTS"] = "ALREADY_EXISTS";
    PersistenceErrorCode["INVALID_FORMAT"] = "INVALID_FORMAT";
    PersistenceErrorCode["STORAGE_FULL"] = "STORAGE_FULL";
    PersistenceErrorCode["PERMISSION_DENIED"] = "PERMISSION_DENIED";
    PersistenceErrorCode["CORRUPTION"] = "CORRUPTION";
    PersistenceErrorCode["IO_ERROR"] = "IO_ERROR";
    PersistenceErrorCode["EXPORT_FAILED"] = "EXPORT_FAILED";
    /** A versioned save named a version the store no longer holds. */
    PersistenceErrorCode["CONFLICT"] = "CONFLICT";
})(PersistenceErrorCode || (PersistenceErrorCode = {}));
/**
 * Custom error class for persistence operations
 */
export class PersistenceError extends Error {
    code;
    details;
    constructor(message, code, details) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = 'PersistenceError';
    }
}
/**
 * `persistedVersion` of an in-memory copy whose save lost a race. Every later
 * save from that copy is refused without touching the store: other steps may
 * still hold the copy, and its content may already have been merged into the
 * stored record by a resend, so a "first save" from it after a delete would
 * bring deleted steps back. Found by TLC on SessionStoreImpl.tla.
 */
export const STALE_COPY = -1;
/** The incarnation of a record written before incarnations existed. */
export const LEGACY_INCARNATION = 0;
/** A new session's incarnation: random, so two lives of one id never share it. */
export function newIncarnation() {
    return randomInt(1, 2 ** 40);
}
/**
 * How long a deletion marker is kept. It only has to outlive every copy of
 * the session that could still try a first save: steps in flight (seconds)
 * and copies cached in server memory (SESSION_TTL, 24 hours by default).
 * Seven days leaves room for a longer SESSION_TTL. Markers older than this
 * are pruned when a session is deleted and by the retention sweep.
 */
export const DELETION_MARKER_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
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
export function nextVersion(expected) {
    return expected === 0 ? randomInt(1, 2 ** 40) : expected + 1;
}
/** The store refused a save because another writer got there first. */
export function versionConflict(sessionId, expected, found) {
    return new PersistenceError(found === null
        ? `Session ${sessionId} was deleted after this copy was read`
        : `Session ${sessionId} is at version ${found}, this copy was read at ${expected}`, PersistenceErrorCode.CONFLICT, { sessionId, expectedVersion: expected, storedVersion: found });
}
export function isVersionConflict(error) {
    return error instanceof PersistenceError && error.code === PersistenceErrorCode.CONFLICT;
}
/** Whether a store holding `found` (null for no record) accepts a write read at `expected`. */
export function acceptsVersion(expected, found) {
    return expected === 0 ? found === null || found === 0 : found === expected;
}
//# sourceMappingURL=types.js.map