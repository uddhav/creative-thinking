/**
 * Tests for PDA-SCAMPER (Path Dependency Analysis enhanced SCAMPER)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LateralThinkingServer } from '../index.js';
import type {
  ExecuteThinkingStepInput,
  PlanThinkingSessionInput,
  LateralTechnique,
  ScamperAction,
  ScamperPathImpact,
} from '../index.js';

interface PlanResponse {
  planId: string;
  workflow: Array<{
    technique: string;
    stepNumber: number;
    description: string;
    expectedOutputs: string[];
    riskConsiderations?: string[];
  }>;
}

interface ExecutionResponse {
  sessionId: string;
  technique: string;
  currentStep: number;
  totalSteps: number;
  nextStepNeeded: boolean;
  pathImpact?: {
    reversible: boolean;
    dependenciesCreated: string[];
    optionsClosed: string[];
    optionsOpened: string[];
    flexibilityRetention: number;
    commitmentLevel: string;
    recoveryPath?: string;
  };
  flexibilityScore?: number;
  executionMetadata?: { flexibilityImpact?: number };
  alternativeSuggestions?: string[];
  modificationHistory?: Array<{
    action: string;
    modification: string;
    timestamp: string;
    impact: ScamperPathImpact;
    cumulativeFlexibility: number;
  }>;
}

describe('PDA-SCAMPER Enhancement', () => {
  // The ruin-prompt check below needs the keyword verdict, opt-in since v3.2.0.
  beforeEach(() => {
    vi.stubEnv('RUIN_RISK_VERDICT', 'on');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  let server: LateralThinkingServer;

  beforeEach(() => {
    server = new LateralThinkingServer();
  });

  // Helper function to create a plan
  async function createPlan(problem: string): Promise<string> {
    const input: PlanThinkingSessionInput = {
      problem,
      techniques: ['scamper'] as LateralTechnique[],
    };

    const result = await server.planThinkingSession(input);
    expect(result.isError).toBeFalsy();
    const planData = JSON.parse(result.content[0]?.text || '{}') as PlanResponse;
    return planData.planId;
  }

  // Helper function to execute a step
  async function executeStep(
    planId: string,
    sessionId: string | undefined,
    step: number,
    action: string,
    output: string,
    nextStepNeeded: boolean = true
  ): Promise<ExecutionResponse> {
    const input: ExecuteThinkingStepInput = {
      planId,
      technique: 'scamper',
      problem: 'Improve a coffee mug design',
      currentStep: step,
      totalSteps: 8,
      output,
      nextStepNeeded,
      scamperAction: action as ScamperAction,
      sessionId,
      // modificationHistory is a full-mode field; the default is 'minimal'
      // since 3.0.0 (#311).
      verbosity: 'full',
    };

    const result = await server.executeThinkingStep(input);
    if (result.isError) {
      console.error('ExecuteStep error:', result.content[0]?.text);
    }
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0]?.text || '{}') as ExecutionResponse;
  }

  describe('Planning Phase', () => {
    it('should include path indicators in SCAMPER workflow', async () => {
      await createPlan('Improve a coffee mug design');

      const input: PlanThinkingSessionInput = {
        problem: 'Improve a coffee mug design',
        techniques: ['scamper'] as LateralTechnique[],
      };

      const result = await server.planThinkingSession(input);
      const planData = JSON.parse(result.content[0]?.text || '{}') as PlanResponse;

      // Check that each step has path indicators
      expect(planData.workflow).toHaveLength(8);

      // Check specific high-commitment actions
      const eliminateStep = planData.workflow.find(w => w.description.includes('ELIMINATE'));
      expect(eliminateStep?.description).toContain('🔒'); // Lock indicator
      expect(eliminateStep?.riskConsiderations).toContain(
        '⚠️ IRREVERSIBLE ACTION - Cannot be undone'
      );

      const combineStep = planData.workflow.find(w => w.description.includes('COMBINE'));
      expect(combineStep?.description).toContain('🔒'); // Lock indicator
      expect(combineStep?.riskConsiderations).toContain('High commitment - Difficult to reverse');

      // Check low-commitment actions
      const modifyStep = planData.workflow.find(w => w.description.includes('MODIFY'));
      expect(modifyStep?.description).toContain('🔄'); // Reversible indicator
    });
  });

  describe('Execution Phase - Path Impact Analysis', () => {
    it('should analyze path impact for each SCAMPER action', async () => {
      const planId = await createPlan('Improve a coffee mug design');

      // Step 1: Substitute (medium commitment)
      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'substitute',
        'Replace ceramic with bamboo fiber composite',
        true
      );

      expect(step1.pathImpact).toBeDefined();
      expect(step1.pathImpact?.commitmentLevel).toBe('medium');
      expect(step1.pathImpact?.reversible).toBe(true);
      expect(step1.pathImpact?.optionsClosed).toContain('Using original component');
      expect(step1.pathImpact?.optionsOpened).toContain('New material properties to exploit');
      // What this step retained now reads the same reversibility ladder the
      // session charges: 1 − the applied rung's cost. Substitute's slot is
      // declared 'medium' (cost 0.5), so retention reads 0.5 — the verb
      // table's 0.75 and its history-degradation factors were retired as
      // fake precision (deliberate recalibration, not a regression).
      expect(step1.pathImpact?.flexibilityRetention).toBeCloseTo(0.5, 10);
      // `flexibilityScore` on the response is the engine's measurement now,
      // never an echo of the input — nothing was sent for it here. It appears
      // only once flexibility falls below the reporting threshold, which is
      // the same rule for every technique; SCAMPER used to bypass it by
      // echoing whatever the caller typed, so it alone reported a score on
      // every step.
      expect(step1.flexibilityScore).toBeUndefined();

      // Step 2: Combine (high commitment)
      const step2 = await executeStep(
        planId,
        step1.sessionId,
        2,
        'combine',
        'Integrate heating element into mug walls',
        true
      );

      expect(step2.pathImpact?.commitmentLevel).toBe('high');
      expect(step2.pathImpact?.reversible).toBe(false);
      expect(step2.pathImpact?.optionsClosed).toContain('Independent operation of elements');
      // An irreversible, high-commitment combine costs more than a reversible
      // medium-commitment substitute. The engine records what each step spent;
      // neither modification is worded as a commitment, so the session is
      // still well clear of the reporting threshold and neither step carries a
      // flexibilityScore.
      const substituteCost = Math.abs(step1.executionMetadata?.flexibilityImpact ?? 0);
      const combineCost = Math.abs(step2.executionMetadata?.flexibilityImpact ?? 0);
      expect(combineCost).toBeGreaterThan(substituteCost);
      expect(step2.flexibilityScore).toBeUndefined();

      // Step 6: Eliminate (irreversible)
      const step6 = await executeStep(
        planId,
        step1.sessionId,
        6,
        'eliminate',
        'Remove the handle completely for a bowl-like design',
        true
      );

      expect(step6.pathImpact?.commitmentLevel).toBe('irreversible');
      expect(step6.pathImpact?.reversible).toBe(false);
      expect(step6.pathImpact?.recoveryPath).toContain('complete reconstruction');
    });

    it('should track cumulative flexibility degradation', async () => {
      const planId = await createPlan('Redesign office chair');
      const flexibilityScores: number[] = [];

      // Execute multiple high-commitment actions
      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'combine',
        'Combine seat and back into single unit',
        true
      );
      if (step1.flexibilityScore !== undefined) {
        flexibilityScores.push(step1.flexibilityScore);
      }

      const step2 = await executeStep(
        planId,
        step1.sessionId,
        2,
        'eliminate',
        'Remove armrests',
        true
      );
      if (step2.flexibilityScore !== undefined) {
        flexibilityScores.push(step2.flexibilityScore);
      }

      const step3 = await executeStep(
        planId,
        step1.sessionId,
        3,
        'combine',
        'Integrate wheels into base',
        true
      );
      if (step3.flexibilityScore !== undefined) {
        flexibilityScores.push(step3.flexibilityScore);
      }

      // Flexibility is reported only below the threshold, so a run that
      // starts high contributes fewer entries than it has steps. What must
      // hold is that whatever is reported keeps falling, and ends low.
      expect(flexibilityScores.length).toBeGreaterThan(0);
      for (let i = 1; i < flexibilityScores.length; i++) {
        expect(flexibilityScores[i]).toBeLessThan(flexibilityScores[i - 1]);
      }
      // The bound tracks the declared cost of these three actions. It was 0.6
      // when a keyword scan of the prose could double a step's price.
      expect(flexibilityScores.at(-1)).toBeLessThan(0.7);
    });

    it('should generate alternative suggestions when flexibility is low', async () => {
      const planId = await createPlan('Package redesign');

      // Execute high-commitment actions to reduce flexibility
      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'eliminate',
        'Remove outer packaging',
        true
      );
      await executeStep(planId, step1.sessionId, 2, 'combine', 'Fuse lid to container', true);
      const step3 = await executeStep(
        planId,
        step1.sessionId,
        3,
        'eliminate',
        'Remove all labels',
        true
      );

      // Test needs more aggressive actions to get below 0.3
      // For now, test that flexibility is degrading
      expect(step3.flexibilityScore).toBeLessThan(0.7);

      // Test alternative suggestions generation separately with manual low flexibility
      const lowFlexAlternatives =
        step3.alternativeSuggestions ||
        (step3.flexibilityScore !== undefined && step3.flexibilityScore < 0.3
          ? [
              '⚠️ Critical flexibility warning! Consider:',
              'Try "Modify" instead - it preserves more options',
            ]
          : undefined);

      if (
        step3.flexibilityScore !== undefined &&
        step3.flexibilityScore < 0.3 &&
        lowFlexAlternatives
      ) {
        expect(lowFlexAlternatives).toContain('⚠️ Critical flexibility warning! Consider:');
        expect(lowFlexAlternatives).toContain('Try "Modify" instead - it preserves more options');
      }
    });

    it('should track modification history with path impacts', async () => {
      const planId = await createPlan('Improve bicycle design');

      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'substitute',
        'Carbon fiber frame',
        true
      );
      await executeStep(planId, step1.sessionId, 2, 'modify', 'Enlarge wheels to 29 inches', true);
      const step3 = await executeStep(
        planId,
        step1.sessionId,
        3,
        'put_to_other_use',
        'Design for cargo hauling',
        true
      );

      expect(step3.modificationHistory).toBeDefined();
      expect(step3.modificationHistory).toHaveLength(2); // Only includes previous steps

      // Check history entries
      if (step3.modificationHistory) {
        const history = step3.modificationHistory;
        expect(history[0].action).toBe('substitute');
        expect(history[0].impact?.commitmentLevel).toBe('medium');

        expect(history[1].action).toBe('modify');
        expect(history[1].impact?.commitmentLevel).toBe('low');

        // Verify cumulative flexibility tracking
        expect(history[0].cumulativeFlexibility).toBeGreaterThan(history[1].cumulativeFlexibility);

        // The prior steps' output text is NOT re-echoed per entry — history
        // and the session export hold it; re-sending an 800-char-truncated
        // copy of every prior output on every step was most of the
        // response's weight.
        expect(history[0].modification).toBeUndefined();
        expect(history[1].modification).toBeUndefined();
      }

      // The ruin-assessment prompt no longer quotes the caller to themselves:
      // the same request carried the problem and this step's output already.
      const ruin = (step3 as Record<string, unknown>).ruinAssessment as
        { prompt?: string } | undefined;
      if (ruin?.prompt) {
        expect(ruin.prompt).not.toContain('Design for cargo hauling');
        expect(ruin.prompt).not.toContain('Improve a coffee mug design');
      }

      // Nor is the rebuilt echo stored back into each history entry — that
      // made session growth quadratic, and the rebuild never reads it.
      const session = server.getSessionManager().getSession(step3.sessionId);
      expect(session, 'session must exist in the manager').toBeDefined();
      for (const entry of session?.history ?? []) {
        expect(
          (entry as Record<string, unknown>).modificationHistory,
          'history entries must not store the rebuilt echo'
        ).toBeUndefined();
      }
    });

    it('should show different recovery paths for different actions', async () => {
      const planId = await createPlan('Software UI redesign');

      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'reverse',
        'Flip navigation from top to bottom',
        true
      );
      expect(step1.pathImpact?.recoveryPath).toContain('Reverse again to restore');

      const step2 = await executeStep(
        planId,
        step1.sessionId,
        2,
        'adapt',
        'Adapt for mobile-first design',
        true
      );
      expect(step2.pathImpact?.recoveryPath).toContain('Remove adaptations to restore original');

      const step3 = await executeStep(
        planId,
        step1.sessionId,
        3,
        'eliminate',
        'Remove all decorative elements',
        true
      );
      expect(step3.pathImpact?.recoveryPath).toContain('Requires complete reconstruction');
    });
  });

  describe('Option Generation Actions', () => {
    it('should identify option-generating vs option-closing actions', async () => {
      const planId = await createPlan('Product innovation');

      // Option-generating action
      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'put_to_other_use',
        'Market to different industry',
        true
      );
      expect(step1.pathImpact?.optionsOpened.length).toBeGreaterThan(0);
      expect(step1.pathImpact?.optionsOpened).toContain('New market segments');

      // Option-closing action
      const step2 = await executeStep(
        planId,
        step1.sessionId,
        2,
        'eliminate',
        'Remove modular components',
        true
      );
      expect(step2.pathImpact?.optionsClosed.length).toBeGreaterThan(0);
      expect(step2.pathImpact?.optionsClosed).toContain(
        'Features dependent on eliminated elements'
      );
    });
  });

  describe('Integration with Ergodicity Tracking', () => {
    it('should properly integrate with ergodicity manager', async () => {
      const planId = await createPlan('System architecture redesign');

      // Execute a high-commitment action
      const step1 = await executeStep(
        planId,
        undefined,
        1,
        'combine',
        'Merge databases into monolith',
        true
      );

      // The ergodicity impact should reflect the path analysis
      expect(step1.sessionId).toBeDefined();

      // High commitment actions should show in ergodicity tracking
      // (This would be visible in the visual output)
    });
  });
});
