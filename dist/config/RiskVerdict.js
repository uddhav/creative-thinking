let warnedAboutValue;
/**
 * Unset, empty or `off` is off; `on` is on; anything else warns once on
 * stderr and runs off, naming the value it saw.
 */
export function loadRiskVerdictMode() {
    const raw = process.env.RUIN_RISK_VERDICT;
    if (raw === undefined || raw === '' || raw === 'off')
        return 'off';
    if (raw === 'on')
        return 'on';
    if (warnedAboutValue !== raw) {
        warnedAboutValue = raw;
        console.error(`[RiskVerdict] RUIN_RISK_VERDICT="${raw}" is neither 'on' nor 'off'; running with the verdict off.`);
    }
    return 'off';
}
export function riskVerdictEnabled() {
    return loadRiskVerdictMode() === 'on';
}
//# sourceMappingURL=RiskVerdict.js.map