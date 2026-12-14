/**
 * What a response says when its auto-save did not go through.
 *
 * One place for the three outcomes, shared by the veto path and the success
 * path of `executeThinkingStep`, which used to spell the first two out twice.
 */
import type { SessionManager } from '../../core/SessionManager.js';
export declare function autoSaveFailureFields(error: unknown, sessionManager: SessionManager, sessionId: string): Record<string, unknown>;
//# sourceMappingURL=autoSaveFailure.d.ts.map