/**
 * Enhanced Error System with Recovery Patterns
 * Provides detailed error information with recovery suggestions
 */
import { type LateralTechnique } from '../types/index.js';
/**
 * Error severity levels
 */
export type ErrorSeverity = 'low' | 'medium' | 'high' | 'critical';
/**
 * Error categories for classification
 */
export type ErrorCategory = 'workflow' | 'validation' | 'state' | 'system' | 'permission' | 'configuration' | 'technique';
/**
 * Enhanced error interface with recovery information
 */
export interface EnhancedError {
    /**
     * Unique error code for identification
     */
    code: string;
    /**
     * Human-readable error message
     */
    message: string;
    /**
     * Error category for classification
     */
    category: ErrorCategory;
    /**
     * Severity level
     */
    severity: ErrorSeverity;
    /**
     * Recovery suggestions in order of preference
     */
    recovery: string[];
    /**
     * Additional context about the error
     */
    context?: Record<string, unknown>;
    /**
     * Link to documentation
     */
    documentation?: string;
    /**
     * Whether this error can be automatically retried
     */
    retryable?: boolean;
    /**
     * Suggested retry delay in milliseconds
     */
    retryDelayMs?: number;
    /**
     * Original error if this wraps another error
     */
    cause?: Error;
}
/**
 * Base class for enhanced errors
 */
export declare class CreativeThinkingError extends Error implements EnhancedError {
    code: string;
    category: ErrorCategory;
    severity: ErrorSeverity;
    recovery: string[];
    context?: Record<string, unknown>;
    documentation?: string;
    retryable?: boolean;
    retryDelayMs?: number;
    cause?: Error;
    timestamp: number;
    constructor(config: EnhancedError);
    /**
     * Convert to JSON for serialization
     */
    toJSON(): EnhancedError & {
        timestamp: number;
    };
    /**
     * Get formatted error for LLM consumption
     */
    getLLMFormat(): string;
}
/**
 * Workflow-related errors
 */
export declare class WorkflowError extends CreativeThinkingError {
    constructor(code: string, message: string, recovery: string[], context?: Record<string, unknown>);
}
/**
 * Validation-related errors
 */
export declare class ValidationError extends CreativeThinkingError {
    constructor(code: string, message: string, recovery: string[], context?: Record<string, unknown>);
}
/**
 * State-related errors
 */
export declare class StateError extends CreativeThinkingError {
    constructor(code: string, message: string, recovery: string[], context?: Record<string, unknown>);
}
/**
 * System-related errors
 */
export declare class SystemError extends CreativeThinkingError {
    constructor(code: string, message: string, recovery: string[], context?: Record<string, unknown>, retryable?: boolean);
}
/**
 * Error codes for consistent identification
 */
export declare const ErrorCodes: {
    readonly INVALID_INPUT: "E101";
    readonly MISSING_PARAMETER: "E102";
    readonly INVALID_TYPE: "E103";
    readonly OUT_OF_RANGE: "E104";
    readonly WRONG_TOOL_ORDER: "E201";
    readonly PLAN_NOT_FOUND: "E202";
    readonly WORKFLOW_SKIP: "E203";
    readonly TECHNIQUE_MISMATCH: "E204";
    readonly MISSING_PLAN: "E205";
    readonly INVALID_STEP: "E206";
    readonly DISCOVERY_SKIPPED: "E207";
    readonly PLANNING_SKIPPED: "E208";
    readonly UNAUTHORIZED_TECHNIQUE: "E209";
    readonly WORKFLOW_BYPASS_ATTEMPT: "E210";
    readonly STEP_OUT_OF_ORDER: "E211";
    readonly SESSION_NOT_FOUND: "E301";
    readonly SESSION_EXPIRED: "E302";
    readonly INVALID_STATE: "E303";
    readonly FILE_IO_ERROR: "E401";
    readonly MEMORY_ERROR: "E402";
    readonly PERMISSION_ERROR: "E403";
    readonly NETWORK_ERROR: "E404";
    readonly ACCESS_DENIED: "E501";
    readonly RATE_LIMIT_EXCEEDED: "E502";
    readonly MISSING_CONFIG: "E601";
    readonly INVALID_CONFIG: "E602";
    readonly TECHNIQUE_EXECUTION_FAILED: "E701";
    readonly TECHNIQUE_DEPENDENCY_MISSING: "E702";
    readonly TECHNIQUE_NOT_FOUND: "E703";
    readonly TECHNIQUE_MISCONFIGURED: "E704";
};
/**
 * Factory for creating common errors
 */
export declare class ErrorFactory {
    /**
     * Create a session not found error
     */
    static sessionNotFound(sessionId: string): StateError;
    /**
     * Create a plan not found error
     */
    static planNotFound(planId: string): StateError;
    /**
     * Create a wrong tool order error
     */
    static wrongToolOrder(currentTool: string, expectedTools: string[]): WorkflowError;
    /**
     * Create a technique mismatch error
     */
    static techniqueMismatch(planTechnique: LateralTechnique, requestedTechnique: LateralTechnique, planId: string): WorkflowError;
    /**
     * Create an invalid input error
     */
    static invalidInput(parameter: string, expectedType: string, actualValue: unknown): ValidationError;
    /**
     * Create a missing parameter error
     */
    static missingParameter(parameter: string, tool: string): ValidationError;
    /**
     * Create a file I/O error
     */
    static fileIOError(operation: string, path: string, originalError?: Error): SystemError;
    /**
     * Create a memory error
     */
    static memoryError(operation: string, memoryUsageMB?: number): SystemError;
    /**
     * Create a missing field error
     */
    static missingField(fieldName: string): ValidationError;
    /**
     * Create an invalid field type error
     */
    static invalidFieldType(fieldName: string, expectedType: string, actualType: string): ValidationError;
    /**
     * Create an invalid technique error
     */
    static invalidTechnique(technique: string): ValidationError;
    /**
     * Create a workflow order error
     */
    static workflowOrder(currentTool: string, expectedTool: string): WorkflowError;
    /**
     * Create a missing workflow step error
     */
    static missingWorkflowStep(missingStep: string): WorkflowError;
    /**
     * Create a workflow skip detected error
     */
    static workflowSkipDetected(): WorkflowError;
    /**
     * Create a discovery skipped error
     */
    static discoverySkipped(): WorkflowError;
    /**
     * Create a planning skipped error
     */
    static planningSkipped(): WorkflowError;
    /**
     * Create an unauthorized technique error
     */
    static unauthorizedTechnique(technique: string, recommendedTechniques: string[]): WorkflowError;
    /**
     * Create a workflow bypass attempt error
     */
    static workflowBypassAttempt(attemptType: string): WorkflowError;
    /**
     * Strict step order (#298): an earlier step of this technique, in this run,
     * was never recorded. Nothing from the refused call is recorded; the
     * recovery names the missing step in both accepted numbering conventions
     * and carries that step's own prompt, as the advisory redirect does.
     */
    static stepOutOfOrder(technique: string, refusedStep: number, missingStep: number, localForm: string, planForm: string, guidance: string): WorkflowError;
    /**
     * Strict step order (#298): the step would execute under one numbering
     * convention and be counted under another. Refused rather than recorded,
     * because a hole refusal alone would then reject the next step for a step
     * the caller did send (#404).
     */
    static numberingRefused(technique: string, step: number, description: string, localForm: string, planForm: string): WorkflowError;
    /**
     * Strict step order (#298): the step carries a random_entry stimulus or po
     * provocation the plan never assigned. Advisory mode records it and flags
     * `stimulus.mismatch` afterwards; a controlled retest showed a deliberately
     * wrong stimulus accepted, persisted to history and flagged only then.
     */
    static stimulusRefused(technique: string, step: number, field: string, sent: string, assigned: string[]): WorkflowError;
    /**
     * Strict order (v3.2.0): a step a technique cannot work without is missing
     * the structured field its gate reads (the steelman named holder at step 3,
     * the decision-changing findings at step 6). Advisory mode records the step
     * and attaches the same message as a fields.<technique>.step<N> finding.
     */
    static requiredFieldRefused(technique: string, step: number, field: string, message: string): WorkflowError;
    /**
     * Create a session expired error
     */
    static sessionExpired(sessionId: string, expiryMinutes: number): StateError;
    /**
     * Create an invalid step error
     */
    static invalidStep(requestedStep: number, maxSteps: number): StateError;
    /**
     * `session delete` without `confirm: true`. Nothing was deleted; the flag
     * was documented as required long before it was read.
     */
    static deleteNotConfirmed(sessionId: string): ValidationError;
    /**
     * Create a file access error
     */
    static fileAccessError(filePath: string, reason: string): SystemError;
    /**
     * Create a memory limit exceeded error
     */
    static memoryLimitExceeded(usagePercent: number): SystemError;
    /**
     * Create a persistence error
     */
    static persistenceError(operation: string, reason: string): SystemError;
    /**
     * Create an access denied error
     */
    static accessDenied(resource: string): CreativeThinkingError;
    /**
     * Create a rate limit exceeded error
     */
    static rateLimitExceeded(retryAfterSeconds: number): CreativeThinkingError;
    /**
     * Create a missing configuration error
     */
    static missingConfiguration(configKey: string): CreativeThinkingError;
    /**
     * Create an invalid configuration error
     */
    static invalidConfiguration(configKey: string, value: string, expectedFormat: string): CreativeThinkingError;
    /**
     * Create a technique execution failed error
     */
    static techniqueExecutionFailed(technique: string, reason: string): CreativeThinkingError;
    /**
     * Create a technique dependency missing error
     */
    static techniqueDependencyMissing(technique: string, dependency: string): CreativeThinkingError;
}
/**
 * Error recovery helper
 */
export declare class ErrorRecovery {
    /**
     * Check if an error is recoverable
     */
    static isRecoverable(error: Error): boolean;
    /**
     * Check if an error is retryable
     */
    static isRetryable(error: Error): boolean;
    /**
     * Get retry delay for an error
     */
    static getRetryDelay(error: Error, attemptNumber: number): number;
    /**
     * Execute with retry
     */
    static executeWithRetry<T>(operation: () => Promise<T>, maxAttempts?: number, onRetry?: (error: Error, attempt: number) => void): Promise<T>;
}
//# sourceMappingURL=enhanced-errors.d.ts.map