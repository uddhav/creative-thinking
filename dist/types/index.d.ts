/**
 * Core type definitions for the Creative Thinking MCP Server
 */
import type { PathMemory } from '../ergodicity/index.js';
import type { ErgodicityManager } from '../ergodicity/index.js';
import type { EarlyWarningState, EscapeProtocol } from '../ergodicity/earlyWarning/types.js';
import type { DomainAssessment, RiskDiscovery, ValidationResult } from '../core/RuinRiskDiscovery.js';
export type LateralTechnique = 'six_hats' | 'po' | 'random_entry' | 'scamper' | 'concept_extraction' | 'yes_and' | 'design_thinking' | 'triz' | 'neural_state' | 'temporal_work' | 'collective_intel' | 'disney_method' | 'nine_windows' | 'quantum_superposition' | 'temporal_creativity' | 'paradoxical_problem' | 'meta_learning' | 'biomimetic_path' | 'first_principles' | 'cultural_integration' | 'neuro_computational' | 'criteria_based_analysis' | 'linguistic_forensics' | 'competing_hypotheses' | 'reverse_benchmarking' | 'context_reframing' | 'perception_optimization' | 'anecdotal_signal' | 'cognitive_bias_audit' | 'latticework' | 'keeper_test' | 'steelman_red_team';
export declare const ALL_LATERAL_TECHNIQUES: readonly LateralTechnique[];
export type SixHatsColor = 'blue' | 'white' | 'red' | 'yellow' | 'black' | 'green' | 'purple';
export type ScamperAction = 'substitute' | 'combine' | 'adapt' | 'modify' | 'put_to_other_use' | 'eliminate' | 'reverse' | 'parameterize';
export type DesignThinkingStage = 'empathize' | 'define' | 'ideate' | 'prototype' | 'test';
export type DisneyRole = 'dreamer' | 'realist' | 'critic';
export type PossibilityLevel = 'impossible' | 'breakthrough-required' | 'difficult' | 'feasible';
export type ImpossibilityType = 'logical' | 'physical' | 'technical' | 'regulatory' | 'resource' | 'social';
export interface RealityAssessment {
    possibilityLevel: PossibilityLevel;
    impossibilityType?: ImpossibilityType;
    breakthroughsRequired?: string[];
    historicalPrecedents?: string[];
    confidenceLevel: number;
    mechanismExplanation?: string;
}
export interface SequentialThinkingSuggestion {
    complexityNote: string;
    suggestedApproach: {
        [key: string]: string;
    };
}
export interface NineWindowsCell {
    timeFrame: 'past' | 'present' | 'future';
    systemLevel: 'sub-system' | 'system' | 'super-system';
    content: string;
    pathDependencies?: string[];
    irreversible?: boolean;
}
export interface ScamperPathImpact {
    reversible: boolean;
    dependenciesCreated: string[];
    optionsClosed: string[];
    optionsOpened: string[];
    flexibilityRetention: number;
    commitmentLevel: 'low' | 'medium' | 'high' | 'irreversible';
    recoveryPath?: string;
}
export interface ScamperModificationHistory {
    action: ScamperAction;
    /**
     * The prior step's output text. No longer emitted: the caller wrote it,
     * history holds it, and the session export returns it whole. Optional so
     * sessions persisted before the field was dropped still load.
     */
    modification?: string;
    timestamp: string;
    impact: ScamperPathImpact;
    cumulativeFlexibility: number;
}
export interface SessionData {
    technique: LateralTechnique;
    problem: string;
    history: Array<ThinkingOperationData & {
        timestamp: string;
    }>;
    branches: Record<string, ThinkingOperationData[]>;
    insights: string[];
    startTime?: number;
    endTime?: number;
    lastActivityTime: number;
    planId?: string;
    totalSteps?: number;
    metrics?: {
        /** 0-1 coverage of the outputs the technique asks for. See MetricsCollector. */
        outputCompleteness?: number;
        risksCaught?: number;
        antifragileFeatures?: number;
    };
    tags?: string[];
    name?: string;
    pathMemory?: PathMemory;
    /**
     * The stored record's version when this copy was loaded or last saved.
     * Absent on a session that has never touched the store, which saves as a
     * new record. Per-process bookkeeping, never written into the record.
     */
    persistedVersion?: number;
    /**
     * Which life of this session id this copy belongs to (see
     * `SessionState.incarnation`). Set on first save, or from the record on
     * load; written into the record.
     */
    incarnation?: number;
    /**
     * Per-process. Never persisted (the session file carries `pathMemory`, from
     * which load rebuilds the manager) and never exported. Its subsystems'
     * learning slots have no production writer: the escape protocols have no
     * caller and the option engine used per step is a fresh one (#416).
     */
    ergodicityManager?: ErgodicityManager;
    earlyWarningState?: EarlyWarningState;
    escapeRecommendation?: EscapeProtocol;
    riskDiscoveryData?: {
        domainAssessment?: DomainAssessment;
        risks?: RiskDiscovery;
        constraints?: string[];
        validations?: ValidationResult[];
    };
    riskEngagementMetrics?: {
        dismissalCount: number;
        averageConfidence: number;
        escalationLevel: number;
        lastSubstantiveEngagement?: string;
        discoveredRiskIndicators: string[];
        consecutiveLowConfidence: number;
        totalAssessments: number;
        problemDomain?: string;
    };
}
export interface ExecuteThinkingStepInput {
    /**
     * Server-computed: the step's position within its own technique, as opposed
     * to `currentStep`, which counts across the whole plan. Never sent by a
     * caller — `executeThinkingStep` derives it and records it on the history
     * entry so handlers can index their own step tables.
     */
    techniqueLocalStep?: number;
    planId: string;
    sessionId?: string;
    technique: LateralTechnique;
    /**
     * Always a string by the time the execution layer sees it, but callers may
     * omit it: the plan states the problem once at plan scope rather than
     * copying it into every graph node, so a caller running those nodes verbatim
     * sends none. `processLateralThinking` resolves it from `planId` before this
     * type is constructed — deliberately there rather than here, because making
     * the field optional on this interface propagates `string | undefined`
     * through ThinkingOperationData and every validator and orchestrator that
     * reads it, for a value that is guaranteed present downstream anyway.
     */
    problem: string;
    /**
     * Which convention `currentStep` uses. Default `'technique'`.
     *
     * Both are accepted, and without this the server infers it from `totalSteps`
     * — the only thing that can distinguish them, since for any technique after
     * the first the two ranges overlap. That inference is correct but implicit,
     * and it costs three paragraphs of tool description plus more in the
     * consuming skill. Declaring it removes the guess.
     */
    numbering?: 'technique' | 'plan';
    currentStep: number;
    totalSteps: number;
    output: string;
    nextStepNeeded: boolean;
    autoSave?: boolean;
    persona?: string;
    hatColor?: SixHatsColor;
    provocation?: string;
    principles?: string[];
    randomStimulus?: string;
    /** Draw the stimulus from the behavioural-economics catalogue. */
    roryMode?: boolean;
    connections?: string[];
    scamperAction?: ScamperAction;
    modificationHistory?: ScamperModificationHistory[];
    pathImpact?: ScamperPathImpact;
    alternativeSuggestions?: string[];
    successExample?: string;
    extractedConcepts?: string[];
    abstractedPatterns?: string[];
    applications?: string[];
    initialIdea?: string;
    additions?: string[];
    evaluations?: string[];
    synthesis?: string;
    designStage?: DesignThinkingStage;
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
    stepReversibility?: {
        level: 'high' | 'medium' | 'low';
        rationale: string;
    };
    appliedReversibility?: {
        prior: 'high' | 'medium' | 'low' | 'very_low';
        claimed: 'high' | 'medium' | 'low';
        applied: 'high' | 'medium' | 'low' | 'very_low';
        clamped: boolean;
    };
    verbosity?: 'minimal' | 'full';
    isRevision?: boolean;
    revisesStep?: number;
    branchFromStep?: number;
    branchId?: string;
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
    disneyRole?: DisneyRole;
    dreamerVision?: string[];
    realistPlan?: string[];
    criticRisks?: string[];
    nineWindowsMatrix?: NineWindowsCell[];
    currentCell?: {
        timeFrame: 'past' | 'present' | 'future';
        systemLevel: 'sub-system' | 'system' | 'super-system';
    };
    interdependencies?: string[];
    solutionStates?: string[];
    interferencePatterns?: {
        constructive?: string[];
        destructive?: string[];
        hybrid?: string[];
    };
    entanglements?: Array<{
        states: string[];
        dependency: string;
    }>;
    amplitudes?: Record<string, number>;
    measurementCriteria?: string[];
    chosenState?: string;
    preservedInsights?: string[];
    pathHistory?: Array<{
        decision: string;
        impact: string;
        constraintsCreated?: string[];
        optionsClosed?: string[];
    }>;
    decisionPatterns?: string[];
    currentConstraints?: string[];
    activeOptions?: string[];
    timelineProjections?: {
        bestCase?: string[];
        probableCase?: string[];
        worstCase?: string[];
        blackSwanScenarios?: string[];
        antifragileDesign?: string[];
    };
    delayOptions?: string[];
    accelerationOptions?: string[];
    parallelTimelines?: string[];
    lessonIntegration?: string[];
    strategyEvolution?: string;
    synthesisStrategy?: string;
    preservedOptions?: string[];
    patternRecognition?: string[];
    patterns?: string[];
    learningHistory?: string[];
    accumulatedLearning?: string[];
    strategyAdaptations?: string[];
    metaSynthesis?: string;
    realityAssessment?: RealityAssessment;
    ergodicityCheck?: {
        prompt: string;
        followUp?: string;
        guidance: string;
        ruinCheckRequired?: boolean;
    };
    ruinAssessment?: {
        required: boolean;
        prompt: string;
        survivalConstraints: string[];
    };
    /**
     * Completion tracking metadata
     * Tracks progress through planned workflow and identifies gaps
     */
    completionMetadata?: {
        overallProgress: number;
        totalPlannedSteps: number;
        completedSteps: number;
        techniqueStatuses: Array<{
            technique: LateralTechnique;
            completionPercentage: number;
            skippedSteps: number[];
        }>;
        skippedTechniques: LateralTechnique[];
        missedPerspectives: string[];
        completionWarnings: string[];
        minimumThresholdMet: boolean;
    };
    components?: string[];
    breakdown?: string[];
    fundamentalTruths?: string[];
    foundations?: string[];
    assumptions?: string[];
    challenges?: string[];
    reconstruction?: string;
    rebuilding?: string;
    solution?: string;
    immuneResponse?: string[];
    antibodies?: string[];
    mutations?: string[];
    selectionPressure?: string;
    symbioticRelationships?: string[];
    ecosystemBalance?: string;
    swarmBehavior?: string[];
    resiliencePatterns?: string[];
    redundancy?: string[];
    naturalSynthesis?: string;
    integratedSolution?: string;
    biologicalStrategies?: string[];
    neuralMappings?: string[];
    patternGenerations?: string[];
    interferenceAnalysis?: {
        constructive: string[];
        destructive: string[];
    };
    computationalModels?: string[];
    optimizationCycles?: number;
    convergenceMetrics?: {
        coherence?: number;
        novelty?: number;
        utility?: number;
    };
    finalSynthesis?: string;
    paradox?: string;
    contradictions?: string[];
    solutionA?: string;
    solutionB?: string;
    metaPath?: string;
    bridge?: string;
    validation?: string;
    pathContexts?: string[];
    resolutionVerified?: boolean;
}
export interface ThinkingOperationData {
    /**
     * Server-computed: the step's position within its own technique, as opposed
     * to `currentStep`, which counts across the whole plan. Handlers index their
     * own step tables, so this is the number they need.
     */
    techniqueLocalStep?: number;
    /**
     * Server-computed advisory findings recorded for this step, so persistence
     * and session export can audit what the server flagged (e.g. an assigned-
     * stimulus deviation) after the fact. Shape matches the response field.
     */
    advisoryFindings?: Array<{
        gate: string;
        technique: LateralTechnique;
        step: number;
        message: string;
        severity: 'advisory';
    }>;
    sessionId?: string;
    technique: LateralTechnique;
    problem: string;
    currentStep: number;
    totalSteps: number;
    output: string;
    nextStepNeeded: boolean;
    hatColor?: SixHatsColor;
    provocation?: string;
    principles?: string[];
    randomStimulus?: string;
    /** Draw the stimulus from the behavioural-economics catalogue. */
    roryMode?: boolean;
    connections?: string[];
    scamperAction?: ScamperAction;
    modificationHistory?: ScamperModificationHistory[];
    pathImpact?: ScamperPathImpact;
    alternativeSuggestions?: string[];
    successExample?: string;
    extractedConcepts?: string[];
    abstractedPatterns?: string[];
    applications?: string[];
    initialIdea?: string;
    additions?: string[];
    evaluations?: string[];
    synthesis?: string;
    designStage?: DesignThinkingStage;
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
    stepReversibility?: {
        level: 'high' | 'medium' | 'low';
        rationale: string;
    };
    appliedReversibility?: {
        prior: 'high' | 'medium' | 'low' | 'very_low';
        claimed: 'high' | 'medium' | 'low';
        applied: 'high' | 'medium' | 'low' | 'very_low';
        clamped: boolean;
    };
    verbosity?: 'minimal' | 'full';
    isRevision?: boolean;
    revisesStep?: number;
    branchFromStep?: number;
    branchId?: string;
    autoSave?: boolean;
    persona?: string;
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
    disneyRole?: DisneyRole;
    dreamerVision?: string[];
    realistPlan?: string[];
    criticRisks?: string[];
    nineWindowsMatrix?: NineWindowsCell[];
    currentCell?: {
        timeFrame: 'past' | 'present' | 'future';
        systemLevel: 'sub-system' | 'system' | 'super-system';
    };
    interdependencies?: string[];
    solutionStates?: string[];
    interferencePatterns?: {
        constructive?: string[];
        destructive?: string[];
        hybrid?: string[];
    };
    entanglements?: Array<{
        states: string[];
        dependency: string;
    }>;
    amplitudes?: Record<string, number>;
    measurementCriteria?: string[];
    chosenState?: string;
    preservedInsights?: string[];
    pathHistory?: Array<{
        decision: string;
        impact: string;
        constraintsCreated?: string[];
        optionsClosed?: string[];
    }>;
    decisionPatterns?: string[];
    currentConstraints?: string[];
    activeOptions?: string[];
    timelineProjections?: {
        bestCase?: string[];
        probableCase?: string[];
        worstCase?: string[];
        blackSwanScenarios?: string[];
        antifragileDesign?: string[];
    };
    delayOptions?: string[];
    accelerationOptions?: string[];
    parallelTimelines?: string[];
    lessonIntegration?: string[];
    strategyEvolution?: string;
    synthesisStrategy?: string;
    preservedOptions?: string[];
    patternRecognition?: string[];
    patterns?: string[];
    learningHistory?: string[];
    accumulatedLearning?: string[];
    strategyAdaptations?: string[];
    metaSynthesis?: string;
    realityAssessment?: RealityAssessment;
    ergodicityCheck?: {
        prompt: string;
        followUp?: string;
        guidance: string;
        ruinCheckRequired?: boolean;
    };
    ruinAssessment?: {
        required: boolean;
        /** Present on the live response; stripped from the history entry (#415). */
        prompt?: string;
        survivalConstraints: string[];
        assessment?: unknown;
        escalation?: unknown;
    };
    paradox?: string;
    contradictions?: string[];
    solutionA?: string;
    solutionB?: string;
    metaPath?: string;
    bridge?: string;
    validation?: string;
    pathContexts?: string[];
    resolutionVerified?: boolean;
    neuralMappings?: string[];
    patternGenerations?: string[];
    interferenceAnalysis?: {
        constructive: string[];
        destructive: string[];
    };
    computationalModels?: string[];
    optimizationCycles?: number;
    convergenceMetrics?: {
        coherence?: number;
        novelty?: number;
        utility?: number;
    };
    finalSynthesis?: string;
}
export interface SessionOperationData {
    sessionOperation: 'save' | 'load' | 'list' | 'delete' | 'export';
    saveOptions?: {
        sessionName?: string;
        tags?: string[];
        asTemplate?: boolean;
    };
    loadOptions?: {
        sessionId: string;
        continueFrom?: number;
    };
    listOptions?: {
        limit?: number;
        technique?: LateralTechnique;
        status?: 'active' | 'completed' | 'all';
        tags?: string[];
        searchTerm?: string;
    };
    deleteOptions?: {
        sessionId: string;
        confirm?: boolean;
    };
    exportOptions?: {
        sessionId: string;
        format: 'json' | 'markdown' | 'csv';
        outputPath?: string;
    };
}
export type LateralThinkingData = ThinkingOperationData | SessionOperationData;
export interface LateralThinkingResponse {
    content: Array<{
        type: string;
        text: string;
    }>;
    isError?: boolean;
}
export * from './planning.js';
export interface Tool {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: Record<string, {
            type?: string;
            description?: string;
            enum?: string[];
            items?: Record<string, unknown>;
            properties?: Record<string, unknown>;
            required?: string[];
            minimum?: number;
            maximum?: number;
            exclusiveMinimum?: number;
            minLength?: number;
            maxLength?: number;
            maxItems?: number;
            default?: unknown;
            /**
             * The shape of values under keys the schema cannot name in advance —
             * probabilities keyed by hypothesis, ratings keyed by pairing. Without
             * it the only place left to say "these are numbers between 0 and 1" was
             * the prose description, where nothing can check it.
             */
            additionalProperties?: Record<string, unknown>;
            /** A field read in more than one shape, e.g. antiMimeticStrategy. */
            anyOf?: Array<Record<string, unknown>>;
        }>;
        required?: string[];
        additionalProperties?: boolean;
        /**
         * Alternative shapes for the whole call. `execute_thinking_step` takes
         * either a thinking step or a session operation, and a single `required`
         * list cannot say that — it demanded the seven thinking-step fields of
         * every call, including the session operations the server has always
         * accepted.
         */
        oneOf?: Array<{
            required: string[];
        }>;
    };
}
export interface ValidityAssessment {
    validityScore: number;
    confidenceBounds: {
        lower: number;
        upper: number;
    };
    criteria: string[];
    pathDependentFactors: string[];
    assessmentType: 'baseline' | 'cognitive' | 'motivational' | 'reality' | 'synthesis';
}
export interface LinguisticMarkers {
    pronounRatios: {
        iWe: number;
        activePassive: number;
        ownershipAvoidance: number;
    };
    complexityMetrics: {
        avgSentenceLength: number;
        lexicalDiversity: number;
        abstractionLevel: number;
    };
    emotionalProfile: {
        valence: 'positive' | 'negative' | 'neutral';
        intensity: number;
        trajectory: 'stable' | 'increasing' | 'decreasing' | 'volatile';
    };
    coherenceScore: number;
}
export interface HypothesisMatrix {
    hypotheses: string[];
    evidence: string[];
    ratings: Record<string, number>;
    diagnosticValue: Record<string, number>;
    probabilities: Record<string, number>;
    sensitivityFactors: string[];
}
//# sourceMappingURL=index.d.ts.map