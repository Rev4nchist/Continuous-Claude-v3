export const AUTOSTART_TASK_NAME: 'AgenticOS';

export function planStart(input: {
  portAnswers: boolean;
  buildMtimeMs: number | null;
  newestSourceMtimeMs: number | null;
}): { action: 'already-running' | 'build-then-start' | 'start' };

export function afterBuild(input: { buildOk: boolean; buildExists: boolean }): {
  action: 'start' | 'start-old-build' | 'fail';
  exitCode?: number;
};
