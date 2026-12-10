// Card coord-tests-slowdown: the git program that test setup code calls.
// On Windows `git` is the Git\cmd\git.exe wrapper, which starts git.exe a second time: `--version` took 45 ms through it and 27 ms direct.
// The slow coordination test files build real repositories with hundreds of git calls, so they call the program direct.
// Other systems, and a Windows machine without that file, keep `git`. This file is no test and the gate does not list it.
import fs from 'node:fs';
import path from 'node:path';

export function gitProgram(env = process.env, exists = fs.existsSync, platform = process.platform) {
  if (platform !== 'win32') return 'git';
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)) {
    const bin = path.join(root, 'Git', 'mingw64', 'bin', 'git.exe');
    if (exists(bin)) return bin;
  }
  return 'git';
}

export const GIT = gitProgram();
