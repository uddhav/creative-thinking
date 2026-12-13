/**
 * Versioned saves on the filesystem store, against a real directory: the
 * version check, what a refused save reports, and the lock file it leaves
 * nowhere a reader would see it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FilesystemAdapter } from '../filesystem-adapter.js';
import { PersistenceErrorCode, type PersistenceError, type SessionState } from '../types.js';

const state = (outputs: string[]): SessionState => ({
  id: 'fs-v',
  problem: 'Keep two writers from losing each other',
  technique: 'six_hats',
  currentStep: outputs.length,
  totalSteps: 6,
  history: outputs.map((output, i) => ({
    technique: 'six_hats',
    problem: 'Keep two writers from losing each other',
    currentStep: i + 1,
    totalSteps: 6,
    output,
    nextStepNeeded: true,
    step: i + 1,
    timestamp: '2026-12-13T00:00:00Z',
  })),
  branches: {},
  insights: [],
});

describe('filesystem versioned saves', () => {
  let dir: string;
  let adapter: FilesystemAdapter;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'ct-fs-versioned-'));
    adapter = new FilesystemAdapter();
    await adapter.initialize({ adapter: 'filesystem', options: { path: dir } });
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const conflictOf = (p: Promise<unknown>) =>
    p.then(
      () => undefined,
      (e: unknown) => e as PersistenceError
    );

  it('writes the version it is given and refuses a stale one', async () => {
    await adapter.save('fs-v', state(['one']), { expectedVersion: 0, newVersion: 40 });
    expect(await adapter.getVersion('fs-v')).toBe(40);

    await adapter.save('fs-v', state(['one', 'two']), { expectedVersion: 40 });
    expect(await adapter.getVersion('fs-v')).toBe(41);

    const error = await conflictOf(
      adapter.save('fs-v', state(['one', 'stale']), { expectedVersion: 40 })
    );
    expect(error?.code).toBe(PersistenceErrorCode.CONFLICT);
    expect(error?.details).toMatchObject({ expectedVersion: 40, storedVersion: 41 });
    expect((await adapter.load('fs-v'))?.history).toHaveLength(2);
  });

  it('refuses to recreate a deleted record from a copy read before the delete', async () => {
    await adapter.save('fs-v', state(['one']), { expectedVersion: 0, newVersion: 7 });
    await adapter.delete('fs-v');

    const error = await conflictOf(
      adapter.save('fs-v', state(['one', 'two']), { expectedVersion: 7 })
    );
    expect(error?.code).toBe(PersistenceErrorCode.CONFLICT);
    expect(error?.details).toMatchObject({ storedVersion: null });
    expect(await adapter.load('fs-v')).toBeNull();
  });

  it('reads a file written before versioning as version 0 and accepts a save at 0', async () => {
    await adapter.save('fs-v', state(['one'])); // the old overwrite, no version
    const file = path.join(dir, 'sessions', 'fs-v.json');
    const envelope = JSON.parse(readFileSync(file, 'utf8')) as { data: Record<string, unknown> };
    delete envelope.data.version;
    writeFileSync(file, JSON.stringify(envelope));

    expect(await adapter.getVersion('fs-v')).toBe(0);
    await adapter.save('fs-v', state(['one', 'two']), { expectedVersion: 0, newVersion: 3 });
    expect(await adapter.getVersion('fs-v')).toBe(3);
  });

  it('lets one of two racing saves through and refuses the other', async () => {
    await adapter.save('fs-v', state(['one']), { expectedVersion: 0, newVersion: 1 });
    const results = await Promise.allSettled([
      adapter.save('fs-v', state(['one', 'a']), { expectedVersion: 1 }),
      adapter.save('fs-v', state(['one', 'b']), { expectedVersion: 1 }),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as PersistenceError).code).toBe(PersistenceErrorCode.CONFLICT);
  });

  it('leaves no lock file behind and lists no lock file as a session', async () => {
    await adapter.save('fs-v', state(['one']), { expectedVersion: 0 });
    await adapter.delete('fs-v');
    // Started again under the id: a new life of the session, a new incarnation.
    await adapter.save('fs-v', { ...state(['one']), incarnation: 42 }, { expectedVersion: 0 });
    expect(readdirSync(path.join(dir, 'sessions')).filter(f => f.endsWith('.lock'))).toEqual([]);
    expect((await adapter.list()).map(m => m.id)).toEqual(['fs-v']);
  });

  it('takes over a lock left by a writer that died', async () => {
    const lock = path.join(dir, 'sessions', '.fs-v.json.lock');
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);

    await adapter.save('fs-v', state(['one']), { expectedVersion: 0, newVersion: 5 });
    expect(await adapter.getVersion('fs-v')).toBe(5);
  });

  describe('deletion markers', () => {
    const life = (incarnation: number, outputs: string[]) => ({ ...state(outputs), incarnation });

    it('refuses a first save from the life that was deleted', async () => {
      await adapter.save('fs-v', life(7, ['one']), { expectedVersion: 0 });
      await adapter.delete('fs-v');

      const error = (await adapter
        .save('fs-v', life(7, ['one', 'two']), { expectedVersion: 0 })
        .catch((e: unknown) => e)) as PersistenceError;

      expect(error.code).toBe(PersistenceErrorCode.CONFLICT);
      expect(error.details).toMatchObject({ storedVersion: null });
      expect(await adapter.load('fs-v')).toBeNull();
    });

    it('lets a new life of the id start, and keeps the old marker', async () => {
      await adapter.save('fs-v', life(7, ['one']), { expectedVersion: 0 });
      await adapter.delete('fs-v');
      await adapter.save('fs-v', life(8, ['fresh']), { expectedVersion: 0 });

      expect((await adapter.load('fs-v'))?.history.map(h => h.output)).toEqual(['fresh']);
      const markers = JSON.parse(readFileSync(path.join(dir, 'deleted', 'fs-v.json'), 'utf8'));
      expect(markers.markers.map((m: { incarnation: number }) => m.incarnation)).toEqual([7]);
    });

    it('marks a record from before incarnations as the legacy life', async () => {
      writeFileSync(
        path.join(dir, 'sessions', 'fs-v.json'),
        JSON.stringify({ version: '1.0.0', format: 'json', data: state(['old']) })
      );
      await adapter.delete('fs-v');

      const refused = await adapter
        .save('fs-v', state(['old', 'late']), { expectedVersion: 0 })
        .catch((e: unknown) => e);
      expect((refused as PersistenceError).code).toBe(PersistenceErrorCode.CONFLICT);
    });

    it('leaves no marker for a delete of nothing, or for the retention sweep', async () => {
      await adapter.delete('fs-v');
      await adapter.save('fs-v', life(7, ['one']), { expectedVersion: 0 });
      await adapter.deleteBatch(['fs-v']);

      expect(readdirSync(dir)).not.toContain('deleted');
      await adapter.save('fs-v', life(7, ['one']), { expectedVersion: 0 });
    });

    it('prunes markers older than the keep window on the retention sweep', async () => {
      await adapter.save('fs-v', life(7, ['one']), { expectedVersion: 0 });
      await adapter.delete('fs-v');
      const markerPath = path.join(dir, 'deleted', 'fs-v.json');
      const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
      writeFileSync(markerPath, JSON.stringify({ markers: [{ incarnation: 7, deletedAt: old }] }));

      await adapter.cleanup(new Date(0));

      expect(readdirSync(path.join(dir, 'deleted'))).toEqual([]);
    });
  });
});
