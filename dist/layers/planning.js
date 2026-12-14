/**
 * Planning Layer
 * Creates structured workflows for thinking sessions
 */
import { randomUUID } from 'crypto';
import { lookupSequenceRow } from './planning/techniqueSequenceTable.js';
import { ExecutionGraphGenerator } from './planning/ExecutionGraphGenerator.js';
import { TelemetryCollector } from '../telemetry/TelemetryCollector.js';
import { PersonaResolver } from '../personas/PersonaResolver.js';
import { ValidationError } from '../errors/types.js';
import { ErrorCode } from '../errors/types.js';
import { HumanisticQualityCoverage } from './discovery/HumanisticQualityCoverage.js';
import { PersonaGuidanceInjector } from '../personas/PersonaGuidanceInjector.js';
import { DebateOrchestrator } from '../personas/DebateOrchestrator.js';
import { applyAssignedStimulus } from '../techniques/decks/assignment.js';
import { unlistedNotice } from '../techniques/featured.js';
// Create singleton instances to avoid per-call allocation
const personaResolver = new PersonaResolver();
export function planThinkingSession(input, sessionManager, techniqueRegistry) {
    const { problem, techniques, objectives, constraints, timeframe = 'thorough', executionMode = 'sequential', persona, personas, debateFormat, strictness, } = input;
    // Resolve persona for guidance injection.
    //
    // A persona that does not resolve is an ERROR, not a filter. This used to
    // drop it silently — `personas: ['rich_hickey', 'nobody_at_all']` returned a
    // single-voice plan with no debate keys and nothing naming the dropped
    // persona, so a caller asking for a debate got a monologue and no way to
    // know why. Duplicates collapse instead: two copies of one persona cannot
    // hold a debate with each other, and the pre-fix behaviour built two
    // byte-identical "voices" and called it one.
    let resolvedPersona = null;
    const resolvedPersonas = [];
    const resolveOrThrow = (name) => {
        const resolved = personaResolver.resolve(name);
        if (!resolved) {
            throw new ValidationError(ErrorCode.INVALID_FIELD_VALUE, `Unknown persona: '${name}'. Use a built-in id, an external catalog id, ` +
                `or the 'custom:' prefix for a generated persona.`, 'personas', { provided: name });
        }
        return resolved;
    };
    if (persona) {
        resolvedPersona = resolveOrThrow(persona);
    }
    if (personas && Array.isArray(personas)) {
        const seenIds = new Set();
        for (const p of personas) {
            const resolved = resolveOrThrow(p);
            if (seenIds.has(resolved.id))
                continue;
            seenIds.add(resolved.id);
            resolvedPersonas.push(resolved);
        }
        // In debate mode with multiple personas, use the first as the primary
        if (!resolvedPersona && resolvedPersonas.length > 0) {
            resolvedPersona = resolvedPersonas[0];
        }
    }
    // Generate unique plan ID
    const planId = `plan_${randomUUID()}`;
    // The published contract stays open-world (unknown strictness values are
    // accepted and echoed, never rejected) — but an unrecognized value gets a
    // warning, or a typo'd 'advisorry' would silently behave as the default
    // while the clean echo claimed it was honored. Same failure mode the crux
    // validator's comment names; different posture because this field is
    // deliberately open.
    const planWarnings = [];
    if (strictness !== undefined && strictness !== 'advisory' && strictness !== 'enforcing') {
        planWarnings.push(`strictness "${strictness}" is not a recognized level ('advisory' or 'enforcing') — the plan behaves as 'advisory'.`);
    }
    // A technique discovery no longer recommends still plans and runs (v3.2.0
    // changes no contract); the caller hears once per technique that it is
    // unlisted, and for the 11 lowest-ranked that v4 may remove it.
    for (const technique of new Set(techniques)) {
        const notice = unlistedNotice(technique);
        if (notice)
            planWarnings.push(notice);
    }
    // Sequence advice for each adjacent pair, in the caller's order (#240).
    // Read-only over `techniques`: this array is the caller's own and is the
    // same reference `plan.techniques` will hold, so nothing here may sort or
    // reorder it (the historical-note lookup below once did, in place, and the
    // workflow and the techniques field disagreed about the order).
    const sequenceAdvice = techniques.length > 1 ? buildSequenceAdvice(techniques) : undefined;
    for (const advice of sequenceAdvice ?? []) {
        if (advice.relation === 'AVOID_ADJACENT') {
            planWarnings.push(`${advice.pair[0]} then ${advice.pair[1]}: ${advice.note ?? 'measured as redundant when adjacent'} ` +
                `(${advice.citation}). Order kept; consider separating them or dropping one.`);
        }
    }
    // Build workflow for each technique
    const workflow = techniques.map((technique, techniqueIndex) => {
        const handler = techniqueRegistry.getHandler(technique);
        const info = handler.getTechniqueInfo();
        // No problem passed: plan-time guidance references it rather than
        // inlining it. See PLAN_TIME_PROBLEM_REFERENCE.
        const steps = generateStepsForTechnique(technique, info.totalSteps, handler, resolvedPersona);
        // Server-assigned entropy (P3): the stimulus is a plan-time value — drawn
        // once, seeded by planId, fixed for the plan's lifetime. The index keeps
        // repeated instances of one technique from sharing a draw.
        applyAssignedStimulus(technique, techniqueIndex, planId, steps);
        return {
            technique,
            steps,
            requiredInputs: getRequiredInputs(technique),
            expectedOutputs: getExpectedOutputs(technique),
            integrationPoints: techniques.length > 1 ? getIntegrationPoints(technique, techniques) : undefined,
        };
    });
    // Calculate total steps
    const totalSteps = workflow.reduce((sum, w) => sum + w.steps.length, 0);
    // Create integration strategy for multi-technique sessions
    const integrationStrategy = techniques.length > 1
        ? createIntegrationStrategy(techniques, timeframe, executionMode)
        : undefined;
    // Generate success metrics
    const successMetrics = generateSuccessMetrics(objectives, timeframe);
    // Create risk mitigation plan
    const riskMitigation = generateRiskMitigation(problem, constraints);
    // Assess flexibility
    const flexibilityAssessment = assessFlexibility(constraints);
    // Generate planning insights for memory context
    const planningInsights = {
        techniqueRationale: generateTechniqueRationale(techniques, problem, constraints),
        sequenceLogic: generateSequenceLogic(techniques, integrationStrategy),
        historicalNote: generateHistoricalNote(techniques, objectives),
    };
    // Generate complexity assessment
    const complexityAssessment = assessComplexity(techniques, constraints, totalSteps);
    // Generate execution graph for client-side parallel execution
    const executionGraph = ExecutionGraphGenerator.generateExecutionGraph(planId, problem, workflow);
    // Generate debate structure if multiple personas (debate mode)
    const isDebateMode = resolvedPersonas.length > 1;
    let debateStructure;
    if (isDebateMode) {
        const debateOrchestrator = new DebateOrchestrator();
        debateStructure = debateOrchestrator.createDebateStructure(problem, resolvedPersonas, techniqueRegistry, debateFormat || 'structured', techniques);
        // Every planId the debate structure advertises must be EXECUTABLE — these
        // were never saved, so executing any advertised persona/synthesis planId
        // failed (misdiagnosed as a workflow-order violation). Registered as
        // minimal plans so execute_thinking_step can run the debate the response
        // itself instructs the caller to run.
        const debatePlans = [...debateStructure.personaPlans, debateStructure.synthesisPlan];
        for (const debatePlan of debatePlans) {
            sessionManager.savePlan(debatePlan.planId, {
                planId: debatePlan.planId,
                problem: debatePlan.problem ?? problem,
                techniques: debatePlan.techniques,
                workflow: debatePlan.workflow,
                totalSteps: debatePlan.workflow.reduce((sum, w) => sum + w.steps.length, 0),
                executionMode: 'sequential',
                // Carried so a debate planned as 'enforcing' is strict on every
                // persona session, not only on the parent plan nobody executes.
                strictness,
                createdAt: Date.now(),
            });
        }
    }
    // Save plan
    const plan = {
        planId,
        problem,
        techniques,
        workflow,
        totalSteps,
        objectives,
        constraints,
        integrationStrategy,
        successMetrics,
        riskMitigation,
        flexibilityAssessment,
        createdAt: Date.now(),
        planningInsights,
        complexityAssessment,
        executionMode,
        strictness,
        sequenceAdvice,
        warnings: planWarnings.length > 0 ? planWarnings : undefined,
        executionGraph,
        personaContext: resolvedPersona || resolvedPersonas.length > 0
            ? {
                activePersonas: (resolvedPersonas.length > 0
                    ? resolvedPersonas
                    : resolvedPersona
                        ? [resolvedPersona]
                        : []).map(p => ({ id: p.id, name: p.name, tagline: p.tagline })),
                isDebateMode,
            }
            : undefined,
        qualityCoverage: HumanisticQualityCoverage.analyzeCoverage(techniques),
        debateOutline: isDebateMode && debateStructure
            ? {
                personaPlans: debateStructure.personaPlans.map((pp, i) => ({
                    personaId: resolvedPersonas[i].id,
                    planId: pp.planId,
                    techniques: pp.techniques,
                })),
                synthesisPlanId: debateStructure.synthesisPlan.planId,
            }
            : undefined,
        parallelPlans: debateStructure
            ? [...debateStructure.personaPlans, debateStructure.synthesisPlan]
            : undefined,
        coordinationStrategy: debateStructure?.coordinationStrategy,
    };
    sessionManager.savePlan(planId, plan);
    // Track recommendation effectiveness if we have stored recommendations
    const telemetry = TelemetryCollector.getInstance();
    const lastRecommendations = sessionManager.getLastRecommendations(problem);
    if (lastRecommendations && lastRecommendations.length > 0) {
        // Track each selected technique against recommendations
        techniques.forEach(selectedTechnique => {
            telemetry
                .trackTechniqueRecommendation(planId, lastRecommendations, selectedTechnique)
                .catch(error => console.error('[Planning] Failed to track recommendation effectiveness:', error));
        });
        // Clear recommendations after tracking
        sessionManager.clearLastRecommendations(problem);
    }
    // Track technique pairs for complementarity learning
    if (techniques.length > 1) {
        for (let i = 0; i < techniques.length - 1; i++) {
            telemetry
                .trackTechniquePair(planId, techniques[i], techniques[i + 1])
                .catch(error => console.error('[Planning] Failed to track technique pair:', error));
        }
    }
    return plan;
}
/**
 * Stands in for the problem when guidance is generated at PLAN time.
 *
 * Handlers interpolate whatever they are given, so passing a reference phrase
 * yields "Excavate the decision history for the problem stated in this plan"
 * without any rewriting of interpolated output. The plan carries the problem
 * once at plan scope; this phrase points at it.
 *
 * Execute time still passes the real problem — `ExecutionResponseBuilder`
 * regenerates guidance per step — so the text a caller actually acts on names
 * the problem concretely. That also keeps the evals interpolation ratchet
 * meaningful: it measures `handler.getStepGuidance(step, PROBLEM_SENTINEL)`
 * directly, so handlers must still interpolate, and this changes only what the
 * planning layer hands them.
 */
const PLAN_TIME_PROBLEM_REFERENCE = 'the problem stated in this plan';
function generateStepsForTechnique(technique, totalSteps, handler, persona) {
    const steps = [];
    for (let i = 1; i <= totalSteps; i++) {
        let guidance = handler.getStepGuidance(i, PLAN_TIME_PROBLEM_REFERENCE);
        // Inject persona guidance if active (using static method)
        if (persona) {
            guidance = PersonaGuidanceInjector.injectGuidance(guidance, persona, i, totalSteps);
        }
        // Add path indicators for SCAMPER
        if (technique === 'scamper' && 'getAction' in handler && 'getAllActions' in handler) {
            const scamperHandler = handler;
            const action = scamperHandler.getAction(i);
            const actions = scamperHandler.getAllActions();
            const actionInfo = actions[action];
            if (actionInfo) {
                // Add path indicator to guidance
                const indicator = actionInfo.commitmentLevel === 'irreversible'
                    ? '🔒'
                    : actionInfo.commitmentLevel === 'high'
                        ? '🔒'
                        : '🔄';
                guidance = `${indicator} ${guidance}`;
            }
        }
        steps.push({
            stepNumber: i,
            description: guidance,
            expectedOutput: getExpectedOutputForStep(technique, i),
            criticalLens: getCriticalLensForStep(technique, i),
            risks: getRisksForStep(technique, i),
            successCriteria: getSuccessCriteriaForStep(technique, i),
        });
    }
    return steps;
}
function getRequiredInputs(technique) {
    const inputs = {
        six_hats: ['Problem statement', 'Context'],
        po: ['Initial assumptions', 'Constraints'],
        random_entry: ['Random stimulus source', 'Problem focus'],
        scamper: ['Current solution/product', 'Modification goals'],
        concept_extraction: ['Success examples', 'Target domain'],
        yes_and: ['Initial idea', 'Collaboration mindset'],
        design_thinking: ['User context', 'Resources available'],
        triz: ['Technical contradiction', 'System constraints'],
        neural_state: ['Current mental state', 'Focus area'],
        temporal_work: ['Time constraints', 'Flexibility needs'],
        cultural_integration: ['Cultural contexts', 'Respect guidelines'],
        collective_intel: ['Knowledge sources', 'Integration goals'],
        paradoxical_problem: ['Contradictory requirements', 'Path histories'],
        neuro_computational: ['Problem complexity', 'Computational resources'],
    };
    return inputs[technique] || ['Problem statement'];
}
function getExpectedOutputs(technique) {
    const outputs = {
        six_hats: ['Multi-perspective analysis', 'Balanced decision', 'Risk assessment'],
        po: ['Breakthrough concepts', 'Challenge to assumptions'],
        random_entry: ['Novel connections', 'Unexpected solutions'],
        scamper: ['Modified solutions', 'Innovation paths'],
        concept_extraction: ['Abstracted principles', 'Transfer applications'],
        yes_and: ['Enhanced ideas', 'Collaborative solutions'],
        design_thinking: ['User-centered solution', 'Tested prototype'],
        triz: ['Resolved contradiction', 'Innovative solution'],
        neural_state: ['Optimized thinking state', 'Integrated insights'],
        temporal_work: ['Time-aware design', 'Flexible implementation'],
        cultural_integration: ['Culturally adaptive solution', 'Respectful integration'],
        collective_intel: [
            'Combinations that hold across disagreeing sources',
            'A collective view with its dissent named, not averaged away',
        ],
        disney_method: ['Implementable vision', 'Practical plan', 'Risk-aware solution'],
        nine_windows: [
            'Multi-dimensional understanding',
            'System evolution insights',
            'Path dependencies mapped',
        ],
        paradoxical_problem: [
            'Transcendent resolution',
            'Path-aware synthesis',
            'Validated non-ergodic solution',
        ],
        quantum_superposition: [
            'Quantum-inspired solution',
            'Superposition insights',
            'Collapsed optimal state',
        ],
        temporal_creativity: ['Time-aware innovation', 'Historical patterns', 'Future-proof design'],
        meta_learning: ['Cross-technique synthesis', 'Pattern recognition', 'Strategic adaptation'],
        biomimetic_path: [
            'Adaptive biological solution',
            'Evolutionary optimization',
            'Nature-inspired resilience',
        ],
        first_principles: [
            'Fundamental components identified',
            'Core truths established',
            'Assumption-free innovation',
        ],
        neuro_computational: [
            'Neural-computational hybrid solution',
            'Pattern synthesis insights',
            'Optimized creative output',
            'Convergence metrics achieved',
        ],
        cultural_creativity: [
            'Cross-cultural creative synthesis',
            'Diverse perspective integration',
            'Cultural bridge innovations',
            'Inclusive creative solutions',
        ],
        reverse_benchmarking: [
            'Universal competitor weaknesses mapped',
            'Counter-positioning strategies identified',
            'Differentiation opportunities synthesized',
        ],
        context_reframing: [
            'Decision environment mapped',
            'Alternative contextual frames generated',
            'Context-driven solution designed',
        ],
        perception_optimization: [
            'Perception-reality gaps identified',
            'Psychological value opportunities mapped',
            'Perception-optimized solution designed',
        ],
        anecdotal_signal: [
            'Outlier stories collected and assessed',
            'Signal patterns identified from anecdotes',
            'Early indicators and scalability evaluated',
        ],
        cognitive_bias_audit: [
            'Standard psychological tendencies corrupting the judgment identified',
            'Lollapalooza confluence of stacking tendencies detected',
            'Inverted, disconfirmation-tested, debiased decision',
        ],
        keeper_test: [
            'The incumbent named, with what a further period of keeping it costs',
            'A yes or no on re-acquiring it at the current price',
            'A verdict with an owner and the tripwire that reopens it',
        ],
        latticework: [
            'Problem examined through multiple disciplinary lenses',
            'Cross-disciplinary agreements, conflicts, and confluences synthesized',
            'Decision committed with an explicit margin of safety',
        ],
        steelman_red_team: [
            'The opposing case stated strongly enough that a named holder would sign it',
            'Ranked failure modes from a named adversary, each with an earliest observable',
            'A disposition with amendments, owners, and the objections knowingly accepted',
        ],
    };
    return outputs[technique] || ['Solution options'];
}
function getIntegrationPoints(technique, allTechniques) {
    const points = [];
    // Six Hats can integrate with everything at black hat step
    if (technique === 'six_hats' && allTechniques.includes('scamper')) {
        points.push({
            withTechnique: 'scamper',
            atStep: 5, // Black hat
            purpose: 'Risk assessment of modifications',
        });
    }
    // Design Thinking can integrate at test phase
    if (technique === 'design_thinking' && allTechniques.includes('po')) {
        points.push({
            withTechnique: 'po',
            atStep: 5, // Test
            purpose: 'Challenge prototype assumptions',
        });
    }
    return points.length > 0 ? points : undefined;
}
/**
 * How the plan's techniques fit together.
 *
 * The approach follows the caller's executionMode, the same field the plan
 * returns and the execution graph is built for. It used to follow timeframe
 * alone, so the default thorough plan with executionMode 'parallel' answered
 * "sequential" one field away from "parallel" (seen in the first Phase 1
 * sessions, Dec 13 2026). Timeframe decides only when the caller left the
 * choice to the server ('auto').
 */
function createIntegrationStrategy(techniques, timeframe, executionMode) {
    const parallel = executionMode === 'parallel' || (executionMode === 'auto' && timeframe === 'quick');
    if (parallel) {
        return {
            approach: 'parallel',
            syncPoints: [1, Math.ceil(techniques.length / 2), techniques.length],
        };
    }
    // For thorough sessions, use sequential with decision gates
    return {
        approach: 'sequential',
        decisionGates: techniques.map((tech, index) => ({
            afterStep: index + 1,
            criteria: `Sufficient insights from ${tech}`,
            options: ['Continue to next technique', 'Iterate current technique', 'Skip remaining'],
        })),
    };
}
/**
 * Success criteria for the plan.
 *
 * A caller's own objectives come first and by name. This function received
 * `objectives` and used them only to keyword-match 'innovative' / 'practical'
 * / 'consensus' and append MORE generic strings, so four specific objectives
 * produced four criteria mentioning none of them — the plan echoed the
 * objectives back under `objectives` and then measured something else.
 *
 * The generic metrics still appear, after the caller's, because they cover
 * ground an objective usually does not state (risks, problem clarity). When no
 * objectives are supplied they are all there is.
 */
function generateSuccessMetrics(objectives, timeframe) {
    const declared = (objectives ?? [])
        .map(objective => objective.trim())
        .filter(objective => objective.length > 0)
        .map(objective => `Objective met: ${objective}`);
    const baseMetrics = [
        'Generated at least 3 viable solutions',
        'Identified and addressed key risks',
        'Achieved clarity on problem definition',
    ];
    if (timeframe === 'thorough') {
        baseMetrics.push('Thorough analysis from all angles');
    }
    return [...declared, ...baseMetrics];
}
function generateRiskMitigation(problem, constraints) {
    const mitigations = [];
    // Always include cognitive overload risk
    mitigations.push({
        risk: 'Cognitive overload from complex problem',
        mitigation: 'Take breaks between techniques, use visual aids',
        triggerIndicators: ['Confusion', 'Fatigue', 'Circular thinking'],
    });
    // Add constraint-based risks
    if (constraints) {
        if (constraints.some(c => c.toLowerCase().includes('time'))) {
            mitigations.push({
                risk: 'Time pressure reducing quality',
                mitigation: 'Focus on high-impact techniques first',
                triggerIndicators: ['Rushed decisions', 'Skipping steps'],
            });
        }
        if (constraints.some(c => c.toLowerCase().includes('stakeholder'))) {
            mitigations.push({
                risk: 'Stakeholder resistance to novel solutions',
                mitigation: 'Include stakeholder perspectives early',
                triggerIndicators: ['Pushback', 'Concerns about feasibility'],
            });
        }
    }
    return mitigations;
}
function assessFlexibility(constraints) {
    let score = 1.0; // Start with full flexibility
    const escapeRoutes = [];
    if (constraints) {
        // Each constraint reduces flexibility
        score -= constraints.length * 0.1;
        // Hard constraints reduce more
        constraints.forEach(c => {
            if (c.toLowerCase().includes('must') || c.toLowerCase().includes('cannot')) {
                score -= 0.1;
            }
        });
    }
    score = Math.max(0.1, Math.min(1.0, score)); // Clamp between 0.1 and 1.0
    // Generate escape routes based on flexibility
    if (score < 0.4) {
        escapeRoutes.push('Consider relaxing non-critical constraints');
        escapeRoutes.push('Break problem into smaller, more flexible parts');
        escapeRoutes.push('Seek alternative problem framing');
    }
    return {
        score,
        optionGenerationRecommended: score < 0.4,
        escapeRoutes,
    };
}
function getExpectedOutputForStep(technique, step) {
    // Technique-specific expected outputs
    const outputs = {
        six_hats: {
            1: 'Clear process definition and objectives',
            2: 'Comprehensive fact gathering',
            3: 'Emotional landscape mapping',
            4: 'Positive possibilities identified',
            5: 'Critical risks and obstacles listed',
            6: 'Creative solutions generated',
            7: 'Path dependency analysis',
        },
        scamper: {
            1: 'Substitution options',
            2: 'Combination possibilities',
            3: 'Adaptation strategies',
            4: 'Modification ideas',
            5: 'Alternative uses',
            6: 'Elements to eliminate',
            7: 'Reversal concepts',
            8: 'Parameters worth varying',
        },
        disney_method: {
            1: 'Bold vision without constraints',
            2: 'Concrete implementation plan',
            3: 'Risk mitigation strategies',
        },
        nine_windows: {
            1: 'Past sub-system analysis',
            2: 'Past system evolution',
            3: 'Past environmental factors',
            4: 'Current component state',
            5: 'Current system analysis',
            6: 'Current environment mapping',
            7: 'Future component possibilities',
            8: 'Future system scenarios',
            9: 'Future environmental changes',
        },
        quantum_superposition: {
            1: 'Multiple contradictory solution states generated',
            2: 'State interactions mapped: reinforcement, cancellation, dependencies, trajectory',
            3: 'Measurement context defined',
            4: 'One state committed to, the rest explicitly stood down, salvage named and the collapse priced',
        },
        temporal_creativity: {
            1: 'Decision history excavated with patterns',
            2: 'Current state and constraints mapped',
            3: 'Future paths projected across timelines',
            4: 'Temporal options created',
            5: 'Strategy refined with lessons',
            6: 'Insights integrated preserving flexibility',
        },
        paradoxical_problem: {
            1: 'Paradox identified with path origins traced',
            2: 'Parallel solutions developed independently',
            3: 'Transcendent synthesis achieved',
            4: 'Resolution validated across contexts',
        },
        meta_learning: {
            1: 'Successful patterns recognized across techniques',
            2: 'Learning history accumulated with affinity matrix',
            3: 'Strategy adaptations evolved from patterns',
            4: 'Meta-synthesis generated for improved integration',
        },
        biomimetic_path: {
            1: 'Threat patterns identified with adaptive responses',
            2: 'Solution mutations generated with fitness criteria',
            3: 'Symbiotic relationships mapped with resource flows',
            4: 'Swarm behaviors emerged with collective patterns',
            5: 'Resilience mechanisms built with redundancy',
            6: 'Integrated biological solution synthesized',
        },
        first_principles: {
            1: 'Problem deconstructed into fundamental components',
            2: 'Fundamental truths and laws identified',
            3: 'All assumptions challenged and eliminated',
            4: 'Solution reconstructed from fundamentals only',
            5: 'Revolutionary breakthrough synthesized',
        },
        neuro_computational: {
            1: 'Network representation mapped: components that hold, transform, route and gate state',
            2: 'Diverse solution patterns generated, with constructive/destructive interference analyzed',
            3: 'Computational models synthesized from neural patterns',
            4: 'Optimization cycles completed with convergence ratings',
            5: 'Search reported: converged or plateaued, local optimum assessed, unexplored regions named',
        },
        reverse_benchmarking: {
            1: 'Universal competitor weaknesses mapped',
            2: 'Root cause patterns identified across failures',
            3: 'Counter-positioning strategies developed',
            4: 'Differentiation advantages validated',
            5: 'Implementation roadmap synthesized',
        },
        context_reframing: {
            1: 'Current decision environment mapped',
            2: 'Alternative contextual frames generated',
            3: 'Frame impact on behavior analyzed',
            4: 'Optimal contextual redesign selected',
            5: 'Context-driven solution synthesized',
        },
        perception_optimization: {
            1: 'Perception-reality gaps mapped across dimensions',
            2: 'Psychological value levers identified',
            3: 'Perception optimization strategies generated',
            4: 'Low-cost high-impact interventions designed',
            5: 'Perception-optimized solution synthesized',
        },
        anecdotal_signal: {
            1: 'Outlier stories and edge cases collected',
            2: 'Signal strength assessed against noise',
            3: 'Divergence patterns from mainstream analyzed',
            4: 'Early indicators of emerging trends identified',
            5: 'Scalability potential of signals evaluated',
            6: 'Signal synthesis and actionable insights generated',
        },
        cognitive_bias_audit: {
            1: 'Specific judgment and tentative conclusion framed',
            2: 'Incentive forces on self and advisors mapped',
            3: 'Ego, denial, and commitment defenses surfaced',
            4: 'Social-proof, authority, and reciprocation pressures scanned',
            5: 'Deprival super-reaction and scarcity overreactions checked',
            6: 'Perception, association, and base-rate distortions identified',
            7: 'Lollapalooza confluence of stacking tendencies detected',
            8: 'Judgment inverted and disconfirming evidence hunted',
            9: 'Antidotes applied and debiased decision committed',
        },
        keeper_test: {
            1: 'Incumbent named, its edges drawn, and the per-period cost of keeping it',
            2: 'Original purpose reconstructed and tested for whether it is still live',
            3: 'A plain yes or no on taking it on today, with the flip condition named',
            4: 'Carrying, switching and opportunity cost separated; sunk cost struck out',
            5: 'Verdict committed with an owner and the tripwire that forces a re-decision',
        },
        latticework: {
            1: 'Problem framed and the instinctive one-model bias named',
            2: 'Physics and engineering lens applied (equilibrium, feedback, common-mode failure)',
            3: 'Biology and evolution lens applied (competition, selection, carrying capacity)',
            4: 'Psychology lens applied (incentives and misjudgment tendencies)',
            5: 'Economics and math lens applied (scale, compounding, base rates, inversion)',
            6: 'Lattice synthesized: agreements, conflicts, and confluences identified',
            7: 'Decision committed with an explicit margin of safety',
        },
        steelman_red_team: {
            1: 'Target stated in a form someone could disagree with, plus your position and the stake',
            2: 'The opposing case built at its strongest, with agreements and concessions named',
            3: 'Gate: a named holder identified and asked whether they would sign your version',
            4: 'A concrete adversary appointed, with motive, budget, and what they know about you',
            5: 'Ranked failure modes, cheapest attack first, each with its earliest observable',
            6: 'Gate: independence assessed and at least one decision-changing finding named',
            7: 'Disposition committed, amendments owned, and accepted objections put on record',
        },
    };
    return outputs[technique]?.[step] || 'Insights and ideas related to the step focus';
}
function getCriticalLensForStep(technique, step) {
    if (technique === 'six_hats' && step === 5) {
        return 'Focus on identifying all possible failure modes and Black Swan events';
    }
    if (technique === 'design_thinking' && step === 5) {
        return 'Look specifically for edge cases and unexpected user behaviors';
    }
    if (technique === 'scamper' && step === 6) {
        return 'Consider unintended consequences of elimination';
    }
    return undefined;
}
function getRisksForStep(technique, step) {
    if (technique === 'scamper') {
        switch (step) {
            case 2: // Combine
                return ['High commitment - Difficult to reverse', 'Loss of modularity'];
            case 6: // Eliminate
                return ['⚠️ IRREVERSIBLE ACTION - Cannot be undone', 'Loss of essential features'];
            default:
                return undefined;
        }
    }
    if (technique === 'po' && step === 1) {
        return ['Provocation too extreme to extract value', 'Getting stuck in absurdity'];
    }
    if (technique === 'design_thinking' && step === 5) {
        return ['Edge cases not discovered', 'Unexpected user behaviors'];
    }
    if (technique === 'six_hats' && step === 5) {
        return ['Overlooking critical risks', 'Analysis paralysis', 'Excessive pessimism'];
    }
    if (technique === 'triz' && step === 1) {
        return ['Misidentifying the core contradiction', 'Oversimplifying complex problems'];
    }
    if (technique === 'temporal_work' && step === 1) {
        return ['Over-optimization can reduce adaptability', 'Missing hidden time constraints'];
    }
    if (technique === 'temporal_work' && step === 5) {
        return ['Early rushing creates quality ceiling', 'Escape routes not tested'];
    }
    if (technique === 'neural_state' && step === 1) {
        return ['Individual variation in neural patterns', 'Misidentifying dominant network'];
    }
    if (technique === 'neural_state' && step === 2) {
        return ['Avoid forced switching that disrupts flow', 'Over-scheduling cognitive states'];
    }
    if (technique === 'collective_intel' && step === 1) {
        return ['Source bias awareness', 'Echo chamber effects'];
    }
    if (technique === 'collective_intel' && step === 3) {
        return ['Pattern projection bias', 'False pattern recognition'];
    }
    if (technique === 'cultural_integration' && step === 1) {
        return ['Cultural sensitivity required', 'Avoiding stereotypes'];
    }
    if (technique === 'cultural_integration' && step === 3) {
        return ['Maintain authenticity', 'Avoid cultural appropriation'];
    }
    if (technique === 'paradoxical_problem') {
        switch (step) {
            case 1:
                return [
                    'Misidentifying surface paradox instead of root contradiction',
                    'Assuming ergodic conditions',
                ];
            case 2:
                return ['Premature integration attempts', 'Path incompatibility overlooked'];
            case 3:
                return ['False synthesis that just hides the paradox', 'Creating new contradictions'];
            case 4:
                return ['Insufficient context testing', 'Edge cases breaking resolution'];
        }
    }
    if (technique === 'biomimetic_path') {
        switch (step) {
            case 1:
                return ['Over-fitting to specific biological model', 'Missing relevant threat patterns'];
            case 2:
                return ['Excessive mutation disrupting stability', 'Selection criteria too narrow'];
            case 3:
                return ['Forcing unnatural symbiosis', 'Resource competition imbalance'];
            case 4:
                return ['Swarm rules too simplistic', 'Emergent behavior unpredictable'];
            case 5:
                return ['Redundancy creating inefficiency', 'Over-engineering resilience'];
            case 6:
                return ['Biological metaphor limiting practical implementation', 'Context mismatch'];
        }
    }
    if (technique === 'first_principles') {
        switch (step) {
            case 1:
                return ['Over-decomposition losing system properties', 'Missing emergent behaviors'];
            case 2:
                return ['Mistaking assumptions for fundamentals', 'Missing domain-specific truths'];
            case 3:
                return ['Eliminating necessary constraints', 'Analysis paralysis from over-questioning'];
            case 4:
                return ['Over-simplification missing requirements', 'Ignoring practical constraints'];
            case 5:
                return ['Solution too radical for adoption', 'Missing implementation pathway'];
        }
    }
    return undefined;
}
function getSuccessCriteriaForStep(technique, step) {
    const criteria = {
        six_hats: {
            1: ['Clear objectives defined', 'Process understood by all'],
            2: ['Key facts identified', 'Information gaps noted'],
            6: ['At least 3 creative ideas generated', 'Ideas are genuinely different'],
        },
        design_thinking: {
            1: ['User needs understood', 'Empathy established'],
            3: ['Diverse ideas generated', 'Quantity over quality achieved'],
            5: ['User feedback collected', 'Iterations identified'],
        },
    };
    return criteria[technique]?.[step];
}
/**
 * What each technique is in the plan for, one phrase each.
 *
 * Typed over every technique so a new one cannot ship without a phrase. Before
 * v3.3.0 this listed 14 of 32 and fell back to "creative exploration", so the
 * critique techniques discovery now leads with (steelman_red_team,
 * competing_hypotheses, cognitive_bias_audit) were described as the opposite
 * of what they do (seen in the first Phase 1 sessions, Dec 13 2026).
 */
const TECHNIQUE_REASONS = {
    six_hats: 'systematic exploration from multiple perspectives',
    po: 'provocative thinking to break conventional boundaries',
    random_entry: 'lateral connections through unexpected stimuli',
    scamper: 'structured modifications with path dependency awareness',
    concept_extraction: 'learning from successful patterns',
    yes_and: 'collaborative building on ideas',
    design_thinking: 'human-centered problem solving',
    triz: 'contradiction resolution through inventive principles',
    neural_state: 'cognitive optimization for creative thinking',
    temporal_work: 'time-aware design with flexibility',
    collective_intel: 'wisdom synthesis from multiple sources',
    disney_method: 'moving ideas through dreamer, realist and critic roles',
    nine_windows: 'mapping the problem across time and system levels',
    quantum_superposition: 'holding contradictory options open before committing',
    temporal_creativity: 'learning from decision history and timing',
    paradoxical_problem: 'transcending contradictions through path analysis',
    meta_learning: 'learning from patterns across techniques',
    biomimetic_path: 'borrowing strategies from biological systems',
    first_principles: 'rebuilding from fundamental truths',
    cultural_integration: 'culturally adaptive solutions',
    neuro_computational: 'hybrid neural-computational creativity generation',
    criteria_based_analysis: 'checking a claim against its evidence',
    linguistic_forensics: 'reading communication patterns for hidden signals',
    competing_hypotheses: 'testing rival explanations against the evidence',
    reverse_benchmarking: 'finding where every competitor falls short',
    context_reframing: 'changing the decision context instead of persuading',
    perception_optimization: 'raising perceived value beyond what metrics show',
    anecdotal_signal: 'reading outlier stories as early signals',
    cognitive_bias_audit: 'auditing the decision for named cognitive biases',
    latticework: 'checking the problem against several mental models',
    keeper_test: 'deciding whether to keep or drop what is under review',
    steelman_red_team: 'building the strongest opposing case and attacking the plan',
};
/**
 * Generate technique rationale for memory context
 */
function generateTechniqueRationale(techniques, problem, constraints) {
    const reasons = techniques.map(t => TECHNIQUE_REASONS[t] ?? t).join(', ');
    const constraintText = constraints && constraints.length > 0
        ? ` while respecting ${constraints.length} constraint${constraints.length > 1 ? 's' : ''}`
        : '';
    return `Selected for ${reasons}${constraintText}`;
}
/**
 * Generate sequence logic explanation
 */
function generateSequenceLogic(techniques, integrationStrategy) {
    if (techniques.length === 1) {
        return 'Single technique approach for focused exploration';
    }
    // Use integration strategy if provided
    const strategyText = integrationStrategy
        ? ` (${integrationStrategy.approach} approach${integrationStrategy.syncPoints ? ' with sync points' : ''})`
        : '';
    const hasUnderstanding = techniques.some(t => ['six_hats', 'design_thinking'].includes(t));
    const hasGeneration = techniques.some(t => ['po', 'random_entry', 'scamper', 'yes_and'].includes(t));
    const hasIntegration = techniques.some(t => ['triz', 'collective_intel'].includes(t));
    const phases = [];
    if (hasUnderstanding)
        phases.push('understanding');
    if (hasGeneration)
        phases.push('generation');
    if (hasIntegration)
        phases.push('integration');
    if (phases.length > 1) {
        return `Sequenced through ${phases.join(' → ')} phases to maximize creative flow while preserving optionality${strategyText}`;
    }
    return `Techniques ordered to build on each other's insights${strategyText}`;
}
/**
 * One entry per adjacent pair, in the caller's order. Every pair gets an
 * entry: an empty array would read as "checked and clean", and NEUTRAL by
 * absence is not that. The same technique twice is NEUTRAL too, with a note,
 * because nothing measures a technique against itself.
 */
function buildSequenceAdvice(techniques) {
    const advice = [];
    for (let i = 0; i + 1 < techniques.length; i++) {
        const pair = [techniques[i], techniques[i + 1]];
        if (pair[0] === pair[1]) {
            advice.push({
                pair,
                position: i,
                relation: 'NEUTRAL',
                evidence: 'none',
                note: 'Same technique repeated; nothing measures a technique against itself.',
            });
            continue;
        }
        const row = lookupSequenceRow(pair[0], pair[1]);
        advice.push(row
            ? {
                pair,
                position: i,
                relation: row.relation,
                evidence: 'measured',
                citation: row.citation,
                note: row.note,
            }
            : { pair, position: i, relation: 'NEUTRAL', evidence: 'none' });
    }
    return advice;
}
/**
 * Generate historical note about similar workflows
 */
function generateHistoricalNote(techniques, objectives) {
    const techniquePatterns = {
        // Keys are the technique ids sorted and comma-joined, because that is how
        // the lookup builds them. Two of these were written in unsorted order —
        // 'six_hats,scamper' and 'triz,scamper' — so they could never match and
        // their notes had never once been emitted.
        //
        // Descriptions of what each pairing does, not outcome claims: nothing
        // measured these, and `sequenceAdvice` on the same response cites what
        // was measured. "Has proven effective" was rewritten out (#240).
        'scamper,six_hats': 'This combination approaches product improvements by balancing systematic analysis with creative modifications',
        'design_thinking,po': 'Pairing empathy with provocation looks for hidden user needs',
        'scamper,triz': 'Technical contradiction resolution followed by systematic modification aims at robust innovations',
        'random_entry,yes_and': 'Random stimuli enhanced through collaborative building aims at unexpected connections',
    };
    // Copy before sorting. `Array.prototype.sort` is in place, and this array is
    // the caller's own — so building a lookup key here silently reordered it, and
    // with it `plan.techniques`, which holds the same reference. The plan's
    // workflow kept the requested order, so the two disagreed: a caller that
    // iterated its own array after planning walked the techniques in the wrong
    // order and had every call after the first block rejected.
    const key = [...techniques].sort().join(',');
    const pattern = techniquePatterns[key];
    if (pattern) {
        return pattern;
    }
    // Generate generic historical note
    const objectiveText = objectives && objectives.length > 0 ? ` for ${objectives[0].toLowerCase()}` : '';
    return `This ${techniques.length}-technique workflow creates comprehensive exploration${objectiveText}`;
}
/**
 * Assess complexity of the planned workflow
 */
function assessComplexity(techniques, constraints, totalSteps) {
    const techniqueCount = techniques.length;
    const constraintCount = constraints?.length || 0;
    const stepCount = totalSteps || 0;
    // Calculate complexity score
    let score = 0;
    if (techniqueCount > 2)
        score += 2;
    else if (techniqueCount > 1)
        score += 1;
    if (constraintCount > 3)
        score += 2;
    else if (constraintCount > 1)
        score += 1;
    if (stepCount > 20)
        score += 2;
    else if (stepCount > 10)
        score += 1;
    // Determine level and suggestion
    if (score >= 4) {
        return {
            level: 'high',
            suggestion: 'This multi-phase plan could benefit from sequential thinking to manage dependencies and ensure systematic progress',
        };
    }
    else if (score >= 2) {
        return {
            level: 'medium',
            suggestion: undefined,
        };
    }
    else {
        return {
            level: 'low',
            suggestion: undefined,
        };
    }
}
//# sourceMappingURL=planning.js.map