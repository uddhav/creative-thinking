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
export declare const CORE_TECHNIQUES: readonly ["steelman_red_team", "competing_hypotheses", "keeper_test", "cognitive_bias_audit", "six_hats"];
export declare const TRIAL_TECHNIQUES: readonly ["triz", "po", "random_entry", "scamper", "quantum_superposition"];
export declare const FEATURED_TECHNIQUES: readonly LateralTechnique[];
/**
 * The order discovery tops up a thin set in, when a category's own picks
 * were all unlisted. Balanced on purpose: a perspective sweep, a generative
 * move and a critique come first, so a niche category gets a mixed set.
 * keeper_test comes late since it answers one question (keep or drop).
 */
export declare const FILL_ORDER: readonly LateralTechnique[];
export declare const REMOVAL_CANDIDATES: readonly ["criteria_based_analysis", "linguistic_forensics", "neural_state", "neuro_computational", "meta_learning", "yes_and", "design_thinking", "temporal_work", "cultural_integration", "reverse_benchmarking", "anecdotal_signal"];
export declare function isFeatured(technique: LateralTechnique): boolean;
export declare function isRemovalCandidate(technique: LateralTechnique): boolean;
/**
 * The notice a plan carries for a technique discovery does not recommend, or
 * undefined for a featured one. Wording is shared so the plan warning and the
 * tool description say the same thing.
 */
export declare function unlistedNotice(technique: LateralTechnique): string | undefined;
//# sourceMappingURL=featured.d.ts.map