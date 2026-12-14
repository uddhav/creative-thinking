/**
 * Rule 2 of advisoryGates.ts, held by a test: every field a gate checks must be
 * named in the guidance text of the step it gates.
 *
 * The first two Phase 1 sessions (Dec 13 2026) showed why. Steelman steps 3
 * and 6 name their fields in the step text and both runs sent them, 4 of 4.
 * Step 5 asked for the attack's findings without naming `failureModes`; its
 * advisory fired in both runs and was addressed in neither. A caller sends
 * what the step asks for by name, and an after-the-fact advisory does not
 * change that.
 */

import { describe, it, expect } from 'vitest';
import { listFieldGates } from '../../../layers/execution/advisoryGates.js';
import { TechniqueRegistry } from '../../../techniques/TechniqueRegistry.js';

describe('field gates name their field in the step guidance', () => {
  const gates = listFieldGates();
  const registry = TechniqueRegistry.getInstance();

  it('has rows to check', () => {
    expect(gates.length).toBeGreaterThan(0);
  });

  it.each(gates.map(g => [`${g.technique} step ${g.step} → ${g.field}`, g] as const))(
    '%s',
    (_label, gate) => {
      const guidance = registry.getHandler(gate.technique).getStepGuidance(gate.step, 'p');
      expect(guidance).toContain(gate.field);
    }
  );

  it('steelman step 5 asks for failureModes by name', () => {
    expect(registry.getHandler('steelman_red_team').getStepGuidance(5, 'p')).toMatch(
      /as failureModes/
    );
  });
});
