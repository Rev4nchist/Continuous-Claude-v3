// The guard reads an add-only overlay beside the shipped blocklist (card blocklist-job-reviewed).
//
// Contract: the guard reads CCV3_BLOCKLIST_OVERLAY, else ~/.claude/state/blocklist/overlay.json. Same shape as the shipped
// list. The overlay only adds blocks. An env override is safe for the same reason. resetBlocklistForTest clears both reads.
//
// Failure list, one row each:
//   G1 an overlay-only name installs        G2 the overlay weakens a shipped block
//   G3 a bad overlay file breaks installs   G4 no overlay changes an answer
//   G5 the overlay hides a lost shipped list  G6 one bad overlay record makes every install ask, or drops the others
//   G7 a PyPI key in another spelling installs   G8 one bad field drops a clear block
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMaliciousPackage, resetBlocklistForTest } from '../package-install-guard.js';

const SHIPPED = JSON.stringify({ npm: { 'event-stream': { blocked_versions: ['3.3.6'] }, 'bad-all': { blocked_all: true } }, pypi: {} });
let dir = '';
let overlayPath = '';
const overlay = (npm: Record<string, unknown>, pypi: Record<string, unknown> = {}) => writeFileSync(overlayPath, JSON.stringify({ npm, pypi }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ccv3-overlay-'));
  overlayPath = join(dir, 'overlay.json');
  vi.stubEnv('CCV3_BLOCKLIST_OVERLAY', overlayPath);
  resetBlocklistForTest(() => SHIPPED);
});
afterEach(() => {
  resetBlocklistForTest(null);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('blocklist overlay', () => {
  it('G1 a name only in the overlay is blocked', () => {
    overlay({ 'fresh-bad': { blocked_all: true } });
    expect(checkMaliciousPackage('fresh-bad', '1.0.0', 'npm').blocked).toBe(true);
    expect(checkMaliciousPackage('Fresh_Bad', undefined, 'pypi').blocked).toBe(false);
  });

  it('G2 a shipped block holds when the overlay says otherwise, and versions add up', () => {
    overlay({ 'bad-all': { blocked_all: false }, 'event-stream': { blocked_versions: ['4.0.0'] } });
    expect(checkMaliciousPackage('bad-all', '1.0.0', 'npm').blocked).toBe(true);
    expect(checkMaliciousPackage('event-stream', '3.3.6', 'npm').blocked).toBe(true);
    expect(checkMaliciousPackage('event-stream', '4.0.0', 'npm').blocked).toBe(true);
  });

  it.each([['not JSON', '{"npm": {'], ['wrong shape', '[1]'], ['null', 'null']])('G3 overlay %s: the shipped list applies and nothing asks', (_n, text) => {
    writeFileSync(overlayPath, text);
    expect(checkMaliciousPackage('bad-all', '1.0.0', 'npm').blocked).toBe(true);
    const clean = checkMaliciousPackage('left-pad', '1.0.0', 'npm');
    expect(clean.blocked).toBe(false);
    expect(clean.unavailable).toBeUndefined();
  });

  it('G4 no overlay file: the answers of today', () => {
    expect(checkMaliciousPackage('bad-all', '1.0.0', 'npm').blocked).toBe(true);
    expect(checkMaliciousPackage('left-pad', '1.0.0', 'npm')).toEqual({ blocked: false });
  });

  it('G5 an unreadable shipped list still says unavailable', () => {
    overlay({ 'fresh-bad': { blocked_all: true } });
    resetBlocklistForTest(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
    expect(checkMaliciousPackage('left-pad', '1.0.0', 'npm').unavailable).toMatch(/ENOENT/);
  });

  it('G6 a bad overlay record is ignored and logged; the other records still block', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    overlay({ broken: null, wrong: { blocked_all: 'yes' }, 'fresh-bad': { blocked_all: true } });
    expect(checkMaliciousPackage('broken', '1.0.0', 'npm')).toEqual({ blocked: false });
    expect(checkMaliciousPackage('wrong', '1.0.0', 'npm')).toEqual({ blocked: false });
    expect(checkMaliciousPackage('fresh-bad', '1.0.0', 'npm').blocked).toBe(true);
    expect(checkMaliciousPackage('left-pad', '1.0.0', 'npm')).toEqual({ blocked: false });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('G7 a PyPI overlay key matches by its normalised name', () => {
    overlay({}, { Fresh_Bad: { blocked_all: true } });
    expect(checkMaliciousPackage('fresh-bad', '1.0.0', 'pypi').blocked).toBe(true);
  });

  it('G8 a clear block beside a bad field still blocks', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    overlay({ 'half-bad': { blocked_all: true, blocked_versions: 'x' } });
    expect(checkMaliciousPackage('half-bad', '1.0.0', 'npm').blocked).toBe(true);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
