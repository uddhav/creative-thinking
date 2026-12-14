/**
 * Which techniques discovery recommends (v3.2.0).
 *
 * Discovery used to rank all 32 techniques. A technique value review (Dec 13
 * 2026, reconciled with a second reviewer's code probe) found that long list
 * routed weak picks: criteria_based_analysis led decision calls, and a
 * temporal reading of a review question put temporal_creativity first with no
 * critique technique as a fit. Unlisting removes that harm at once, with no
 * contract change: every technique stays valid in plan_thinking_session and
 * execute_thinking_step by name, and plans saved under v3 still resume.
 *
 * FEATURED is the only pool discovery draws from, on every path: category
 * fit, crux injection, wildcards and quality fill. It is two groups:
 * - core: the critique techniques that beat a generic self-check as a second
 *   pass in the review's blind test.
 * - trial: generative techniques kept listed until the pilot settles them.
 *
 * REMOVAL_CANDIDATES are the 11 that ranked lowest in both reviews. They stay
 * callable; a plan that names one carries a notice that v4 may remove them.
 * Removal waits on the caller gate (one release with the notice, no outside
 * reader found) and is UD's call.
 */
import type { LateralTechnique } from '../types/index.js';

export const CORE_TECHNIQUES = [
  'steelman_red_team',
  'competing_hypotheses',
  'keeper_test',
  'cognitive_bias_audit',
  'six_hats',
] as const satisfies readonly LateralTechnique[];

export const TRIAL_TECHNIQUES = [
  'triz',
  'po',
  'random_entry',
  'scamper',
  'quantum_superposition',
] as const satisfies readonly LateralTechnique[];

export const FEATURED_TECHNIQUES: readonly LateralTechnique[] = [
  ...CORE_TECHNIQUES,
  ...TRIAL_TECHNIQUES,
];

/**
 * The order discovery tops up a thin set in, when a category's own picks
 * were all unlisted. Balanced on purpose: a perspective sweep, a generative
 * move and a critique come first, so a niche category gets a mixed set.
 * keeper_test comes late since it answers one question (keep or drop).
 */
export const FILL_ORDER: readonly LateralTechnique[] = [
  'six_hats',
  'scamper',
  'steelman_red_team',
  'po',
  'competing_hypotheses',
  'triz',
  'random_entry',
  'cognitive_bias_audit',
  'quantum_superposition',
  'keeper_test',
];

export const REMOVAL_CANDIDATES = [
  'criteria_based_analysis',
  'linguistic_forensics',
  'neural_state',
  'neuro_computational',
  'meta_learning',
  'yes_and',
  'design_thinking',
  'temporal_work',
  'cultural_integration',
  'reverse_benchmarking',
  'anecdotal_signal',
] as const satisfies readonly LateralTechnique[];

const featured = new Set<LateralTechnique>(FEATURED_TECHNIQUES);
const removalCandidates = new Set<LateralTechnique>(REMOVAL_CANDIDATES);

export function isFeatured(technique: LateralTechnique): boolean {
  return featured.has(technique);
}

export function isRemovalCandidate(technique: LateralTechnique): boolean {
  return removalCandidates.has(technique);
}

/**
 * The notice a plan carries for a technique discovery does not recommend, or
 * undefined for a featured one. Wording is shared so the plan warning and the
 * tool description say the same thing.
 */
export function unlistedNotice(technique: LateralTechnique): string | undefined {
  if (featured.has(technique)) return undefined;
  const base = `${technique} is not recommended by default since v3.2.0; it still runs when named.`;
  return removalCandidates.has(technique)
    ? `${base} v4 may remove it; tell us at github.com/uddhav/creative-thinking/issues if you rely on it.`
    : base;
}
