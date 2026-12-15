/**
 * The pwsh walker budget for behaviour rows. The live budget (WALKER_BUDGET_MS, 6 s) is a guard limit: a walker that overruns it fails closed.
 * A behaviour row checks what the parser reads, not how fast the machine starts pwsh. Under a full test run a cold pwsh start passed 6 s and
 * rows failed with "pwsh timeout" (card hooks-flaky-files). A row that tests the timeout itself passes its own timeoutMs, which wins.
 */
export const ROW_WALKER_BUDGET_MS = 30_000;
