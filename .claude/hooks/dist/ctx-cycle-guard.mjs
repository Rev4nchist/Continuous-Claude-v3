#!/usr/bin/env node
import{createRequire as __hookCreateRequire}from'module';const require=__hookCreateRequire(import.meta.url);

// src/lib/trace-boot.ts
import fs from "fs";
import { homedir } from "os";
import { basename, join, resolve, sep } from "path";
import { syncBuiltinESMExports } from "module";

// src/shared/guard-log.ts
var SECRET_WORD = "(?:key|token|secret|passw(?:or)?d|pwd|auth|credential|cookie)";
var NAME_START = "(?<![\\w.-])";
var ASSIGNED_NAME = `${NAME_START}(?=[\\w.-]*?${SECRET_WORD})([\\w.-]+)`;
var FLAG_NAME = `${NAME_START}(?=[\\w.]*-[\\w.-]*?${SECRET_WORD})([\\w.-]+)`;
var MASKS = [
  // A URL inside quotes may hold a password with a space: the closing quote ends it, not the space.
  [/(["'])([a-z][\w+.-]*:\/\/)[^\s/@:"']+:(?:(?!\1)[^/@])+@/gi, "$1$2***@"],
  [/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, "$1***@"],
  // `curl -u user:pass`, `curl --user user:pass`. A numeric user (`docker run -u 1000:1000`) is a uid:gid.
  // Quoting decides where the credential ends: `-u "user:two words"`, `-u user:"two words"`.
  [/(\s(?:-u[\s=]*|--user[\s=]+)")(?!\d+:)([^":]+):[^"]*"/g, '$1$2:***"'],
  [/(\s(?:-u[\s=]*|--user[\s=]+)')(?!\d+:)([^':]+):[^']*'/g, "$1$2:***'"],
  [/(\s(?:-u[\s=]*|--user[\s=]+))(?!\d+:)([^\s:"']+):(?:"[^"]*"|'[^']*'|[^\s"'])+/g, "$1$2:***"],
  // `mysql -uroot -pS3cret`: the password is glued to -p. Case matters: -P is the port.
  [/(\b(?:mysql|mariadb)\w*\b[^|;&\n]*?\s-p)(?:"[^"]*"|'[^']*'|[^\s"'])+/g, "$1***"],
  // `sshpass -p pw ssh host`
  [/(\bsshpass\s+-p\s*)(?:"[^"]*"|'[^']*'|[^\s"']+)/g, "$1***"],
  [/\b(Bearer|Basic|Token)\s+[^\s'"]+/gi, "$1 ***"],
  [new RegExp(`${ASSIGNED_NAME}(\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s'"]+)`, "gi"), "$1$2***"],
  [new RegExp(`${FLAG_NAME}(\\s+)("[^"]*"|'[^']*'|[^\\s'"-][^\\s'"]*)`, "gi"), "$1$2***"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "***"],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "***"],
  [/\bgithub_pat_\w+/g, "***"],
  [/\bxox[abprs]-[\w-]+/g, "***"],
  [/\bnpm_[A-Za-z0-9]{20,}/g, "***"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "***"],
  [/\bAIza[\w-]{30,}/g, "***"],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "***"],
  // Any other long opaque run that mixes letters and digits (hex, base64url keys).
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, "***"]
];
function guardSource(env) {
  const named = env.CCV3_GUARD_SOURCE;
  if (named === "test" || named === "probe") return named;
  if (Object.hasOwn(env, "VITEST")) return "test";
  return env.CCV3_GUARD_DECISIONS_LOG ? "probe" : "live";
}
var MARK_OPEN = String.fromCharCode(57344);
var MARK_CLOSE = String.fromCharCode(57345);
var UUID_MARK = new RegExp(`${MARK_OPEN}(\\d+)${MARK_CLOSE}`, "g");
var PATH_MASKS = [
  ...MASKS.slice(0, -1),
  [/\b(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{32,}/g, "***"]
];

// src/lib/trace-boot.ts
var TRACE_MARKER = "__CCV3_HOOK_TRACE_V1__";
var HOT_PROGRAMS = [
  "architecture-stats-sync",
  "commit-preflight",
  "decision-gate",
  "destructive-command-guard",
  "git-commit-roadmap",
  "file-claims",
  "holdout-scan",
  "hook-health-monitor",
  "identity-probe",
  "lane-agent-tag",
  "lane-board-republish-reminder",
  "lane-context",
  "mcp-activity-tracker",
  "msys-crash-capture",
  "package-install-guard",
  "periodic-extract",
  "pr-opened-review-loop",
  "pre-pr-gate",
  "roadmap-completion",
  "roadmap-reconcile",
  "rule-router",
  "scan-scope-guard",
  "session-register",
  "session-start-context-loaders",
  "session-start-continuity",
  "session-start-docker",
  "session-start-init-check",
  "session-start-intel-prune",
  "session-start-memory-loaders",
  "smarter-everyday",
  "test-run-tracker"
];
var DAY_CAP_BYTES = 32 * 1024 * 1024;
var PRUNE_DAYS = 10;
var STDIN_KEEP = 64 * 1024;
var STDOUT_KEEP = 8 * 1024;
var ERROR_MAX = 120;
function traceModeFrom(env, modeText) {
  if (env.CCV3_HOOK_TRACE === "0") return "off";
  const t = (modeText ?? "").trim().toLowerCase();
  return t === "off" || t === "all" ? t : "hot";
}
function readTraceMode(env, read = (p) => fs.readFileSync(p, "utf8")) {
  let text = null;
  try {
    text = read(env.CCV3_HOOK_TRACE_MODE_FILE || join(homedir(), ".claude", "state", "hook-trace-mode"));
  } catch {
  }
  return traceModeFrom(env, text);
}
function shouldTrace(name, mode) {
  return mode === "all" || mode === "hot" && HOT_PROGRAMS.includes(name);
}
var realPath = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return resolve(p);
  }
};
var caseKey = (p) => process.platform === "win32" ? p.toLowerCase() : p;
function underLiveDist(script, home) {
  if (!script) return false;
  try {
    return caseKey(realPath(script)).startsWith(caseKey(realPath(join(home, ".claude", "hooks", "dist"))) + sep);
  } catch {
    return false;
  }
}
function traceSource(env, script = process.argv[1], home = homedir()) {
  const g = guardSource(env);
  if (g !== "live") return g;
  if (env.CCV3_HOOK_TRACE_DIR) return "probe";
  return underLiveDist(script, home) ? "live" : "probe";
}
var traceDir = (env) => env.CCV3_HOOK_TRACE_DIR || join(homedir(), ".claude", "cache");
var SESSION_ID = /^[A-Za-z0-9._:-]{1,100}$/;
var EVENT_NAME = /^[A-Za-z]{1,40}$/;
var TOOL_NAME = /^[\w.:-]{1,100}$/;
var pick = (v, re) => typeof v === "string" && re.test(v) ? v : null;
function extractPayloadFields(text) {
  try {
    const o = JSON.parse(text);
    if (o && typeof o === "object" && !Array.isArray(o)) {
      return { sessionId: pick(o.session_id, SESSION_ID), event: pick(o.hook_event_name, EVENT_NAME), tool: pick(o.tool_name, TOOL_NAME) };
    }
  } catch {
  }
  const key = (k, re) => pick(new RegExp(`"${k}"\\s*:\\s*"([^"\\\\]{1,100})"`).exec(text)?.[1], re);
  return { sessionId: key("session_id", SESSION_ID), event: key("hook_event_name", EVENT_NAME), tool: key("tool_name", TOOL_NAME) };
}
function classifyObject(o) {
  const hso = o.hookSpecificOutput ?? {};
  const pd = hso.permissionDecision ?? o.permissionDecision;
  if (pd === "deny" || pd === "ask" || pd === "allow") return pd;
  if (o.decision === "block" || o.result === "block") return "block";
  if (typeof hso.additionalContext === "string") return "inject";
  if (typeof o.systemMessage === "string") return "message";
  return "none";
}
function classifyOut(text) {
  const t = text.trim();
  if (!t) return "none";
  try {
    const o = JSON.parse(t);
    return o && typeof o === "object" && !Array.isArray(o) ? classifyObject(o) : "none";
  } catch {
  }
  const pd = /"permissionDecision"\s*:\s*"(deny|ask|allow)"/.exec(t)?.[1];
  if (pd) return pd;
  if (/"decision"\s*:\s*"block"/.test(t)) return "block";
  if (/"additionalContext"\s*:/.test(t)) return "inject";
  if (/"systemMessage"\s*:/.test(t)) return "message";
  return "none";
}
var ERROR_WORD = /^[A-Za-z0-9_.]{1,40}$/;
var ERROR_CODE = /^[A-Za-z0-9_]{1,40}$/;
function maskError(err) {
  if (!(err instanceof Error)) return typeof err;
  try {
    const rawName = err.name;
    const name = typeof rawName === "string" && ERROR_WORD.test(rawName) ? rawName : "Error";
    const code = err.code;
    return (typeof code === "string" && ERROR_CODE.test(code) ? `${name}/${code}` : name).slice(0, ERROR_MAX);
  } catch {
    return "Error";
  }
}
var round1 = (n) => Math.round(n * 10) / 10;
var cpuField = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? round1(n) : null;
function cpuUsageMs(read = () => process.cpuUsage()) {
  try {
    const u = read();
    return { cpuUserMs: cpuField(u.user / 1e3), cpuSysMs: cpuField(u.system / 1e3) };
  } catch {
    return { cpuUserMs: null, cpuSysMs: null };
  }
}
function buildRow(i) {
  return {
    ts: i.ts.toISOString(),
    name: i.name,
    event: i.event,
    tool: i.tool,
    startupMs: round1(i.startupMs),
    durationMs: round1(i.durationMs),
    exitCode: i.code === 0 ? 0 : 1,
    code: i.code,
    sessionId: i.sessionId,
    out: i.out,
    error: i.error,
    source: i.source,
    cpuUserMs: cpuField(i.cpuUserMs),
    cpuSysMs: cpuField(i.cpuSysMs)
  };
}
var DAY_FILE = /^hook-trace-(\d{4}-\d{2}-\d{2})\.(?:jsonl|dropped)$/;
function pruneOld(dir, day, days) {
  const cutoff = new Date(Date.parse(`${day}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
  for (const f of fs.readdirSync(dir)) {
    const m = DAY_FILE.exec(f);
    if (m && m[1] < cutoff) {
      try {
        fs.unlinkSync(join(dir, f));
      } catch {
      }
    }
  }
}
function bumpDropped(file) {
  let n = 0;
  try {
    n = Number(JSON.parse(fs.readFileSync(file, "utf8")).dropped) || 0;
  } catch {
  }
  fs.writeFileSync(file, `${JSON.stringify({ dropped: n + 1, ts: (/* @__PURE__ */ new Date()).toISOString() })}
`);
}
function appendTraceRow(row, opts = {}) {
  try {
    const dir = opts.dir ?? traceDir(process.env);
    const day = row.ts.slice(0, 10);
    const file = join(dir, `hook-trace-${day}.jsonl`);
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      fs.mkdirSync(dir, { recursive: true });
      try {
        pruneOld(dir, day, opts.pruneDays ?? PRUNE_DAYS);
      } catch {
      }
    }
    if (size >= (opts.capBytes ?? DAY_CAP_BYTES)) {
      bumpDropped(join(dir, `hook-trace-${day}.dropped`));
      return "dropped";
    }
    fs.appendFileSync(file, `${JSON.stringify(row)}
`);
    return "written";
  } catch {
    return "error";
  }
}
var keep = (cur, chunk, max) => {
  if (cur.length >= max) return cur;
  const s = typeof chunk === "string" ? chunk : chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : "";
  return cur + s.slice(0, max - cur.length);
};
function lazyTap(name, onStream) {
  const d = Object.getOwnPropertyDescriptor(process, name);
  if (!d || !d.get || !d.configurable) return;
  const orig = d.get;
  let seen;
  Object.defineProperty(process, name, {
    configurable: true,
    enumerable: d.enumerable,
    get() {
      const s = orig.call(this);
      if (s && s !== seen) {
        seen = s;
        try {
          onStream(s);
        } catch {
        }
      }
      return s;
    }
  });
}
function bootTrace(env = process.env, _bootCall) {
  try {
    if (!process.argv[1]) return;
    const name = basename(process.argv[1], ".mjs");
    if (!shouldTrace(name, readTraceMode(env))) return;
    const startupMs = process.uptime() * 1e3;
    const t0 = performance.now();
    const state = { v: 1, stdinTouched: false, stdoutTouched: false };
    globalThis[TRACE_MARKER] = state;
    let stdinText = "";
    let stdoutText = "";
    let errText = null;
    const rawRead = fs.readFileSync;
    fs.readFileSync = function(...args) {
      const r = rawRead.apply(this, args);
      try {
        if (args[0] === 0 || args[0] === "/dev/stdin") stdinText = keep(stdinText, r, STDIN_KEEP);
      } catch {
      }
      return r;
    };
    try {
      Object.defineProperty(fs.readFileSync, "name", { value: "readFileSync", configurable: true });
      Object.defineProperty(fs.readFileSync, "length", { value: 2, configurable: true });
    } catch {
    }
    syncBuiltinESMExports();
    lazyTap("stdin", (s) => {
      state.stdinTouched = true;
      const emit = s.emit;
      s.emit = function(ev, chunk) {
        if (ev === "data") {
          try {
            stdinText = keep(stdinText, chunk, STDIN_KEEP);
          } catch {
          }
        }
        return emit.apply(this, arguments);
      };
    });
    lazyTap("stdout", (s) => {
      state.stdoutTouched = true;
      const write = s.write;
      s.write = function(chunk) {
        try {
          stdoutText = keep(stdoutText, chunk, STDOUT_KEEP);
        } catch {
        }
        return write.apply(this, arguments);
      };
    });
    process.on("uncaughtExceptionMonitor", (err) => {
      try {
        errText = maskError(err);
      } catch {
      }
    });
    process.on("exit", (code) => {
      try {
        const f = extractPayloadFields(stdinText);
        const row = buildRow({
          ts: /* @__PURE__ */ new Date(),
          name,
          event: f.event,
          tool: f.tool,
          startupMs,
          durationMs: performance.now() - t0,
          code: typeof code === "number" ? code : 0,
          sessionId: f.sessionId,
          out: classifyOut(stdoutText),
          error: errText,
          source: traceSource(env, process.argv[1]),
          // Read in the exit handler, as the last step before the row: the number covers the whole run. A failed read gives two nulls and the row is still written.
          ...cpuUsageMs()
        });
        appendTraceRow(row, { dir: traceDir(env) });
      } catch {
      }
    });
  } catch {
  }
}
if (!Object.hasOwn(process.env, "VITEST")) bootTrace(process.env, "__CCV3_HOOK_TRACE_BOOT_V1__");

// src/ctx-cycle-guard.ts
import * as fs3 from "node:fs";
import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path2 from "node:path";
import { pathToFileURL } from "node:url";

// src/shared/precompact-signals.ts
import * as fs2 from "fs";
import * as path from "path";
var PENDING_TAP_MAX_AGE_MS = 2 * 60 * 60 * 1e3;
var LAND_LOCK_MAX_AGE_MS = 30 * 60 * 1e3;
var SCAN_CHUNK_BYTES = 8 * 1024 * 1024;
var MAX_RECORD_BYTES = 16 * 1024 * 1024;
var END_WORD = /\b(PRE-PR|HOOK BUILD|HEAVY) END\b/i;
var VOID_WORD = /\bVOID\b/;
var START_AT = String.raw`\b(?:PRE-PR|HOOK BUILD|HEAVY) START\b`;
var NOT_WORD = String.raw`(?!\s{1,3}word\b)`;
var CLOCK = String.raw`\b(?:[01]?\d|2[0-3]):[0-5]\d`;
var START_SHAPES = [
  // It opens a line, a sentence or a "|" part. A date, a clock time or "PR A" may lead it.
  String.raw`(?:^[-* ]{0,3}|[.;!|]\s{1,3})(?:(?:\d{1,2}-\d{1,2}|${CLOCK}(?::\d{2})?|C[SD]T|PR [A-Z])[\s,:]{1,3}){0,4}${START_AT}${NOT_WORD}`,
  // A clock time stands just after it in the same sentence,
  String.raw`${START_AT}[^\n.;!|]{0,12}?${CLOCK}`,
  // or before it in the same sentence,
  String.raw`${CLOCK}[^\n.;!|]{0,45}?${START_AT}`
].map((shape) => new RegExp(shape, "im"));
var REPORT_SHAPES = [
  // A head sha follows the word, at once or after "on", "at" or "head",
  String.raw`${START_AT}${NOT_WORD}(?:[^\n.;,|]{0,40}?\b(?:on|at|head))?\s{1,3}(?=[a-f]{0,39}\d)[0-9a-f]{7,40}\b`,
  // or a bracket after it names the head,
  String.raw`${START_AT}${NOT_WORD}[^\n.;,(|]{0,40}?\([^\n.;)|]{0,60}?\bhead (?=[a-f]{0,39}\d)[0-9a-f]{7,40}\b`,
  // or the run facts that rule V7.2 puts in a start note: free memory, load, the end time, a pid, the wait for the lock.
  String.raw`${START_AT}${NOT_WORD}[^\n.;|]{0,60}?\b(?:(?:free|load)[ :=~]{1,3}\d|\d{1,3}(?:\.\d{1,2})? ?GB free|ends? (?:at )?\d{1,2}:\d{2}|pid \d|waiting for the lock)`
].map((shape) => new RegExp(shape, "im"));
var AWAITED = /((?:WAITS ON|NEXT):[^\n.;!|,]{0,60}?)\b(?:PRE-PR|HOOK BUILD|HEAVY) START\b/gi;
function saysStart(note) {
  const report = note.replace(AWAITED, "$1");
  return START_SHAPES.some((shape) => shape.test(note)) || REPORT_SHAPES.some((shape) => shape.test(report));
}
function startWithoutEnd(board, sessionId) {
  const lanes = board?.lanes;
  if (!Array.isArray(lanes)) return null;
  for (const l of lanes) {
    const lane = l;
    if (!lane || lane.owner_session_id !== sessionId || lane.state === "done") continue;
    const note = typeof lane.note === "string" ? lane.note : "";
    if (saysStart(note) && !END_WORD.test(note) && !VOID_WORD.test(note)) return true;
  }
  return false;
}
var norm = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
function pendingTapFor(offers, cwd, nowMs) {
  const mine = norm(cwd);
  for (const o of offers) {
    const offer = o;
    if (!offer || offer.open !== true || typeof offer.cwd !== "string" || !offer.cwd) continue;
    const at = typeof offer.at === "string" ? Date.parse(offer.at) : NaN;
    if (!Number.isFinite(at) || nowMs - at >= PENDING_TAP_MAX_AGE_MS) continue;
    const theirs = norm(offer.cwd);
    if (mine === theirs || mine.startsWith(`${theirs}/`) || theirs.startsWith(`${mine}/`)) return true;
  }
  return false;
}
function runLockLiveFor(records, sid8, nowMs) {
  if (!sid8) return false;
  for (const r of records) {
    const rec = r;
    if (!rec || typeof rec.session !== "string" || typeof rec.expiresAt !== "number") continue;
    if (rec.expiresAt > nowMs && rec.session.includes(`#${sid8}`)) return true;
  }
  return false;
}
function runLockStateFor(dir, sid8, nowMs) {
  let names;
  try {
    names = fs2.readdirSync(dir);
  } catch (e) {
    return e?.code === "ENOENT" ? "safe" : "unreadable";
  }
  const records = [];
  for (const n of names) {
    if (!n.endsWith(".lock") || n === "gate.lock") continue;
    try {
      const rec = JSON.parse(fs2.readFileSync(path.join(dir, n), "utf8"));
      if (!rec || typeof rec !== "object" || Array.isArray(rec) || !("session" in rec) || typeof rec.session !== "string" && rec.session !== null || typeof rec.expiresAt !== "number") return "unreadable";
      records.push(rec);
    } catch {
      return "unreadable";
    }
  }
  return runLockLiveFor(records, sid8, nowMs) ? "unsafe" : "safe";
}
function landLockLive(mtimeMs, nowMs) {
  return mtimeMs !== null && nowMs - mtimeMs < LAND_LOCK_MAX_AGE_MS;
}

// src/ctx-cycle-guard.ts
var LANE_BOARD_TIMEOUT_MS = 1e4;
var GuardReasonError = class extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
    this.name = "GuardReasonError";
  }
  reason;
};
async function evaluateGuard(deps, args, now) {
  try {
    const sid8 = args.sessionId.slice(0, 8);
    const reasons = [];
    const run = deps.runLockState(sid8, now);
    if (run === "unsafe") reasons.push("run-lock live");
    else if (run === "unreadable") reasons.push("run-lock unreadable");
    const land = deps.landLock(now);
    if (land === "live") reasons.push("land-lock live");
    else if (land === "error") reasons.push("land-lock unreadable");
    const pub = deps.publishLock(sid8, now);
    if (pub === "live") reasons.push("publish-lock live");
    else if (pub === "error") reasons.push("publish-lock unreadable");
    const offers = deps.offers(args.cwd ?? "", now);
    if (offers === "pending") reasons.push("ship-ask offer pending");
    else if (offers === "error") reasons.push("offers unreadable");
    if (reasons.length > 0) return { deferred: true, reasons };
    let start;
    try {
      start = await deps.startWithoutEnd(args.sessionId);
    } catch (e) {
      if (!(e instanceof GuardReasonError)) throw e;
      reasons.push(e.reason);
      return { deferred: true, reasons };
    }
    if (start === true) reasons.push("start word without an end");
    else if (start === null) reasons.push("lane board unreadable");
    return { deferred: reasons.length > 0, reasons };
  } catch {
    return { deferred: true, reasons: ["guard-error"] };
  }
}
var PUBLISH_LOCK_MAX_AGE_MS = 20 * 60 * 1e3;
var isMissing = (e) => e?.code === "ENOENT";
function realGuardDeps(home, env = process.env, laneTimeoutMs = LANE_BOARD_TIMEOUT_MS, laneMaxBuffer = 32 * 1024 * 1024) {
  const state = (...p) => path2.join(home, ".claude", "state", ...p);
  const laneCli = path2.join(home, ".claude", "scripts", "lane.mjs");
  return {
    runLockState: (sid8, now) => runLockStateFor(env.RUN_LOCK_DIR || state("run-locks"), sid8, now),
    landLock: (now) => {
      try {
        return landLockLive(fs3.statSync(env.CCV3_LAND_LOCK || state("land.lock")).mtimeMs, now) ? "live" : "none";
      } catch (e) {
        return isMissing(e) ? "none" : "error";
      }
    },
    publishLock: (sid8, now) => {
      let text;
      try {
        text = fs3.readFileSync(env.WRAP_ALL_PUBLISH_LOCK || state("lane-dash", "publish.lock"), "utf8");
      } catch (e) {
        return isMissing(e) ? "none" : "error";
      }
      try {
        const rec = JSON.parse(text);
        if (typeof rec.session !== "string" || !rec.session.startsWith(sid8)) return "none";
        const at = typeof rec.at === "number" ? rec.at : typeof rec.at === "string" ? Date.parse(rec.at) : NaN;
        if (!Number.isFinite(at)) return "error";
        return now - at < PUBLISH_LOCK_MAX_AGE_MS ? "live" : "none";
      } catch {
        return "error";
      }
    },
    offers: (cwd, now) => {
      let text;
      try {
        text = fs3.readFileSync(env.CCV3_DECISIONS_FILE || state("ccv3-mods", "decisions.json"), "utf8");
      } catch (e) {
        return isMissing(e) ? "none" : "error";
      }
      try {
        const offers = JSON.parse(text).offers ?? {};
        return cwd !== "" && pendingTapFor(Object.values(offers), cwd, now) ? "pending" : "none";
      } catch {
        return "error";
      }
    },
    startWithoutEnd: (sessionId) => new Promise((resolve2, reject) => {
      execFile("node", [laneCli, "mine", "--json"], { timeout: laneTimeoutMs, windowsHide: true, maxBuffer: laneMaxBuffer, env: { ...env, CLAUDE_CODE_SESSION_ID: sessionId } }, (err, stdout) => {
        if (err) {
          const e = err;
          const reason = e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "lane-board output too large" : e.killed === true ? "lane-board read timed out" : "lane-board read failed";
          reject(new GuardReasonError(reason));
          return;
        }
        let lanes;
        try {
          lanes = JSON.parse(stdout);
        } catch {
          reject(new GuardReasonError("lane-board output unparsable"));
          return;
        }
        try {
          resolve2(startWithoutEnd({ lanes }, sessionId));
        } catch (e) {
          reject(e);
        }
      });
    })
  };
}
function argOf(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : void 0;
}
async function main(argv, env = process.env) {
  const sessionId = argOf(argv, "--session") ?? "";
  if (sessionId === "") return { deferred: true, reasons: ["no session id"] };
  const home = argOf(argv, "--home") || env.HOME || env.USERPROFILE || os.homedir();
  return evaluateGuard(realGuardDeps(home, env), { sessionId, cwd: argOf(argv, "--cwd") }, Date.now());
}
var isMain = (() => {
  try {
    return process.argv[1] !== void 0 && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  main(process.argv.slice(2)).then((r) => {
    process.stdout.write(`${JSON.stringify(r)}
`);
  }, () => {
    process.stdout.write('{"deferred":true,"reasons":["guard-error"]}\n');
  });
}
export {
  GuardReasonError,
  LANE_BOARD_TIMEOUT_MS,
  evaluateGuard,
  main,
  realGuardDeps
};
