/**
 * Two servers sharing one store must not lose acknowledged steps, and a
 * deleted session must stay deleted.
 *
 * These pin two findings from the formal-methods review of the session store
 * (a TLA+-style model of load, save, evict and delete, checked over every
 * reachable state). Both failed on main at 68692d1:
 *
 * 1. A client that sends steps ONE AT A TIME lost a step once two server
 *    processes shared a store. `executeThinkingStep` loaded a session from the
 *    adapter only when the process held no copy in memory, a cached copy lives
 *    up to SESSION_TTL (24 h), and both adapters overwrote the whole record on
 *    save. So step 1 on A, step 2 on B, step 3 on A wrote A's stale [1] plus
 *    step 3 over B's [1, 2]. Where it happens in practice: the `socketes` CLI
 *    beside a filesystem-backed MCP server on the same path, a deploy that
 *    overlaps two revisions, or more than one hosted instance.
 *
 * 2. `sessionOperation: 'delete'` removed the stored record and left the
 *    in-memory session, so the next step naming that sessionId saved the
 *    whole history back. One process was enough.
 *
 * The fix: every record carries a version, saves are conditional on the
 * version the copy was read at, a step checks the stored version before using
 * a cached copy, and delete drops the cached copy. A save that loses a race
 * comes back as `autoSaveStatus: 'conflict'` and the step is resent.
 *
 * Every case runs against the filesystem store, and against Postgres when
 * TEST_DATABASE_URL names a database the tests may write to.
 *
 * Both "servers" are LateralThinkingServer instances in this one process with
 * their own SessionManager, pointed at one store. That is the same sharing two
 * processes have: neither reads the other's memory, both read and write the
 * same records.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pkg from 'pg';

import { LateralThinkingServer } from '../../index.js';

const PROBLEM = 'Decide how two server instances should share one session store';
const TECHNIQUE = 'context_reframing';

interface StoredRecord {
  version?: number;
  history?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** One backing store, seen the way a test needs to see it. */
interface Store {
  name: string;
  env(): Record<string, string>;
  setUp(): Promise<void>;
  tearDown(): Promise<void>;
  /** The stored record, read around the server, or undefined when there is none. */
  read(sessionId: string): Promise<StoredRecord | undefined>;
  /** Replace the stored record as-is, the way an older release left it. */
  write(sessionId: string, record: StoredRecord): Promise<void>;
}

function filesystemStore(): Store {
  let dir = '';
  const file = (id: string) => path.join(dir, 'sessions', `${id}.json`);
  return {
    name: 'filesystem',
    env: () => ({ PERSISTENCE_TYPE: 'filesystem', PERSISTENCE_PATH: dir }),
    setUp: () => {
      dir = mkdtempSync(path.join(tmpdir(), 'ct-two-servers-'));
      return Promise.resolve();
    },
    tearDown: () => {
      rmSync(dir, { recursive: true, force: true });
      return Promise.resolve();
    },
    read: id => {
      if (!existsSync(file(id))) return Promise.resolve(undefined);
      const envelope = JSON.parse(readFileSync(file(id), 'utf8')) as { data: unknown };
      return Promise.resolve(
        (typeof envelope.data === 'string'
          ? JSON.parse(envelope.data)
          : envelope.data) as StoredRecord
      );
    },
    write: (id, record) => {
      const envelope = JSON.parse(readFileSync(file(id), 'utf8')) as Record<string, unknown>;
      writeFileSync(file(id), JSON.stringify({ ...envelope, data: record }, null, 2));
      return Promise.resolve();
    },
  };
}

function postgresStore(url: string): Store {
  let pool: pkg.Pool | null = null;
  const db = () => {
    if (!pool) throw new Error('postgres store not set up');
    return pool;
  };
  return {
    name: 'postgres',
    env: () => ({ PERSISTENCE_TYPE: 'postgres', DATABASE_URL: url }),
    setUp: () => {
      pool = new pkg.Pool({ connectionString: url, max: 2 });
      return Promise.resolve();
    },
    tearDown: async () => {
      await db()
        .query('DELETE FROM creative_sessions WHERE problem = $1', [PROBLEM])
        .catch(() => undefined);
      await db()
        .query(
          `DELETE FROM creative_session_deletions WHERE deleted_at > NOW() - INTERVAL '1 hour'`
        )
        .catch(() => undefined);
      await db().end();
      pool = null;
    },
    read: async id => {
      const result = await db().query('SELECT state FROM creative_sessions WHERE id = $1', [id]);
      return result.rows.length ? (result.rows[0] as { state: StoredRecord }).state : undefined;
    },
    write: async (id, record) => {
      await db().query('UPDATE creative_sessions SET state = $2::jsonb WHERE id = $1', [
        id,
        JSON.stringify(record),
      ]);
    },
  };
}

const stores: Store[] = [filesystemStore()];
if (process.env.TEST_DATABASE_URL) stores.push(postgresStore(process.env.TEST_DATABASE_URL));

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

/** Send one step and return the response body, whatever it says. */
async function send(
  server: LateralThinkingServer,
  plan: { planId: string; total: number },
  n: number,
  output: string,
  sessionId?: string
): Promise<Record<string, unknown>> {
  return bodyOf(
    await server.executeThinkingStep({
      planId: plan.planId,
      ...(sessionId ? { sessionId } : {}),
      technique: TECHNIQUE,
      problem: PROBLEM,
      currentStep: n,
      totalSteps: plan.total,
      output,
      nextStepNeeded: true,
      autoSave: true,
    })
  );
}

/** Send one step that must be saved; returns the sessionId the server answered with. */
async function step(
  server: LateralThinkingServer,
  plan: { planId: string; total: number },
  n: number,
  tag: string,
  sessionId?: string
): Promise<string> {
  const response = await send(server, plan, n, marker(tag, n), sessionId);
  const id = response.sessionId;
  if (typeof id !== 'string') throw new Error(`step ${n} returned no sessionId`);
  if (response.autoSaveStatus !== undefined) {
    throw new Error(
      `step ${n} was not saved: ${JSON.stringify(response.autoSaveStatus)} ${JSON.stringify(response.autoSaveError)}`
    );
  }
  return id;
}

describe.each(stores)('session store shared by two servers ($name)', store => {
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    await store.setUp();
    const env = { ...store.env(), PERSISTENCE_AUTO_SAVE: 'true', DISABLE_THOUGHT_LOGGING: 'true' };
    for (const key of [...Object.keys(env), 'PERSISTENCE_PATH', 'DATABASE_URL']) {
      saved[key] = process.env[key];
    }
    delete process.env.PERSISTENCE_PATH;
    delete process.env.DATABASE_URL;
    Object.assign(process.env, env);
  });

  afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await store.tearDown();
  });

  const storedOutputs = async (id: string): Promise<string[]> =>
    ((await store.read(id))?.history ?? []).map(h => {
      // Records from before #415 hold each entry as { input, output } pairs.
      const entry = (h.input ?? h) as { output?: string };
      return entry.output ?? '';
    });

  it('keeps every acknowledged step when a sequential client alternates servers', async () => {
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const tag = 'alt';

      const id = await step(a, plan, 1, tag); // A caches [1], stores [1]
      await step(b, plan, 2, tag, id); // B loads [1], stores [1, 2]
      await step(a, plan, 3, tag, id); // A held [1]; must not store [1, 3]

      expect(await storedOutputs(id), 'an acknowledged step is missing from the store').toEqual([
        marker(tag, 1),
        marker(tag, 2),
        marker(tag, 3),
      ]);
      expect(typeof (await store.read(id))?.version).toBe('number');
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);

  it('stays deleted after a later step names the same sessionId', async () => {
    const server = new LateralThinkingServer();
    try {
      const plan = await makePlan(server);
      const id = await step(server, plan, 1, 'del');
      await step(server, plan, 2, 'del', id);
      expect(await store.read(id), 'premise: the session was saved').toBeDefined();

      const deleted = bodyOf(
        await server.processLateralThinking({
          sessionOperation: 'delete',
          deleteOptions: { sessionId: id, confirm: true },
        })
      );
      expect(JSON.stringify(deleted)).toContain('deleted successfully');
      expect(await store.read(id), 'premise: delete removed the stored record').toBeUndefined();

      // Any caller still holding the id, or a retry of an in-flight step.
      await send(server, plan, 3, marker('del', 3), id).catch(() => undefined);

      expect(
        await storedOutputs(id),
        'the deleted session came back with its old history'
      ).not.toContain(marker('del', 1));
    } finally {
      server.destroy();
    }
  }, 60_000);

  it('stays deleted when another server still holds a copy', async () => {
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const id = await step(a, plan, 1, 'del2');
      await step(b, plan, 2, 'del2', id); // B now caches [1, 2]

      await a.processLateralThinking({
        sessionOperation: 'delete',
        deleteOptions: { sessionId: id, confirm: true },
      });
      expect(await store.read(id), 'premise: delete removed the stored record').toBeUndefined();

      await send(b, plan, 3, marker('del2', 3), id).catch(() => undefined);
      expect(await storedOutputs(id)).not.toContain(marker('del2', 1));
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);

  it('stays deleted when the session is started again under the same id', async () => {
    // Found by the model of the fix itself (session_store_impl_bfs.py): with
    // versions counting from 1, the restarted session came back at version 1,
    // the very number A's stale copy held, so A saw nothing stale and saved the
    // deleted history over the new session's step.
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const id = await step(a, plan, 1, 'aba'); // A caches the first record
      await b.processLateralThinking({
        sessionOperation: 'delete',
        deleteOptions: { sessionId: id, confirm: true },
      });
      await step(b, plan, 1, 'aba-new', id); // a new record under the same id
      await send(a, plan, 2, marker('aba-new', 2), id);

      const stored = await storedOutputs(id);
      expect(stored, 'the deleted history came back').not.toContain(marker('aba', 1));
      expect(stored, 'the new session lost an acknowledged step').toContain(marker('aba-new', 1));
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);

  it('stays deleted when a save that started before the delete lands after it', async () => {
    // The case TLC still found with versions alone (SessionStoreImpl.tla,
    // two steps in flight with delete): a brand-new session has two saves in
    // flight on one server, which happens when its steps use two techniques,
    // because the step lock is per technique. The second save was made before
    // the first returned, so it expects "no record yet". The first lands, the
    // session is deleted, and the second found no record and wrote the
    // deleted history back. The deletion marker names the session's
    // incarnation, so that second save is refused.
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const id = await step(a, plan, 1, 'inflight');
      const manager = a.getSessionManager();
      const session = manager.getSession(id);
      if (!session) throw new Error('premise: A holds the session');
      // The second save as it was made: same session, no stored version yet.
      const late = { ...session, persistedVersion: undefined };

      await b.processLateralThinking({
        sessionOperation: 'delete',
        deleteOptions: { sessionId: id, confirm: true },
      });
      expect(await store.read(id), 'premise: delete removed the stored record').toBeUndefined();

      const persistence = (
        manager as unknown as {
          sessionPersistence: { saveSession(id: string, s: unknown): Promise<void> };
        }
      ).sessionPersistence;
      const refused = await persistence.saveSession(id, late).catch((e: unknown) => e);
      expect((refused as { code?: string })?.code, 'the late save was not refused').toBe(
        'CONFLICT'
      );
      expect(await store.read(id), 'the deleted session came back').toBeUndefined();

      // Starting again under the same id is a new life of the session, and works.
      await step(b, plan, 1, 'inflight-new', id);
      const stored = await storedOutputs(id);
      expect(stored).toContain(marker('inflight-new', 1));
      expect(stored).not.toContain(marker('inflight', 1));
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);

  it('never saves again from a copy that lost a race, even after a delete', async () => {
    // TLC found this with the deletion marker alone (SessionStoreImpl.tla,
    // Markers on, Poison off): B starts the session as a new life, its save
    // loses to A's and the step is resent into A's life, but another step
    // still holds B's copy. After a delete that copy's "first save" found no
    // record and no marker for its own life, and wrote the resent step back.
    // A copy whose save lost a race is now dead to every later save.
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const id = await step(a, plan, 1, 'dead');
      const held = a.getSessionManager().getSession(id);
      if (!held) throw new Error('premise: A holds the session');
      // B's own new life of the same id, made before it saw A's record.
      const copy = { ...held, persistedVersion: undefined, incarnation: 424242 };
      const persistence = (
        b.getSessionManager() as unknown as {
          sessionPersistence: { saveSession(id: string, s: unknown): Promise<void> };
        }
      ).sessionPersistence;

      const lost = await persistence.saveSession(id, copy).catch((e: unknown) => e);
      expect((lost as { code?: string })?.code, 'premise: B lost the race').toBe('CONFLICT');

      await a.processLateralThinking({
        sessionOperation: 'delete',
        deleteOptions: { sessionId: id, confirm: true },
      });
      const again = await persistence.saveSession(id, copy).catch((e: unknown) => e);
      expect((again as { code?: string })?.code, 'the dead copy saved').toBe('CONFLICT');
      expect(await store.read(id), 'the deleted session came back').toBeUndefined();
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);

  it('reports a lost race as a conflict, and the resent step is kept', async () => {
    const a = new LateralThinkingServer();
    const b = new LateralThinkingServer();
    try {
      const plan = await makePlan(a);
      const id = await step(a, plan, 1, 'race');
      // Both servers now hold version 1 in memory.
      await b.getSessionManager().loadSessionFromPersistence(id);

      const outputs = [marker('race-a', 2), marker('race-b', 2)];
      const responses = await Promise.all([
        send(a, plan, 2, outputs[0], id),
        send(b, plan, 2, outputs[1], id),
      ]);

      const stored = await storedOutputs(id);
      responses.forEach((response, i) => {
        if (response.autoSaveStatus === 'conflict') {
          expect(String(response.autoSaveError)).toMatch(/Resend this step/);
          expect(stored, 'a step reported as not saved was saved').not.toContain(outputs[i]);
        } else {
          expect(response.autoSaveStatus, JSON.stringify(response)).toBeUndefined();
          expect(stored, 'an acknowledged step is missing from the store').toContain(outputs[i]);
        }
      });

      // The client resends whatever was refused, to the server that refused it.
      const servers = [a, b];
      let n = stored.length + 1;
      for (const [i, response] of responses.entries()) {
        if (response.autoSaveStatus !== 'conflict') continue;
        const resent = await send(servers[i], plan, n++, outputs[i], id);
        expect(resent.autoSaveStatus, JSON.stringify(resent)).toBeUndefined();
      }
      const final = await storedOutputs(id);
      expect(final[0]).toBe(marker('race', 1));
      for (const output of outputs) expect(final).toContain(output);
    } finally {
      a.destroy();
      b.destroy();
    }
  }, 60_000);

  it('loads, resumes and saves a session that v3 wrote without a version', async () => {
    const writer = new LateralThinkingServer();
    const id = await (async () => {
      try {
        const plan = await makePlan(writer);
        const first = await step(writer, plan, 1, 'legacy');
        await step(writer, plan, 2, 'legacy', first);
        return { first, plan };
      } finally {
        writer.destroy();
      }
    })();

    // Make the record what v3 left behind: no version, and each history
    // entry as the { input, output } pair that releases before #415 wrote.
    const record = await store.read(id.first);
    if (!record) throw new Error('premise: the session was saved');
    const { version: _dropped, ...v3 } = record;
    v3.history = (record.history ?? []).map(entry => ({ input: entry, output: entry }));
    await store.write(id.first, v3);
    expect((await store.read(id.first))?.version).toBeUndefined();

    // A fresh server, as after an upgrade.
    const upgraded = new LateralThinkingServer();
    try {
      await step(upgraded, id.plan, 3, 'legacy', id.first);
      expect(await storedOutputs(id.first)).toEqual([
        marker('legacy', 1),
        marker('legacy', 2),
        marker('legacy', 3),
      ]);
      const first = (await store.read(id.first))?.version;
      expect(first, 'the first versioned write numbers the record').toBeGreaterThan(0);

      // And again from another fresh server, which has to read the first
      // versioned write.
      const next = new LateralThinkingServer();
      try {
        await step(next, id.plan, 4, 'legacy', id.first);
        expect((await storedOutputs(id.first)).at(-1)).toBe(marker('legacy', 4));
        expect((await store.read(id.first))?.version).toBe(Number(first) + 1);
      } finally {
        next.destroy();
      }
    } finally {
      upgraded.destroy();
    }
  }, 60_000);

  describe('property: no acknowledged step is lost', () => {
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
              const stored = await storedOutputs(id);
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
});
