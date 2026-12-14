/**
 * The keyword ruin verdict is opt-in since v3.2.0 (RUIN_RISK_VERDICT=on).
 *
 * A v3.1.1 probe showed the keyword scan misreads plain text both ways: a
 * sentence denying any threat scored HIGH RISK, and one that wipes the only
 * recovery copy got standard guidance. These tests pin the new default (no
 * verdict, no field, no escalation on stderr) and the opt-in (the v3.1 shape,
 * prompt still stripped under minimal).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeThinkingStep } from '../../layers/execution.js';
import { SessionManager } from '../../core/SessionManager.js';
import { TechniqueRegistry } from '../../techniques/TechniqueRegistry.js';
import { VisualFormatter } from '../../utils/VisualFormatter.js';
import { MetricsCollector } from '../../core/MetricsCollector.js';
import { HybridComplexityAnalyzer } from '../../complexity/analyzer.js';
import { ErgodicityManager } from '../../ergodicity/index.js';
import type { ExecuteThinkingStepInput } from '../../types/index.js';
import { loadRiskVerdictMode } from '../../config/RiskVerdict.js';

// scamper always takes the ruin check, and these words are on its gate list.
const RISKY: ExecuteThinkingStepInput = {
  technique: 'scamper',
  problem: 'How to manage my personal investment portfolio?',
  currentStep: 2,
  totalSteps: 8,
  output: 'We could eliminate bonds and invest all savings in high-risk stocks',
  nextStepNeeded: true,
};

async function run(input: ExecuteThinkingStepInput): Promise<Record<string, unknown>> {
  const response = await executeThinkingStep(
    input,
    new SessionManager(),
    TechniqueRegistry.getInstance(),
    new VisualFormatter(true),
    new MetricsCollector(),
    new HybridComplexityAnalyzer(),
    new ErgodicityManager()
  );
  return JSON.parse(response.content[0].text) as Record<string, unknown>;
}

describe('keyword ruin verdict (v3.2.0 opt-in)', () => {
  let stderr: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv('DISABLE_THOUGHT_LOGGING', 'false');
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    stderr.mockRestore();
    vi.unstubAllEnvs();
  });

  it('is off by default: no ruinAssessment in full or minimal responses', async () => {
    vi.stubEnv('RUIN_RISK_VERDICT', '');
    expect(loadRiskVerdictMode()).toBe('off');

    const full = await run({ ...RISKY, verbosity: 'full' });
    const minimal = await run({ ...RISKY, verbosity: 'minimal' });

    expect(full.ruinAssessment).toBeUndefined();
    expect(minimal.ruinAssessment).toBeUndefined();
    // The step itself still runs and records normally.
    expect(full.sessionId).toBeDefined();
    expect(minimal.sessionId).toBeDefined();
  });

  it('writes no ruin escalation or risk warning to stderr by default', async () => {
    vi.stubEnv('RUIN_RISK_VERDICT', 'off');
    for (let i = 0; i < 3; i++) {
      await run({ ...RISKY, verbosity: 'full' });
    }
    const written = stderr.mock.calls.map(call => String(call[0])).join('');
    expect(written).not.toMatch(/Risk Assessment Warning|Risk Assessment Notice|Risk Warning/);
  });

  it('RUIN_RISK_VERDICT=on restores the v3.1 field', async () => {
    vi.stubEnv('RUIN_RISK_VERDICT', 'on');
    const full = await run({ ...RISKY, verbosity: 'full' });
    const ruin = full.ruinAssessment as Record<string, unknown> | undefined;
    expect(ruin).toBeDefined();
    expect(ruin?.required).toBe(true);
    expect(ruin?.assessment).toBeDefined();
    expect(Array.isArray(ruin?.survivalConstraints)).toBe(true);
  });

  it('under minimal, the opt-in verdict keeps its fields and drops its prompt', async () => {
    vi.stubEnv('RUIN_RISK_VERDICT', 'on');
    const minimal = await run({ ...RISKY, verbosity: 'minimal' });
    const ruin = minimal.ruinAssessment as Record<string, unknown> | undefined;
    expect(ruin).toBeDefined();
    expect(ruin?.prompt).toBeUndefined();
    expect(ruin?.assessment).toBeDefined();
  });

  it('an unknown value warns once and runs off, so a typo cannot turn it on', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubEnv('RUIN_RISK_VERDICT', 'yes-please');
    expect(loadRiskVerdictMode()).toBe('off');
    expect(loadRiskVerdictMode()).toBe('off');
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toContain('yes-please');
    errors.mockRestore();
  });
});
