/**
 * Opt-in keyword risk verdict (v3.2.0).
 *
 * The verdict comes from `assessRuinRisk`, a keyword scan of the problem and
 * the step output. It feeds the `ruinAssessment` response field, the risk
 * dismissal tracker and the escalation warnings on stderr. A probe of v3.1.1
 * showed it misreads plain text in both directions: "There is no threat to
 * survival and there is no deadline." scored HIGH RISK, and "This action
 * wipes our sole recovery copy. No backups exist." got standard guidance.
 * Warnings that wrong are noise at best and false comfort at worst, so the
 * default is off.
 *
 * `RUIN_RISK_VERDICT=on` restores the v3.1 behaviour for an operator who
 * wants it. Nothing else changes with the flag: the ergodicity prompt and
 * the risk discovery path run either way.
 *
 * Read on every call, as `loadStepOrderMode` is, so the CLI (one process per
 * call) and the MCP server (one process for many) see the value the same way.
 */
export type RiskVerdictMode = 'off' | 'on';

let warnedAboutValue: string | undefined;

/**
 * Unset, empty or `off` is off; `on` is on; anything else warns once on
 * stderr and runs off, naming the value it saw.
 */
export function loadRiskVerdictMode(): RiskVerdictMode {
  const raw = process.env.RUIN_RISK_VERDICT;
  if (raw === undefined || raw === '' || raw === 'off') return 'off';
  if (raw === 'on') return 'on';
  if (warnedAboutValue !== raw) {
    warnedAboutValue = raw;
    console.error(
      `[RiskVerdict] RUIN_RISK_VERDICT="${raw}" is neither 'on' nor 'off'; running with the verdict off.`
    );
  }
  return 'off';
}

export function riskVerdictEnabled(): boolean {
  return loadRiskVerdictMode() === 'on';
}
