/**
 * What a response says when its auto-save did not go through.
 *
 * One place for the three outcomes, shared by the veto path and the success
 * path of `executeThinkingStep`, which used to spell the first two out twice.
 */

import type { SessionManager } from '../../core/SessionManager.js';
import { ErrorCode, PersistenceError } from '../../errors/types.js';
import { isVersionConflict } from '../../persistence/types.js';

export function autoSaveFailureFields(
  error: unknown,
  sessionManager: SessionManager,
  sessionId: string
): Record<string, unknown> {
  if (error instanceof PersistenceError && error.code === ErrorCode.PERSISTENCE_NOT_AVAILABLE) {
    return {
      autoSaveStatus: 'disabled',
      autoSaveMessage: 'Persistence is not configured. Session data is stored in memory only.',
    };
  }
  if (isVersionConflict(error)) {
    // Another process saved this session, or deleted it, after this copy was
    // read. This copy holds a step the store does not, on top of a history the
    // store has moved past. Dropping it means the next call reads the store's
    // version, so resending the step applies it to the right history.
    sessionManager.forgetCachedSession(sessionId);
    return {
      autoSaveStatus: 'conflict',
      autoSaveError:
        'This step was not saved: the session changed in storage after it was read ' +
        '(another server saved or deleted it). Resend this step with the same sessionId; ' +
        'it will apply to the stored version.',
    };
  }
  return {
    autoSaveStatus: 'failed',
    autoSaveError: error instanceof Error ? error.message : 'Auto-save failed',
  };
}
