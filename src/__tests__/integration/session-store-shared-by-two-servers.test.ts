/**
 * Two servers sharing one store must not lose acknowledged steps, and a
 * deleted session must stay deleted.
 *
 * These tests are expected to FAIL on main at 68692d1. They pin two findings
 * from the formal-methods review of the session store (a TLA+-style model of
 * load, save, evict and delete, checked over every reachable state):
 *
 * 1. A client that sends steps ONE AT A TIME loses a step once two server
 *    processes share a store. `executeThinkingStep` loads a session from the
 *    adapter only when the process holds no copy in memory, and a cached copy
 *    lives up to SESSION_TTL (24 h). Both adapters overwrite the whole record
 *    on save (postgres: INSERT ... ON CONFLICT DO UPDATE; filesystem: rename
 *    over the file). So step 1 on A, step 2 on B, step 3 on A writes A's stale
 *    [1] plus step 3 over B's [1, 2]. No concurrency is involved, so the
 *    in-process SessionLock cannot help. Where it happens in practice: the
 *    `socketes` CLI beside a filesystem-backed MCP server on the same path, a
 *    deploy that overlaps two revisions, or more than one hosted instance.
 *
 * 2. `sessionOperation: 'delete'` removes the stored record and leaves the
 *    in-memory session. The next step naming that sessionId finds the cached
 *    copy and auto-saves the whole history back. One process is enough.
 *
 * The property test runs the same commands the model has (send a step to a
 * chosen server, evict a server's cached copy) as random sequences, and
 * checks after each that every acknowledged step is in the stored record.
 *
 * Both "servers" are LateralThinkingServer instances in this one process with
 * their own SessionManager, pointed at one PERSISTENCE_PATH. That is the same
 * sharing two processes have: neither reads the other's memory, both read and
 * write the same files.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { LateralThinkingServer } from '../../index.js';

const PROBLEM = 'Decide how two server instances should share one session store';
const TECHNIQUE = 'context_reframing';

let stateDir = '';
const saved: Record<string, string | undefined> = {};
const ENV = {
  PERSISTENCE_TYPE: 'filesystem',
  PERSISTENCE_AUTO_SAVE: 'true',
  DISABLE_THOUGHT_LOGGING: 'true',
};

beforeAll(() => {
  stateDir = mkdtempSync(path.join(tmpdir(), 'ct-two-servers-'));
  for (const key of [...Object.keys(ENV), 'PERSISTENCE_PATH']) saved[key] = process.env[key];
  Object.assign(process.env, ENV, { PERSISTENCE_PATH: stateDir });
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(stateDir, { recursive: true, force: true });
});

function bodyOf(result: unknown): Record<string, unknown> {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content;
  const text = content?.[0]?.text;
  if (typeof text !== 'string') throw new Error('response carried no text');
  return JSON.parse(text) as Record<string, unknown>;
}

/** Marker text for step n, so the stored history can be checked by content. */
const marker = (tag: string, n: number) => `Finding ${n} under marker ${tag}-${n}, stated plainly.`;

async function makePlan(server: LateralThinkingServer): Promise<{ planId: string; total: number }> {
  const plan = bodyOf(
    await server.planThinkingSession({ problem: PROBLEM, techniques: [TECHNIQUE] })
  );
  const planId = plan.planId;
  if (typeof planId !== 'string') throw new Error(`no planId: ${JSON.stringify(plan)}`);
  return { planId, total: Number(plan.estimatedSteps) };
}

/** Send one step; returns the sessionId the server answered with. */
async function step(
  server: LateralThinkingServer,
  plan: { planId: string; total: number },
  n: number,
  tag: string,
  sessionId?: string
): Promise<string> {
  const response = bodyOf(
    await server.executeThinkingStep({
      planId: plan.planId,
      ...(sessionId ? { sessionId } : {}),
      technique: TECHNIQUE,
      problem: PROBLEM,
      currentStep: n,
      totalSteps: plan.total,
      output: marker(tag, n),
      nextStepNeeded: true,
      autoSave: true,
    })
  );
  const id = response.sessionId;
  if (typeof id !== 'string') throw new Error(`step ${n} returned no sessionId`);
  if (response.autoSaveStatus === 'failed') {
    throw new Error(`step ${n} was not saved: ${String(response.autoSaveError)}`);
  }
  return id;
}

/** The stored session file for this id, or undefined when there is none. */
function storedFile(sessionId: string): string | undefined {
  const dir = path.join(stateDir, 'sessions');
  if (!existsSync(dir)) return undefined;
  const name = readdirSync(dir).find(f => f.startsWith(sessionId) && f.endsWith('.json'));
  return name ? path.join(dir, name) : undefined;
}

/** Outputs recorded in the stored history, read straight off disk. */
function storedOutputs(sessionId: string): string[] {
  const file = storedFile(sessionId);
  if (!file) return [];
  const envelope = JSON.parse(readFileSync(file, 'utf8')) as { data: unknown };
  const inner = (typeof envelope.data === 'string' ? JSON.parse(envelope.data) : envelope.data) as {
    history?: Array<{ output?: string }>;
  };
  return (inner.history ?? []).map(h => h.output ?? '');
}

describe('two servers sharing one store', () => {
  it('keeps every acknowledged step when a sequential client alternates servers', async () => {
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const tag = 'alt';

      const id = await step(a, plan, 1, tag); // A caches [1], stores [1]
      await step(b, plan, 2, tag, id); // B loads [1], stores [1, 2]
      await step(a, plan, 3, tag, id); // A still holds [1]; stores [1, 3]

      expect(storedOutputs(id), 'an acknowledged step is missing from the store').toEqual([
        marker(tag, 1),
        marker(tag, 2),
        marker(tag, 3),
      ]);
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);
});

describe('deleting a session', () => {
  it('stays deleted after a later step names the same sessionId', async () => {
    const server = new LateralThinkingServer();
    try {
      const plan = await makePlan(server);
      const id = await step(server, plan, 1, 'del');
      await step(server, plan, 2, 'del', id);
      expect(storedFile(id), 'premise: the session was saved').toBeDefined();

      const deleted = bodyOf(
        await server.processLateralThinking({
          sessionOperation: 'delete',
          deleteOptions: { sessionId: id, confirm: true },
        })
      );
      expect(JSON.stringify(deleted)).toContain('deleted successfully');
      expect(storedFile(id), 'premise: delete removed the stored record').toBeUndefined();

      // Any caller still holding the id, or a retry of an in-flight step.
      await server
        .executeThinkingStep({
          planId: plan.planId,
          sessionId: id,
          technique: TECHNIQUE,
          problem: PROBLEM,
          currentStep: 3,
          totalSteps: plan.total,
          output: marker('del', 3),
          nextStepNeeded: true,
          autoSave: true,
        })
        .catch(() => undefined);

      expect(storedOutputs(id), 'the deleted session came back with its old history').not.toContain(
        marker('del', 1)
      );
    } finally {
      server.destroy();
    }
  }, 60_000);
});

describe('session store property: no acknowledged step is lost', () => {
  type Cmd = { kind: 'step'; server: 0 | 1 } | { kind: 'evict'; server: 0 | 1 };

  const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant('step' as const),
        server: fc.constantFrom(0 as const, 1 as const),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('evict' as const),
        server: fc.constantFrom(0 as const, 1 as const),
      }),
    }
  );

  it('holds for any sequence of steps and evictions across two servers', async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(cmdArb, { minLength: 1, maxLength: 6 }), async cmds => {
        run++;
        const tag = `p${run}`;
        const servers = [new LateralThinkingServer(), new LateralThinkingServer()] as const;
        try {
          const plan = await makePlan(servers[0]);
          const steps = cmds.filter(c => c.kind === 'step').length;
          if (steps > plan.total) return; // stay inside the technique's steps

          let id: string | undefined;
          let next = 1;
          const acked: string[] = [];
          for (const cmd of cmds) {
            if (cmd.kind === 'evict') {
              if (id) servers[cmd.server].getSessionManager().deleteSession(id);
              continue;
            }
            id = await step(servers[cmd.server], plan, next, tag, id);
            acked.push(marker(tag, next));
            next++;
            const stored = storedOutputs(id);
            for (const m of acked) {
              expect(stored, `acknowledged "${m}" is not in the store`).toContain(m);
            }
          }
        } finally {
          servers[0].destroy();
          servers[1].destroy();
        }
      }),
      { numRuns: 40, seed: 20261213 }
    );
  }, 300_000);
});
