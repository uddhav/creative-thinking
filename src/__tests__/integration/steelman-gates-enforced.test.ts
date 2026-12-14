/**
 * The two steelman gates a red team cannot work without (v3.2.0).
 *
 * A v3.1.1 probe ran all 7 steelman_red_team steps on an enforcing plan with
 * no named holder of the opposing view and no finding that could change the
 * decision. Every step completed, and only step 5 drew an advisory. The plan
 * for v3.2.0: enforcing refuses such a run, advisory reports it.
 *
 *   step 3  opposingHolders   the named people or groups who hold the view
 *   step 6  decisiveFindings  the findings that would change the decision,
 *                             or one entry saying none could and why
 *
 * Both gates read structured fields only, never the step's output text
 * (advisoryGates.ts rule 1). Asserted through the built server, where the
 * caller stands.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCPClientTestHelper } from '../utils/MCPClientTestHelper.js';

const PROBLEM = 'Proposal: replace the on-call rotation with a follow-the-sun model';

let client: MCPClientTestHelper;
let seq = 0;

beforeAll(async () => {
  const base = { ...process.env };
  delete base.STEP_ORDER_ENFORCEMENT;
  client = new MCPClientTestHelper();
  await client.connect({ env: base });
}, 60_000);

afterAll(async () => {
  await client.disconnect();
}, 30_000);

function textOf(result: { content: Array<{ type: string }> }): string {
  const first = result.content[0];
  if (first?.type !== 'text') throw new Error('expected text content');
  return (first as { type: 'text'; text: string }).text;
}

interface Body {
  currentStep?: number;
  completionMetadata?: { completedSteps?: number };
  advisoryFindings?: Array<{ gate: string; severity: string; message: string }>;
  opposingHolders?: string[];
  decisiveFindings?: string[];
  error?: {
    code?: string;
    message?: string;
    recovery?: string[];
    context?: { gate?: string; refusedStep?: number; field?: string };
  };
}

async function planFor(strictness?: 'enforcing' | 'advisory'): Promise<string> {
  const result = await client.callTool('plan_thinking_session', {
    problem: PROBLEM,
    techniques: ['steelman_red_team'],
    ...(strictness ? { strictness } : {}),
  });
  return (JSON.parse(textOf(result)) as { planId: string }).planId;
}

async function send(
  planId: string,
  sessionId: string,
  currentStep: number,
  extra: Record<string, unknown> = {}
): Promise<{ isError: boolean; body: Body }> {
  const result = await client.callTool('execute_thinking_step', {
    planId,
    sessionId,
    technique: 'steelman_red_team',
    problem: PROBLEM,
    currentStep,
    totalSteps: 7,
    output: `Step ${currentStep} of the steelman exercise, written out in full.`,
    nextStepNeeded: currentStep < 7,
    verbosity: 'full',
    // Step 5's own advisory gate, kept quiet so these tests read only 3 and 6.
    ...(currentStep === 5 ? { failureModes: ['handoff gap drops incident context'] } : {}),
    ...extra,
  });
  return { isError: result.isError === true, body: JSON.parse(textOf(result)) as Body };
}

function fresh(): string {
  seq += 1;
  return `session_steelman_gates_${Date.now()}_${seq}`;
}

const HOLDERS = { opposingHolders: ['the EMEA SRE leads', 'Priya, who wrote the current rota'] };
const DECISIVE = {
  decisiveFindings: ['Handoff loses incident context: the platform director can veto rollout'],
};

function gateFinding(body: Body, step: number) {
  return body.advisoryFindings?.find(f => f.gate === `fields.steelman_red_team.step${step}`);
}

describe('steelman gates under an enforcing plan', () => {
  it('refuses step 3 with no opposingHolders, records nothing, and accepts the re-send', async () => {
    const planId = await planFor('enforcing');
    const sessionId = fresh();
    for (const n of [1, 2]) {
      expect((await send(planId, sessionId, n)).isError, `step ${n}`).toBe(false);
    }

    const refused = await send(planId, sessionId, 3);
    expect(refused.isError).toBe(true);
    expect(refused.body.error?.code).toBe('E211');
    expect(refused.body.error?.context?.gate).toBe('fields.steelman_red_team.step3');
    expect(refused.body.error?.context?.field).toBe('opposingHolders');
    expect(refused.body.error?.message ?? '').toMatch(/nothing was recorded/);
    expect((refused.body.error?.recovery ?? []).join('\n')).toContain('opposingHolders');

    // An empty array is still no holder.
    const empty = await send(planId, sessionId, 3, { opposingHolders: [] });
    expect(empty.isError).toBe(true);

    const accepted = await send(planId, sessionId, 3, HOLDERS);
    expect(accepted.isError).toBe(false);
    // Nothing from the two refused calls was recorded: 3 steps, not 5.
    expect(accepted.body.completionMetadata?.completedSteps).toBe(3);
    // Gated fields are echoed, so the caller sees what the gate saw.
    expect(accepted.body.opposingHolders).toEqual(HOLDERS.opposingHolders);
  });

  it('refuses step 6 with no decisiveFindings, and accepts an explicit "none could" entry', async () => {
    const planId = await planFor('enforcing');
    const sessionId = fresh();
    for (const n of [1, 2, 3, 4, 5]) {
      const r = await send(planId, sessionId, n, n === 3 ? HOLDERS : {});
      expect(r.isError, `step ${n}`).toBe(false);
    }

    const refused = await send(planId, sessionId, 6);
    expect(refused.isError).toBe(true);
    expect(refused.body.error?.code).toBe('E211');
    expect(refused.body.error?.context?.gate).toBe('fields.steelman_red_team.step6');

    // A robust target is not refused: the caller says so, as data.
    const robust = await send(planId, sessionId, 6, {
      decisiveFindings: ['None could change the decision: every finding has a tested fallback'],
    });
    expect(robust.isError).toBe(false);
    expect(gateFinding(robust.body, 6)).toBeUndefined();

    const last = await send(planId, sessionId, 7);
    expect(last.isError).toBe(false);
  });

  it('a full run with both fields completes with neither gate firing', async () => {
    const planId = await planFor('enforcing');
    const sessionId = fresh();
    for (let n = 1; n <= 7; n++) {
      const r = await send(planId, sessionId, n, n === 3 ? HOLDERS : n === 6 ? DECISIVE : {});
      expect(r.isError, `step ${n}`).toBe(false);
      expect(gateFinding(r.body, 3)).toBeUndefined();
      expect(gateFinding(r.body, 6)).toBeUndefined();
    }
  });
});

describe('steelman gates under the default (advisory) plan', () => {
  it('records steps 3 and 6 without the fields and reports each gate as an advisory finding', async () => {
    const planId = await planFor();
    const sessionId = fresh();
    for (let n = 1; n <= 7; n++) {
      const r = await send(planId, sessionId, n);
      // A v3-shaped run, sending neither field, still completes: plans saved
      // under v3 resume unchanged in the default mode.
      expect(r.isError, `step ${n}`).toBe(false);
      if (n === 3 || n === 6) {
        const finding = gateFinding(r.body, n);
        expect(finding, `step ${n} finding`).toBeDefined();
        expect(finding?.severity).toBe('advisory');
      } else {
        expect(gateFinding(r.body, 3)).toBeUndefined();
        expect(gateFinding(r.body, 6)).toBeUndefined();
      }
    }
  });

  it('draws no finding when the field is sent', async () => {
    const planId = await planFor('advisory');
    const sessionId = fresh();
    for (const n of [1, 2]) await send(planId, sessionId, n);
    const three = await send(planId, sessionId, 3, HOLDERS);
    expect(gateFinding(three.body, 3)).toBeUndefined();
    for (const n of [4, 5]) await send(planId, sessionId, n);
    const six = await send(planId, sessionId, 6, DECISIVE);
    expect(gateFinding(six.body, 6)).toBeUndefined();
    expect(six.body.decisiveFindings).toEqual(DECISIVE.decisiveFindings);
  });
});
