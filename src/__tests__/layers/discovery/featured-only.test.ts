/**
 * v3.2.0: discovery recommends from the 10 featured techniques only, and the
 * other 22 stay valid by name.
 *
 * The filter sits before scoring in TechniqueRecommender, and the wildcard
 * and quality-fill pools draw from the featured list. These tests run the
 * whole discovery path, quality fill included, across categories, cruxes,
 * outcomes and tiers, so a new path that adds candidates after the filter
 * fails here.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { LateralThinkingServer } from '../../../index.js';
import type { LateralTechnique } from '../../../types/index.js';
import { ALL_LATERAL_TECHNIQUES } from '../../../types/index.js';
import { CRUX_VALUES } from '../../../types/planning.js';
import { CRUX_BIAS } from '../../../layers/discovery/cruxBias.js';
import {
  CORE_TECHNIQUES,
  FEATURED_TECHNIQUES,
  FILL_ORDER,
  REMOVAL_CANDIDATES,
  TRIAL_TECHNIQUES,
  isFeatured,
  unlistedNotice,
} from '../../../techniques/featured.js';

const PROBLEMS = [
  'Should we acquire this competitor or build the product ourselves?',
  'Our onboarding emails get ignored; how do we make them land?',
  'Design a global product that resonates across cultures',
  'Understand the evolution and future of our supply chain',
  'Is this vendor report telling the truth about uptime?',
  'Enhance productivity and mental state management',
  'Our culture rewards the wrong things',
  'How can we reduce cloud costs without slowing releases?',
  'Generate ten new ideas for a weekend family activity',
  'Do we still need the quarterly offsite?',
];
const OUTCOMES = [undefined, 'innovative', 'systematic', 'risk-aware', 'analytical'] as const;

interface Discovery {
  recommendations: Array<{ technique: string }>;
}
interface Plan {
  planId?: string;
  warnings?: string[];
}

describe('discovery recommends featured techniques only (v3.2.0)', () => {
  let server: LateralThinkingServer;

  beforeAll(() => {
    server = new LateralThinkingServer();
  });

  it('lists 10 featured techniques and 11 removal candidates, all registered and disjoint', () => {
    expect(FEATURED_TECHNIQUES).toHaveLength(10);
    expect(new Set(FEATURED_TECHNIQUES).size).toBe(10);
    expect([...CORE_TECHNIQUES, ...TRIAL_TECHNIQUES]).toEqual([...FEATURED_TECHNIQUES]);
    expect([...FILL_ORDER].sort()).toEqual([...FEATURED_TECHNIQUES].sort());
    expect(REMOVAL_CANDIDATES).toHaveLength(11);
    for (const t of [...FEATURED_TECHNIQUES, ...REMOVAL_CANDIDATES]) {
      expect(ALL_LATERAL_TECHNIQUES).toContain(t);
    }
    for (const t of REMOVAL_CANDIDATES) expect(isFeatured(t)).toBe(false);
    expect(ALL_LATERAL_TECHNIQUES.filter(t => !isFeatured(t))).toHaveLength(22);
  });

  it('maps every crux to featured techniques only', () => {
    for (const crux of CRUX_VALUES) {
      const techniques = Object.keys(CRUX_BIAS[crux]) as LateralTechnique[];
      expect(techniques.length, crux).toBeGreaterThan(0);
      for (const t of techniques) expect(isFeatured(t), `${crux}: ${t}`).toBe(true);
    }
  });

  it('leads the framing crux with competing_hypotheses, not a provocation', () => {
    const bias = CRUX_BIAS.framing;
    const top = (Object.keys(bias) as LateralTechnique[]).sort(
      (a, b) => (bias[b] ?? 0) - (bias[a] ?? 0)
    )[0];
    expect(top).toBe('competing_hypotheses');
    const result = server.discoverTechniques({
      problem: 'We keep fixing churn and it keeps coming back; maybe churn is the wrong problem',
      crux: 'framing',
    });
    const d = JSON.parse(result.content[0]?.text || '{}') as Discovery;
    const names = d.recommendations.map(r => r.technique);
    expect(names).toContain('competing_hypotheses');
    expect(names.indexOf('competing_hypotheses')).toBeLessThan(
      names.includes('po') ? names.indexOf('po') : Number.POSITIVE_INFINITY
    );
  });

  it('never returns an unlisted technique across problems, cruxes and outcomes', () => {
    let rows = 0;
    for (const problem of PROBLEMS) {
      for (const crux of [undefined, ...CRUX_VALUES]) {
        for (const preferredOutcome of OUTCOMES) {
          const result = server.discoverTechniques({ problem, crux, preferredOutcome });
          expect(result.isError).toBeFalsy();
          const d = JSON.parse(result.content[0]?.text || '{}') as Discovery;
          expect(d.recommendations.length, problem).toBeGreaterThanOrEqual(2);
          for (const { technique } of d.recommendations) {
            expect(
              isFeatured(technique as LateralTechnique),
              `"${problem}" crux=${crux} outcome=${preferredOutcome} returned ${technique}`
            ).toBe(true);
          }
          rows++;
        }
      }
    }
    // Non-vacuous: the grid really ran.
    expect(rows).toBe(PROBLEMS.length * (CRUX_VALUES.length + 1) * OUTCOMES.length);
  });

  it('still plans an unlisted technique by name, with a notice', async () => {
    const result = await server.planThinkingSession({
      problem: 'Map how our logistics system developed and where it is heading',
      techniques: ['nine_windows'],
    });
    expect(result.isError).toBeFalsy();
    const plan = JSON.parse(result.content[0]?.text || '{}') as Plan;
    expect(plan.planId).toBeTruthy();
    expect(plan.warnings).toContain(unlistedNotice('nine_windows'));
    expect(plan.warnings?.join(' ')).not.toMatch(/v4 may remove/);
  });

  it('adds the v4 removal notice for the 11 lowest-ranked, once per technique', async () => {
    const result = await server.planThinkingSession({
      problem: 'Check whether the vendor uptime report holds up',
      techniques: ['criteria_based_analysis', 'competing_hypotheses', 'criteria_based_analysis'],
    });
    expect(result.isError).toBeFalsy();
    const plan = JSON.parse(result.content[0]?.text || '{}') as Plan;
    const notices = (plan.warnings ?? []).filter(w => w.startsWith('criteria_based_analysis'));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/v4 may remove it/);
    expect((plan.warnings ?? []).some(w => w.startsWith('competing_hypotheses'))).toBe(false);
  });

  it('gives a plan of featured techniques no unlisted notice', async () => {
    const result = await server.planThinkingSession({
      problem: 'Should we rewrite the billing service?',
      techniques: ['steelman_red_team', 'six_hats'],
    });
    const plan = JSON.parse(result.content[0]?.text || '{}') as Plan;
    expect((plan.warnings ?? []).some(w => /not recommended by default/.test(w))).toBe(false);
  });

  it('runs an unlisted technique to completion by name', async () => {
    const planResult = await server.planThinkingSession({
      problem: 'Schedule creative work around deadlines',
      techniques: ['temporal_work'],
    });
    const { planId } = JSON.parse(planResult.content[0]?.text || '{}') as Plan;
    let sessionId: string | undefined;
    for (let step = 1; step <= 5; step++) {
      const exec = await server.executeThinkingStep({
        planId: planId as string,
        technique: 'temporal_work',
        problem: 'Schedule creative work around deadlines',
        currentStep: step,
        totalSteps: 5,
        output: `Step ${step}: the team works best in the morning, so deep work moves there.`,
        nextStepNeeded: step < 5,
        ...(sessionId ? { sessionId } : {}),
      });
      expect(exec.isError, `step ${step}`).toBeFalsy();
      sessionId = (JSON.parse(exec.content[0]?.text || '{}') as { sessionId?: string }).sessionId;
    }
    expect(sessionId).toBeTruthy();
  });
});
