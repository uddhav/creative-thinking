/**
 * The "risks without mitigations" warning must not fire on the black hat.
 *
 * The black hat's job is to list risks; mitigations are the green hat's. In
 * the first Phase 1 sessions (Dec 13 2026) this warning fired on a black hat
 * that sent six risks, and the caller was right to ignore it. Other techniques
 * keep the warning.
 */

import { describe, it, expect } from 'vitest';
import { ExecutionValidator } from '../../core/ValidationStrategies.js';

const WARNING = 'Consider providing mitigations when risks are identified';

function warningsFor(input: Record<string, unknown>): string[] {
  const result = new ExecutionValidator().validate({
    planId: 'plan_test',
    problem: 'p',
    output: 'o',
    totalSteps: 7,
    nextStepNeeded: true,
    ...input,
  });
  return result.warnings ?? [];
}

describe('risks-without-mitigations warning', () => {
  it('does not fire on the six_hats black hat', () => {
    const warnings = warningsFor({
      technique: 'six_hats',
      hatColor: 'black',
      currentStep: 5,
      risks: ['a', 'b'],
    });
    expect(warnings).not.toContain(WARNING);
  });

  it('still fires on another hat that sends risks with no mitigations', () => {
    const warnings = warningsFor({
      technique: 'six_hats',
      hatColor: 'yellow',
      currentStep: 4,
      risks: ['a'],
    });
    expect(warnings).toContain(WARNING);
  });

  it('still fires on other techniques', () => {
    const warnings = warningsFor({
      technique: 'scamper',
      currentStep: 1,
      totalSteps: 8,
      risks: ['a'],
    });
    expect(warnings).toContain(WARNING);
  });

  it('stays quiet when mitigations are sent', () => {
    const warnings = warningsFor({
      technique: 'scamper',
      currentStep: 1,
      totalSteps: 8,
      risks: ['a'],
      mitigations: ['m'],
    });
    expect(warnings).not.toContain(WARNING);
  });
});
