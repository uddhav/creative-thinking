/**
 * Release bump PRs run CI.
 *
 * pr-version-bump.yml opens its PR with GITHUB_TOKEN. GitHub starts that
 * PR's pull_request workflows but holds them as "action_required" until
 * someone with write access approves them (#536's runs sat that way), so a
 * bump PR shows no checks unless someone clicks. workflow_dispatch is exempt
 * from the hold, so the job now dispatches ci.yml on the bump branch after it
 * pushes. This test is the gate for the three parts that
 * make that work: the job may dispatch (actions: write), the dispatch names
 * ci.yml and the bump branch and comes after the push, and ci.yml still
 * accepts workflow_dispatch.
 *
 * Breaks: drop the dispatch step; drop actions: write; move the dispatch
 * above the push; drop workflow_dispatch from ci.yml.
 */
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';

const bump = readFileSync('.github/workflows/pr-version-bump.yml', 'utf8');
const ci = readFileSync('.github/workflows/ci.yml', 'utf8');

describe('release bump PRs run CI', () => {
  it('the bump job may dispatch workflows', () => {
    expect(bump).toMatch(/^\s+actions: write\b/m);
  });

  it('dispatches ci.yml on the bump branch after pushing it', () => {
    const dispatch = bump.indexOf('gh workflow run ci.yml --ref "$branch_name"');
    const push = bump.indexOf('git push origin "$branch_name"');
    expect(dispatch, 'no ci.yml dispatch on the bump branch').toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(-1);
    expect(dispatch, 'CI is dispatched before the branch exists on GitHub').toBeGreaterThan(push);
  });

  it('ci.yml still accepts workflow_dispatch', () => {
    const on = ci.slice(ci.indexOf('\non:'), ci.indexOf('\nenv:'));
    expect(on).toMatch(/^\s+workflow_dispatch:/m);
  });
});
