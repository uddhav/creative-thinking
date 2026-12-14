/** Cap per step (st-1): findings beyond this are dropped, never truncated mid-object. */
const MAX_FINDINGS_PER_STEP = 10;
/**
 * Field-presence gates, verified row by row (rule 2 above):
 * - steelman_red_team step 3 "Ideological Turing Test": guidance asks for the
 *   named holders as `opposingHolders`, a schema-declared steelman field.
 *   Enforced: a case nobody holds is one the plan was always going to beat.
 * - steelman_red_team step 5 "Run the Attack": guidance asks for the attack's
 *   findings as `failureModes`, a schema-declared shared risk field. Until
 *   v3.3.0 the guidance asked for the findings without naming the field, and
 *   in the first two Phase 1 sessions this row fired both times and was
 *   addressed neither time, while steps 3 and 6, which name their fields in
 *   the step text, were sent 4 of 4. Name the field in the step text; an
 *   after-the-fact advisory is not where a caller learns what to send.
 * - steelman_red_team step 6 "Independence and Consequence Check": guidance
 *   asks for the decision-changing findings as `decisiveFindings`, a
 *   schema-declared steelman field. Enforced: findings that could not change
 *   the decision make the red team theatre. "None could, because …" is a
 *   valid entry, so a robust target is not refused.
 *
 * A v3.1.1 probe ran all 7 steelman steps in enforcing mode with no named
 * holder and no consequence; every step completed and only step 5 drew an
 * advisory. The two enforced rows close that.
 */
const FIELD_GATES = {
    steelman_red_team: {
        3: [
            {
                field: 'opposingHolders',
                min: 1,
                enforced: true,
                message: 'Ideological Turing Test recorded no opposingHolders: name the people or groups who ' +
                    'actually hold the opposing view. A case no one is named as holding is one you ' +
                    'invented, and you were always going to beat it.',
            },
        ],
        5: [
            {
                field: 'failureModes',
                min: 1,
                message: 'Run the Attack recorded no failureModes entries — an attack whose failure modes are ' +
                    'not named as data cannot be verified in step 6 or routed into later techniques.',
            },
        ],
        6: [
            {
                field: 'decisiveFindings',
                min: 1,
                enforced: true,
                message: 'Consequence Check recorded no decisiveFindings: name each finding that, if true, ' +
                    'changes the decision, and who can make the change. If none could, send one entry ' +
                    'saying so and why the target is robust.',
            },
        ],
    },
};
/**
 * Every field-gate row as (technique, step, field), for the parity test that
 * holds rule 2: each gated field must be named in its step's guidance text.
 */
export function listFieldGates() {
    return Object.entries(FIELD_GATES).flatMap(([technique, steps]) => Object.entries(steps ?? {}).flatMap(([step, gates]) => gates.map(gate => ({
        technique: technique,
        step: Number(step),
        field: String(gate.field),
        enforced: gate.enforced === true,
    }))));
}
function countOf(value) {
    return Array.isArray(value) ? value.length : value !== undefined ? 1 : 0;
}
/**
 * The first enforced field gate this step fails, or undefined. Same predicate
 * as the advisory finding (field presence only, never the output text), so a
 * step refused under strict order is exactly a step that draws the finding
 * under advisory.
 */
export function failedEnforcedFieldGate(input, techniqueLocalStep) {
    const gates = FIELD_GATES[input.technique]?.[techniqueLocalStep] ?? [];
    const failed = gates.find(gate => gate.enforced && countOf(input[gate.field]) < gate.min);
    return failed ? { field: String(failed.field), message: failed.message } : undefined;
}
/**
 * One wording for the numbering verdict on both channels: the advisory finding
 * here and the strict refusal in strictStepOrder.ts. Both remedies are named
 * because re-sending in the caller's own convention does not clear it: the
 * same pairing produces the same verdict every time.
 */
export function describeNumberingMismatch(technique, techniqueLocalStep, mismatch) {
    const { counted, counterStep, techniqueSteps, planTotal, stepsBefore } = mismatch;
    const localForm = `currentStep ${techniqueLocalStep} with totalSteps ${techniqueSteps}`;
    const planForm = `currentStep ${techniqueLocalStep + stepsBefore} with totalSteps ${planTotal}`;
    return (`This ran as ${technique} step ${techniqueLocalStep}, but completion accounting ` +
        `reads numbering from totalSteps alone and ` +
        (counted
            ? `filed it as step ${counterStep} — a different step from the one that ran. `
            : `discarded it, so ${technique} still counts step ${techniqueLocalStep} as ` +
                `not run and re-sending it this way will not change that. `) +
        `Send it as ${localForm}, or as ${planForm}.`);
}
export function evaluateAdvisoryGates(input, techniqueLocalStep, plan, validationWarnings, numberingMismatch) {
    const findings = [];
    const base = {
        technique: input.technique,
        step: techniqueLocalStep,
        severity: 'advisory',
    };
    // Source 0: the numbering the completion counter used is not the numbering
    // this step ran under. First in the list on purpose — every gate below is
    // about the step's CONTENT, and this one says the response's own progress
    // figures do not describe the step the caller just sent. Ordering, not
    // truncation: the most findings ever observed on one step is 1, against a
    // cap of 10.
    //
    // Both remedies are named because re-sending in the caller's own convention
    // does not clear it: the same pairing produces the same verdict every time.
    if (numberingMismatch) {
        findings.push({
            gate: 'numbering.mismatch',
            message: describeNumberingMismatch(input.technique, techniqueLocalStep, numberingMismatch),
            ...base,
        });
    }
    // Source 1: validator warnings — computed for years, discarded on the valid
    // path until now.
    for (const message of validationWarnings ?? []) {
        findings.push({ gate: 'validation.warning', message, ...base });
    }
    // Source 2: declarative field-presence gates.
    const gates = FIELD_GATES[input.technique]?.[techniqueLocalStep] ?? [];
    for (const gate of gates) {
        if (countOf(input[gate.field]) < gate.min) {
            findings.push({
                gate: `fields.${input.technique}.step${techniqueLocalStep}`,
                message: gate.message,
                ...base,
            });
        }
    }
    // Source 3: assigned-stimulus mismatch — structured equality ONLY. Fires
    // when the caller sent a stimulus field that matches NO instance's
    // assignment; an absent field stays silent (a caller working with the value
    // in prose is compliant in spirit, and absence-firing would be the chronic
    // false finding rule 2 exists to prevent).
    //
    // ALL instances, not workflow[techniqueIndex]: a technique-local step number
    // cannot name which repeated instance it belongs to (the resolver falls
    // back to the first — issue #301), so keying one instance made the gate
    // fire a FALSE mismatch against a caller using the second instance's own
    // assigned value. Matching any instance's assignment is compliant; only a
    // value the plan never assigned anywhere draws the finding.
    const sent = input.technique === 'po' ? input.provocation : input.randomStimulus;
    if (typeof sent === 'string' && sent.length > 0 && plan) {
        const assigned = assignedStimuliFor(plan, input.technique);
        if (assigned.length > 0 && !assigned.includes(sent)) {
            const label = input.technique === 'po' ? 'provocation' : 'stimulus';
            const listed = assigned.map(v => `"${v}"`).join(' / ');
            findings.push({
                gate: 'stimulus.mismatch',
                message: `This step carries "${sent}" but the plan's assigned ${label}` +
                    (assigned.length > 1
                        ? `s for this technique's instances are ${listed}`
                        : ` is ${listed}`) +
                    ' — assignments are not re-rollable within a plan; work with the assigned value.',
                ...base,
            });
        }
    }
    return findings.slice(0, MAX_FINDINGS_PER_STEP);
}
/** Every assigned stimulus for a technique across the plan's workflow, in instance order. */
export function assignedStimuliFor(plan, technique) {
    const values = [];
    for (const entry of plan.workflow) {
        if (entry.technique !== technique)
            continue;
        const first = entry.steps?.[0];
        if (first?.stimulusSource === 'assigned' && typeof first.stimulus === 'string') {
            values.push(first.stimulus);
        }
    }
    return values;
}
//# sourceMappingURL=advisoryGates.js.map