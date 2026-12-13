/**
 * Criteria-Based Analysis technique handler
 *
 * A 5-step technique for checking a claim, document or proposal against its
 * evidence: named sources, independent corroboration, missing records and
 * alternate explanations.
 *
 * It does not score a person's credibility from wording or style. Cue-based
 * credibility scoring has weak support outside controlled testimony studies,
 * and a false accusation costs more than a request for corroboration.
 */
import { BaseTechniqueHandler, firstSentence } from './types.js';
import { ValidationError, ErrorCode } from '../errors/types.js';
export class CriteriaBasedAnalysisHandler extends BaseTechniqueHandler {
    steps = [
        {
            name: 'Baseline Assessment',
            focus: 'Establish normal patterns and expected characteristics',
            emoji: '🎯',
            type: 'thinking',
            reversibility: 'high',
            criteria: [
                'What would a complete, well-sourced account of this include?',
                'Which records, data or documents should exist if the claim is true?',
                'What counts as independent evidence in this domain?',
                'What baseline expectations should we establish?',
            ],
            assessmentType: 'reference',
        },
        {
            name: 'Cognitive Criteria Analysis',
            focus: 'Evaluate logical consistency and how well evidence supports each claim',
            emoji: '🧠',
            type: 'thinking',
            reversibility: 'high',
            criteria: [
                'Is there logical consistency throughout?',
                'Is each key claim tied to named evidence?',
                "Which claims rest only on the source's own word?",
                'Is uncertainty acknowledged where the evidence is thin?',
                'Do the conclusions follow from the evidence given?',
            ],
            assessmentType: 'cognitive',
        },
        {
            name: 'Motivational Analysis',
            focus: 'Examine incentives and potential biases',
            emoji: '💭',
            type: 'thinking',
            criteria: [
                'What incentives might influence this?',
                'Which stakeholder interests are present?',
                'Are there self-serving elements?',
                'What biases might be operating?',
                'What pressures could distort truth?',
            ],
            assessmentType: 'motivational',
            reflexiveEffects: {
                triggers: ['Identifying stakeholder motivations'],
                realityChanges: ['Understanding of incentive structures'],
                futureConstraints: ['Must consider revealed motivations in future analysis'],
                reversibility: 'medium',
            },
        },
        {
            name: 'Reality Monitoring',
            focus: 'Check claims against independent sources and expected records',
            emoji: '🔍',
            type: 'action',
            criteria: [
                'Which claims can an independent source corroborate?',
                'Which expected records or data are missing?',
                'What alternate explanations fit the same evidence?',
                'What evidence would disprove the claim?',
                'Do details match known constraints?',
            ],
            assessmentType: 'reality',
            reflexiveEffects: {
                triggers: ['Active verification of claims', 'External source checking'],
                realityChanges: ['Commitment to specific reality model', 'Trust relationships affected'],
                futureConstraints: ['Verification standards established', 'Must maintain consistency'],
                reversibility: 'low',
            },
        },
        {
            name: 'Validity Synthesis',
            focus: 'Integrate findings into confidence assessment',
            emoji: '✅',
            type: 'action',
            criteria: [
                'What is the overall confidence level?',
                'What uncertainty bounds exist?',
                'Which factors are path-dependent?',
                'What validity score does the evidence support?',
                'What actions does this assessment support?',
            ],
            assessmentType: 'synthesis',
            reflexiveEffects: {
                triggers: ['Final validity determination', 'Confidence scoring'],
                realityChanges: ['Decision commitment based on assessment', 'Trust levels established'],
                futureConstraints: [
                    'Must act consistent with validity findings',
                    'Assessment becomes precedent',
                ],
                reversibility: 'low',
            },
        },
    ];
    getTechniqueInfo() {
        return {
            name: 'Criteria-Based Analysis',
            emoji: '🔬',
            totalSteps: 5,
            description: 'Systematic evaluation of a claim, document or proposal against its evidence',
            focus: 'Claim verification against named evidence and independent sources',
            enhancedFocus: 'Reduces cognitive biases and provides structured approach to validation',
            parallelSteps: {
                canParallelize: false,
                description: 'Steps must be sequential as each builds on previous findings',
            },
            reflexivityProfile: {
                primaryCommitmentType: 'structural',
                overallReversibility: 'medium',
                riskLevel: 'low',
            },
        };
    }
    getStepInfo(step) {
        if (step < 1 || step > this.steps.length) {
            throw new ValidationError(ErrorCode.INVALID_STEP, `Invalid step ${step} for Criteria-Based Analysis. Valid steps are 1-${this.steps.length}`, 'step', { received: step, expected: `1-${this.steps.length}` });
        }
        return this.steps[step - 1];
    }
    getStepGuidance(step, problem) {
        const stepInfo = this.steps[step - 1];
        const criteria = stepInfo?.criteria || [];
        const guidanceTemplates = {
            1: `🎯 **Step 1: Baseline Assessment**

For the problem: "${problem}"

Establish what a valid, well-sourced account looks like in this specific context. This creates your reference framework.

Consider these criteria:
${criteria.map(c => `• ${c}`).join('\n')}

Key Actions:
1. Map normal patterns for this domain
2. List the records and data that should exist if the claim holds
3. Decide what counts as independent evidence
4. Note domain-specific validity markers

Output: A clear baseline of what a valid, well-sourced account looks like in this context`,
            2: `🧠 **Step 2: Cognitive Criteria Analysis**

Evaluating: "${problem}"

Analyze the logical consistency of the information or solution and how well evidence supports it.

Apply these cognitive criteria:
${criteria.map(c => `• ${c}`).join('\n')}

Key Points to Assess:
- Logical flow and consistency
- Which claims cite named evidence and which do not
- Whether the conclusions follow from that evidence
- Appropriate uncertainty acknowledgment

Judge the claims and their evidence. Do not score a person's honesty from wording or style.

Output: Cognitive validity assessment with specific evidence`,
            3: `💭 **Step 3: Motivational Analysis**

Context: "${problem}"

Examine the incentive structures and potential biases that could influence validity.

Investigate these motivational factors:
${criteria.map(c => `• ${c}`).join('\n')}

Consider:
- Stakeholder interests and pressures
- Self-serving elements or spin
- Cognitive biases that might operate
- External pressures that could distort

⚠️ Medium Reflexivity: Understanding motivations changes how you interpret everything else.

Output: Map of incentives and biases affecting validity`,
            4: `🔍 **Step 4: Reality Monitoring**

Verifying: "${problem}"

Check the claims against independent evidence through active verification.

Apply these verification criteria:
${criteria.map(c => `• ${c}`).join('\n')}

Verification Actions:
- Cross-reference key claims with external sources
- List the expected records that are missing
- Name alternate explanations that fit the same evidence
- Verify against known constraints

⚠️ High Reflexivity: This step commits you to a specific reality model that affects trust relationships.

Output: Reality verification results with confidence levels`,
            5: `✅ **Step 5: Validity Synthesis**

Final assessment for: "${problem}"

Integrate all findings into a comprehensive validity assessment with actionable conclusions.

Synthesize using these criteria:
${criteria.map(c => `• ${c}`).join('\n')}

Final Assessment Should Include:
- Overall validity score (0-100%)
- Confidence bounds (±%)
- Path-dependent factors identified
- Specific recommendations based on validity
- Risk assessment of acting on this information

⚠️ High Reflexivity: Your synthesis creates decision commitment and becomes precedent for future assessments.

Output: Complete validity assessment with confidence score and recommendations`,
        };
        return (guidanceTemplates[step] || `Complete the Criteria-Based Analysis process for: "${problem}"`);
    }
    validateStep(step, data) {
        if (!super.validateStep(step, data)) {
            return false;
        }
        // Additional validation for specific steps
        if (step === 5 && data && typeof data === 'object' && 'validityScore' in data) {
            const validityScore = data.validityScore;
            // Ensure validity score is between 0 and 100
            return typeof validityScore === 'number' && validityScore >= 0 && validityScore <= 100;
        }
        return true;
    }
    /**
     * Report what each step actually assessed, labelled by the step.
     *
     * Keyed on `entry.currentStep`, not on position in the array. Position looks
     * equivalent and is not: `execute` appends a history entry for every call
     * including revisions, so one revision shifts every later entry and the last
     * step falls off the end — a session reporting `completed: true` silently
     * loses its final output. Keying on the step also means a revision supersedes
     * the entry it revises rather than reporting twice.
     */
    extractInsights(history) {
        const totalSteps = this.getTechniqueInfo().totalSteps;
        const latestByStep = new Map();
        history.forEach((entry, index) => {
            const step = entry.currentStep ?? index + 1;
            if (step >= 1 && step <= totalSteps) {
                latestByStep.set(step, entry);
            }
        });
        const insights = [];
        let finalValidityScore;
        for (let step = 1; step <= totalSteps; step++) {
            const entry = latestByStep.get(step);
            if (!entry) {
                continue;
            }
            const stepName = this.steps[step - 1].name;
            const output = entry.output?.trim();
            if (output) {
                const summary = firstSentence(output);
                if (summary.length > 0) {
                    insights.push(`${stepName}: ${summary}`);
                }
            }
            if (entry.validityScore !== undefined) {
                insights.push(`Validity Score: ${entry.validityScore}%`);
                finalValidityScore = entry.validityScore;
            }
        }
        // The banded reading of the final score, which is a judgement the score
        // itself does not carry.
        if (latestByStep.size >= totalSteps && finalValidityScore !== undefined) {
            const score = finalValidityScore;
            if (score >= 80) {
                insights.push('High validity - Strong confidence in findings');
            }
            else if (score >= 60) {
                insights.push('Moderate validity - Proceed with appropriate caution');
            }
            else if (score >= 40) {
                insights.push('Low validity - Significant concerns identified');
            }
            else {
                insights.push('Very low validity - Major red flags present');
            }
        }
        return insights;
    }
}
//# sourceMappingURL=CriteriaBasedAnalysisHandler.js.map