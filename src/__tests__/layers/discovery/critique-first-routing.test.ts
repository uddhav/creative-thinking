/**
 * Decision, evaluation and risk routes lead with critique techniques.
 *
 * A blind test on six problems (Dec 13 2026) found that critique techniques
 * run as a second pass beat a generic self-check 5 of 6 times, while
 * criteria_based_analysis (a statement-credibility method) ranked third of
 * four on its own problem. Discovery still put criteria_based_analysis first
 * for a plain "A or B?" decision and for a declared evaluation crux, and put
 * anecdotal_signal ahead of steelman_red_team for a declared risk crux.
 *
 * These tests pin the new order. Since v3.2.0 criteria_based_analysis is
 * unlisted, so validation problems lead with critique techniques too.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TechniqueRecommender } from '../../../layers/discovery/TechniqueRecommender.js';
import { CRUX_BIAS } from '../../../layers/discovery/cruxBias.js';
import { TechniqueRegistry } from '../../../techniques/TechniqueRegistry.js';

const CRITIQUE = ['steelman_red_team', 'competing_hypotheses', 'cognitive_bias_audit'];

describe('critique techniques lead decision, evaluation and risk routes', () => {
  let recommender: TechniqueRecommender;
  let registry: TechniqueRegistry;
  const saved = process.env.MAX_TECHNIQUE_RECOMMENDATIONS;

  beforeEach(() => {
    delete process.env.MAX_TECHNIQUE_RECOMMENDATIONS;
    recommender = new TechniqueRecommender();
    registry = TechniqueRegistry.getInstance();
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.MAX_TECHNIQUE_RECOMMENDATIONS;
    else process.env.MAX_TECHNIQUE_RECOMMENDATIONS = saved;
  });

  // Wildcards are random draws; the order under test is the fitted order.
  const fitted = (
    category: string,
    tier: 'low' | 'medium' | 'high',
    crux?: keyof typeof CRUX_BIAS
  ): string[] =>
    recommender
      .recommendTechniques(
        category,
        undefined,
        undefined,
        tier,
        registry,
        undefined,
        crux ? CRUX_BIAS[crux] : undefined
      )
      .filter(r => !r.isWildcard)
      .map(r => r.technique);

  it('a plain decision leads with steelman_red_team at low and medium tiers', () => {
    for (const tier of ['low', 'medium'] as const) {
      const order = fitted('decision', tier);
      expect(order[0], `decision/${tier}: ${order.join(', ')}`).toBe('steelman_red_team');
      expect(order).not.toContain('criteria_based_analysis');
    }
  });

  it('a plain decision at high tier leads with a critique technique', () => {
    const order = fitted('decision', 'high');
    expect(CRITIQUE).toContain(order[0]);
    expect(order).not.toContain('criteria_based_analysis');
  });

  it('a declared evaluation crux leads with a critique technique', () => {
    const order = fitted('decision', 'medium', 'evaluation');
    expect(CRITIQUE).toContain(order[0]);
    expect(order).not.toContain('criteria_based_analysis');
  });

  it('a declared evaluation crux no longer injects criteria_based_analysis', () => {
    expect(CRUX_BIAS.evaluation).not.toHaveProperty('criteria_based_analysis');
    for (const category of ['creative', 'technical', 'organizational', 'strategic']) {
      expect(fitted(category, 'medium', 'evaluation')).not.toContain('criteria_based_analysis');
    }
  });

  it('a declared risk crux leads with steelman_red_team', () => {
    for (const category of ['decision', 'technical', 'organizational']) {
      const order = fitted(category, 'medium', 'risk');
      expect(order[0], `${category}+risk: ${order.join(', ')}`).toBe('steelman_red_team');
    }
  });

  it('validation problems lead with featured critique techniques', () => {
    // criteria_based_analysis was the validation arm's lead until v3.2.0
    // unlisted it; it stays callable by name, and plan_thinking_session warns
    // that v4 may remove it.
    const picks = fitted('validation', 'medium');
    expect(picks).not.toContain('criteria_based_analysis');
    expect(CRITIQUE).toContain(picks[0]);
    expect(picks).toEqual(expect.arrayContaining(['competing_hypotheses', 'steelman_red_team']));
  });
});
