/**
 * The plan response must describe the plan it returns.
 *
 * In the first Phase 1 sessions (Dec 13 2026) one plan answered
 * integrationStrategy.approach "sequential" beside executionMode "parallel",
 * and its techniqueRationale called steelman_red_team, cognitive_bias_audit
 * and competing_hypotheses "creative exploration". Both were true of the code
 * and false of the plan.
 */

import { describe, it, expect } from 'vitest';
import { planThinkingSession } from '../../layers/planning.js';
import { SessionManager } from '../../core/SessionManager.js';
import { TechniqueRegistry } from '../../techniques/TechniqueRegistry.js';
import { ALL_LATERAL_TECHNIQUES } from '../../types/index.js';
import type { PlanThinkingSessionInput } from '../../types/planning.js';

function plan(input: Partial<PlanThinkingSessionInput>) {
  return planThinkingSession(
    {
      problem: 'Choose between two designs',
      techniques: ['competing_hypotheses', 'steelman_red_team'],
      ...input,
    },
    new SessionManager(),
    TechniqueRegistry.getInstance()
  );
}

describe('integrationStrategy follows executionMode', () => {
  it('is parallel when the caller asked for parallel on a thorough plan', () => {
    const result = plan({ executionMode: 'parallel', timeframe: 'thorough' });
    expect(result.executionMode).toBe('parallel');
    expect(result.integrationStrategy?.approach).toBe('parallel');
    expect(result.planningInsights?.sequenceLogic ?? '').not.toContain('sequential approach');
  });

  it('is sequential when the caller asked for sequential on a quick plan', () => {
    const result = plan({ executionMode: 'sequential', timeframe: 'quick' });
    expect(result.integrationStrategy?.approach).toBe('sequential');
  });

  it('is sequential by default', () => {
    const result = plan({});
    expect(result.executionMode).toBe('sequential');
    expect(result.integrationStrategy?.approach).toBe('sequential');
  });

  it('leaves the choice to timeframe under auto', () => {
    expect(plan({ executionMode: 'auto', timeframe: 'quick' }).integrationStrategy?.approach).toBe(
      'parallel'
    );
    expect(
      plan({ executionMode: 'auto', timeframe: 'thorough' }).integrationStrategy?.approach
    ).toBe('sequential');
  });
});

describe('techniqueRationale names what each technique is for', () => {
  it('does not call the critique techniques creative exploration', () => {
    const rationale =
      plan({
        techniques: ['steelman_red_team', 'cognitive_bias_audit', 'competing_hypotheses'],
      }).planningInsights?.techniqueRationale ?? '';
    expect(rationale).not.toContain('creative exploration');
    expect(rationale).toContain('opposing case');
    expect(rationale).toContain('cognitive biases');
    expect(rationale).toContain('rival explanations');
  });

  it('has a phrase for every technique', () => {
    for (const technique of ALL_LATERAL_TECHNIQUES) {
      const rationale = plan({ techniques: [technique] }).planningInsights?.techniqueRationale;
      expect(rationale, technique).toMatch(/^Selected for /);
      expect(rationale, technique).not.toContain('creative exploration');
      expect(rationale, technique).not.toContain(technique);
    }
  });
});
