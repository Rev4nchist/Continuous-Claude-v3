export const AUTOSTART_TASK_NAME: 'AgenticOS';

export function planStart(input: {
  portAnswers: boolean;
  buildMtimeMs: number | null;
  newestSourceMtimeMs: number | null;
}): { action: 'already-running' | 'build-then-start' | 'start' };

export function backupPath(appDir: string): string;

export function buildKeepingOld(input: {
  appDir: string;
  runBuild: () => boolean;
  fsOps?: { renameSync: (from: string, to: string) => void };
}): { ok: boolean; restored: boolean; restoreError?: string };

export function openServerLog(logDir: string, logFile: string): number;

export function afterBuild(input: { buildOk: boolean; buildExists: boolean }): {
  action: 'start' | 'start-old-build' | 'fail';
  exitCode?: number;
};
