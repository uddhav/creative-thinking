export const CORE_TECHNIQUES = [
    'steelman_red_team',
    'competing_hypotheses',
    'keeper_test',
    'cognitive_bias_audit',
    'six_hats',
];
export const TRIAL_TECHNIQUES = [
    'triz',
    'po',
    'random_entry',
    'scamper',
    'quantum_superposition',
];
export const FEATURED_TECHNIQUES = [
    ...CORE_TECHNIQUES,
    ...TRIAL_TECHNIQUES,
];
/**
 * The order discovery tops up a thin set in, when a category's own picks
 * were all unlisted. Balanced on purpose: a perspective sweep, a generative
 * move and a critique come first, so a niche category gets a mixed set.
 * keeper_test comes late since it answers one question (keep or drop).
 */
export const FILL_ORDER = [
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
];
const featured = new Set(FEATURED_TECHNIQUES);
const removalCandidates = new Set(REMOVAL_CANDIDATES);
export function isFeatured(technique) {
    return featured.has(technique);
}
export function isRemovalCandidate(technique) {
    return removalCandidates.has(technique);
}
/**
 * The notice a plan carries for a technique discovery does not recommend, or
 * undefined for a featured one. Wording is shared so the plan warning and the
 * tool description say the same thing.
 */
export function unlistedNotice(technique) {
    if (featured.has(technique))
        return undefined;
    const base = `${technique} is not recommended by default since v3.2.0; it still runs when named.`;
    return removalCandidates.has(technique)
        ? `${base} v4 may remove it; tell us at github.com/uddhav/creative-thinking/issues if you rely on it.`
        : base;
}
//# sourceMappingURL=featured.js.map