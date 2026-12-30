#!/usr/bin/env node
import{createRequire as __hookCreateRequire}from'module';const require=__hookCreateRequire(import.meta.url);

// src/lib/trace-boot.ts
import fs from "fs";
import { homedir } from "os";
import { basename, join, resolve, sep } from "path";
import { syncBuiltinESMExports } from "module";

// src/shared/guard-log.ts
var PATH_CHARS = 300;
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
function maskSecrets(text) {
  return MASKS.reduce((acc, [re, to]) => acc.replace(re, to), text);
}
var MASK_INPUT_CHARS = 4096;
function boundedForMask(text) {
  if (text.length <= MASK_INPUT_CHARS) return text;
  let head = text.slice(0, MASK_INPUT_CHARS);
  const quote = head.search(/["']/);
  if (quote >= 0) head = head.slice(0, quote);
  let end = head.length;
  while (end > 0 && !/\s/.test(head[end - 1])) end -= 1;
  return `${head.slice(0, end)}***`;
}
function guardSource(env) {
  const named = env.CCV3_GUARD_SOURCE;
  if (named === "test" || named === "probe") return named;
  if (Object.hasOwn(env, "VITEST")) return "test";
  return env.CCV3_GUARD_DECISIONS_LOG ? "probe" : "live";
}
var UUID_SEGMENT = /(^|[\\/])([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=$|[\\/.])/gi;
var MARK_OPEN = String.fromCharCode(57344);
var MARK_CLOSE = String.fromCharCode(57345);
var UUID_MARK = new RegExp(`${MARK_OPEN}(\\d+)${MARK_CLOSE}`, "g");
var PATH_MASKS = [
  ...MASKS.slice(0, -1),
  [/\b(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{32,}/g, "***"]
];
function maskedPath(value, max = PATH_CHARS) {
  if (typeof value !== "string" || !value) return void 0;
  const kept = [];
  const shielded = boundedForMask(value).replace(UUID_SEGMENT, (_m, sep4, uuid) => {
    kept.push(uuid);
    return `${sep4}${MARK_OPEN}${kept.length - 1}${MARK_CLOSE}`;
  });
  const masked = PATH_MASKS.reduce((acc, [re, to]) => acc.replace(re, to), shielded);
  return masked.replace(UUID_MARK, (m, i) => kept[Number(i)] ?? m).slice(0, max);
}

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
var DAY_CAP_BYTES = 128 * 1024 * 1024;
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
    let size2 = 0;
    try {
      size2 = fs.statSync(file).size;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      fs.mkdirSync(dir, { recursive: true });
      try {
        pruneOld(dir, day, opts.pruneDays ?? PRUNE_DAYS);
      } catch {
      }
    }
    if (size2 >= (opts.capBytes ?? DAY_CAP_BYTES)) {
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

// src/pre-compact-dispatcher.ts
import * as fs11 from "fs";
import * as os4 from "os";
import * as path9 from "path";

// src/pre-compact-extract.ts
import * as fs2 from "fs";
import * as os from "os";

// src/lib/spawn-hidden.ts
import { spawn } from "child_process";
import { tmpdir } from "os";
import { join as join2 } from "path";
var RELAY_ERROR_LOG = join2(tmpdir(), "ccv3-spawn-hidden.log");
var RELAY_LAUNCH_FAILED = 127;
var RELAY_SCRIPT = `const{spawn}=require('child_process');const[c,...a]=process.argv.slice(1);const p=spawn(c,a,{stdio:'inherit',windowsHide:true});p.on('error',(e)=>{const m='['+new Date().toISOString()+'] spawn-hidden: cannot start '+c+': '+(e.code||'')+' '+e.message+'\\n';try{process.stderr.write(m)}catch{}try{require('fs').appendFileSync(process.env.CCV3_SPAWN_HIDDEN_LOG||require('path').join(require('os').tmpdir(),'ccv3-spawn-hidden.log'),m)}catch{}process.exit(${RELAY_LAUNCH_FAILED})});p.on('exit',(code)=>process.exit(code??1));`;
function spawnDetachedHidden(cmd, args, options = {}, spawnFn = spawn, platform = process.platform) {
  const opts = { ...options, detached: true, windowsHide: true };
  if (platform !== "win32") return spawnFn(cmd, [...args], opts);
  return spawnFn(process.execPath, ["-e", RELAY_SCRIPT, "--", cmd, ...args], opts);
}

// src/pre-compact-extract.ts
import * as path from "path";

// src/shared/atomic-write.ts
import {
  writeFileSync,
  renameSync as renameSync2,
  unlinkSync,
  existsSync as existsSync2,
  openSync,
  closeSync,
  readFileSync,
  statSync as statSync2,
  constants
} from "fs";
import { dirname as dirname2, basename as basename2, join as join4 } from "path";

// src/shared/logger.ts
import { appendFileSync, existsSync, mkdirSync, statSync, renameSync } from "fs";
import { dirname, join as join3 } from "path";
import { homedir as homedir2 } from "os";
var LOG_FILE = process.env.CLAUDE_HOOK_LOG_FILE || join3(homedir2(), ".claude", "logs", "hooks.log");
var LOG_DIR = dirname(LOG_FILE);
var MAX_LOG_SIZE = 5 * 1024 * 1024;
var MIN_LEVEL = process.env.CLAUDE_HOOK_LOG_LEVEL || "info";
var LEVEL_ORDER = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3
};
function shouldLog(level) {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[MIN_LEVEL];
}
function ensureLogDir() {
  if (!existsSync(LOG_DIR)) {
    mkdirSync(LOG_DIR, { recursive: true });
  }
}
function rotateIfNeeded() {
  try {
    if (existsSync(LOG_FILE)) {
      const stat = statSync(LOG_FILE);
      if (stat.size > MAX_LOG_SIZE) {
        const rotated = LOG_FILE + ".1";
        renameSync(LOG_FILE, rotated);
      }
    }
  } catch {
  }
}
function getSessionId() {
  return process.env.CLAUDE_SESSION_ID || void 0;
}
function writeLog(entry) {
  try {
    ensureLogDir();
    rotateIfNeeded();
    appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
  } catch {
  }
}
function createLogger(hookName) {
  function log2(level, msg, data) {
    if (!shouldLog(level)) return;
    const entry = {
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      level,
      hook: hookName,
      msg,
      sessionId: getSessionId()
    };
    if (data && Object.keys(data).length > 0) {
      entry.data = data;
    }
    writeLog(entry);
    if (level === "error" || level === "warn") {
      console.error(`[${hookName}] ${level.toUpperCase()}: ${msg}`);
    }
  }
  return {
    debug: (msg, data) => log2("debug", msg, data),
    info: (msg, data) => log2("info", msg, data),
    warn: (msg, data) => log2("warn", msg, data),
    error: (msg, data) => log2("error", msg, data)
  };
}

// src/shared/atomic-write.ts
var log = createLogger("atomic-write");
var LOCK_STALE_MS = 1e4;
var LOCK_RETRY_MS = 50;
var LOCK_TIMEOUT_MS = 5e3;
function atomicWriteSync(filePath, content) {
  const dir = dirname2(filePath);
  const tmpFile = join4(dir, `.${basename2(filePath)}.tmp.${process.pid}`);
  try {
    writeFileSync(tmpFile, content, "utf-8");
    renameSync2(tmpFile, filePath);
  } catch (err) {
    try {
      if (existsSync2(tmpFile)) unlinkSync(tmpFile);
    } catch {
    }
    throw err;
  }
}
var missingLockDirsLogged = /* @__PURE__ */ new Set();
function warnLockDirMissing(lockFile) {
  const dir = dirname2(lockFile);
  if (missingLockDirsLogged.has(dir)) return;
  missingLockDirsLogged.add(dir);
  log.warn("Lock dir missing, lock not acquired", { lockFile, dir });
}
function acquireLockSync(filePath, timeoutMs = LOCK_TIMEOUT_MS) {
  const lockFile = filePath + ".lock";
  const startTime = Date.now();
  while (true) {
    try {
      const fd = openSync(lockFile, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
      writeFileSync(fd, `${process.pid}
${Date.now()}`, "utf-8");
      closeSync(fd);
      return true;
    } catch (err) {
      if (err.code === "EEXIST") {
        try {
          const stat = statSync2(lockFile);
          if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
            log.warn("Removing stale lock", { lockFile, ageMs: Date.now() - stat.mtimeMs });
            unlinkSync(lockFile);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() - startTime > timeoutMs) {
          log.error("Lock acquisition timed out", { lockFile, timeoutMs });
          return false;
        }
        const waitUntil = Date.now() + LOCK_RETRY_MS;
        while (Date.now() < waitUntil) {
        }
      } else if (err.code === "ENOENT") {
        warnLockDirMissing(lockFile);
        return false;
      } else {
        log.error("Lock acquisition failed", { lockFile, error: String(err) });
        return false;
      }
    }
  }
}
function releaseLockSync(filePath) {
  const lockFile = filePath + ".lock";
  try {
    if (existsSync2(lockFile)) {
      unlinkSync(lockFile);
    }
  } catch (err) {
    log.warn("Failed to release lock", { lockFile, error: String(err) });
  }
}
function writeStateWithLock(filePath, content) {
  const locked = acquireLockSync(filePath);
  try {
    atomicWriteSync(filePath, content);
  } catch (err) {
    log.error("State write failed", { filePath, error: String(err) });
  } finally {
    if (locked) {
      releaseLockSync(filePath);
    }
  }
}
function mutateStateWithLock(filePath, transformFn, opts = {}) {
  const lockTimeoutMs = opts.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
  const lockStart = Date.now();
  const locked = acquireLockSync(filePath, lockTimeoutMs);
  const waitMs = Date.now() - lockStart;
  if (opts.onLockOutcome) {
    try {
      opts.onLockOutcome({ acquired: locked, wait_ms: waitMs });
    } catch {
    }
  }
  if (!locked) {
    log.warn("mutateStateWithLock: lock not acquired, skipping write", { filePath });
    return false;
  }
  try {
    let current;
    if (!existsSync2(filePath)) {
      current = null;
    } else {
      try {
        current = readFileSync(filePath, "utf-8");
      } catch (err) {
        log.warn("mutateStateWithLock: existing file unreadable, aborting write", {
          filePath,
          error: String(err)
        });
        return false;
      }
    }
    let next;
    try {
      next = transformFn(current);
    } catch (err) {
      log.error("mutateStateWithLock: transform threw, leaving file untouched", {
        filePath,
        error: String(err)
      });
      return false;
    }
    if (next == null) {
      return false;
    }
    const writeStart = Date.now();
    atomicWriteSync(filePath, next);
    if (opts.onWriteTiming) {
      try {
        opts.onWriteTiming({ write_ms: Date.now() - writeStart });
      } catch {
      }
    }
    return true;
  } catch (err) {
    log.error("mutateStateWithLock: write failed", { filePath, error: String(err) });
    return false;
  } finally {
    releaseLockSync(filePath);
  }
}

// src/shared/extraction-state.ts
var STATE_VERSION = 2;
var MAX_SESSIONS = 50;
var isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var finiteNumber = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : void 0;
function cleanEntry(raw) {
  const o = isObject(raw) ? raw : {};
  const entry = {};
  const line = finiteNumber(o.last_extracted_line);
  const launched = finiteNumber(o.last_launched);
  if (line !== void 0) entry.last_extracted_line = line;
  if (launched !== void 0) entry.last_launched = launched;
  if (typeof o.last_extraction_time === "string") entry.last_extraction_time = o.last_extraction_time;
  return entry;
}
function parseState(text) {
  const sessions = /* @__PURE__ */ Object.create(null);
  const state = { version: STATE_VERSION, recent_hashes: [], sessions };
  if (!text || !text.trim()) return state;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return state;
  }
  if (!isObject(data)) return state;
  if (Array.isArray(data.recent_hashes)) {
    state.recent_hashes = data.recent_hashes.filter((h) => typeof h === "string");
  }
  if (isObject(data.sessions)) {
    for (const [sid, entry] of Object.entries(data.sessions)) sessions[sid] = cleanEntry(entry);
  } else if (typeof data.session_id === "string" && data.session_id) {
    sessions[data.session_id] = cleanEntry(data);
  }
  return state;
}
function sessionStartLine(state, sessionId) {
  return state.sessions[sessionId]?.last_extracted_line ?? 0;
}
function inCooldown(state, sessionId, now, cooldownMs) {
  const launched = state.sessions[sessionId]?.last_launched;
  return launched !== void 0 && now - launched < cooldownMs;
}
function withLaunchStamp(state, sessionId, now) {
  const sessions = /* @__PURE__ */ Object.create(null);
  for (const [sid, entry] of Object.entries(state.sessions)) sessions[sid] = { ...entry };
  sessions[sessionId] = { ...sessions[sessionId], last_launched: now };
  const recency = (e) => Math.max(e.last_launched ?? 0, Date.parse(e.last_extraction_time ?? "") || 0);
  const ids = Object.keys(sessions);
  if (ids.length > MAX_SESSIONS) {
    ids.sort((a, b) => recency(sessions[b]) - recency(sessions[a]));
    for (const sid of ids.slice(MAX_SESSIONS)) {
      if (sid !== sessionId) delete sessions[sid];
    }
  }
  return { version: STATE_VERSION, recent_hashes: state.recent_hashes, sessions };
}

// src/pre-compact-extract.ts
function getOpcDir() {
  return process.env.CLAUDE_OPC_DIR || path.join(process.env.HOME || process.env.USERPROFILE || "", "continuous-claude", "opc");
}
function getStateFilePath(projectDir) {
  return path.join(projectDir, ".claude", "extraction-state.json");
}
function readStateOrNull(stateFile) {
  try {
    return fs2.readFileSync(stateFile, "utf-8");
  } catch {
    return null;
  }
}
function defaultExtractLogPath() {
  return process.env.CCV3_PRE_COMPACT_EXTRACT_LOG || path.join(os.homedir(), ".claude", "logs", "pre-compact-extract.log");
}
function openExtractLog(logPath, sessionId) {
  try {
    fs2.mkdirSync(path.dirname(logPath), { recursive: true });
    const fd = fs2.openSync(logPath, "a");
    try {
      fs2.writeSync(fd, `[${(/* @__PURE__ */ new Date()).toISOString()}] pre-compact-extract: start session=${sessionId}
`);
    } catch {
    }
    return fd;
  } catch {
    return null;
  }
}
function closeQuietly(fd) {
  if (fd === null) return;
  try {
    fs2.closeSync(fd);
  } catch {
  }
}
function runBackgroundExtraction(a, deps = {}) {
  const spawnHidden = deps.spawnHidden ?? spawnDetachedHidden;
  const opcDir = deps.opcDir ?? getOpcDir();
  const extractScript = path.join(opcDir, "scripts", "core", "incremental_extract.py");
  if (!fs2.existsSync(extractScript)) {
    console.error(`incremental_extract.py not found at ${extractScript}`);
    return false;
  }
  const logFd = openExtractLog(deps.logPath ?? defaultExtractLogPath(), a.sessionId);
  try {
    const child = spawnHidden("uv", [
      "run",
      "python",
      "scripts/core/incremental_extract.py",
      "--transcript",
      a.transcriptPath,
      "--session-id",
      a.sessionId,
      "--start-line",
      a.startLine.toString(),
      "--state-file",
      a.stateFile,
      "--project-dir",
      a.projectDir,
      "--max-learnings",
      "5",
      "--json"
    ], {
      cwd: opcDir,
      stdio: logFd === null ? "ignore" : ["ignore", logFd, logFd],
      env: { ...process.env, PYTHONPATH: opcDir }
    });
    child.unref();
    return true;
  } catch {
    return false;
  } finally {
    closeQuietly(logFd);
  }
}
var COOLDOWN_MS = 5 * 60 * 1e3;
function runPreCompactExtract(data, projectDir, deps = {}) {
  const launcher = deps.launcher ?? ((a) => runBackgroundExtraction(a, deps.extract));
  const now = deps.now ?? Date.now;
  const sessionId = data.session_id;
  const transcriptPath = data.transcript_path;
  if (!transcriptPath || !fs2.existsSync(transcriptPath)) {
    return { continue: true, systemMessage: "[PreCompact] No transcript available for extraction" };
  }
  const stateFile = getStateFilePath(projectDir);
  try {
    fs2.mkdirSync(path.dirname(stateFile), { recursive: true });
  } catch {
  }
  const launchFor = (state) => launcher({
    transcriptPath,
    sessionId,
    startLine: sessionStartLine(state, sessionId),
    stateFile,
    projectDir
  });
  let ran = false;
  let cooling = false;
  let launched = false;
  mutateStateWithLock(stateFile, (current) => {
    ran = true;
    const state = parseState(current);
    if (inCooldown(state, sessionId, now(), COOLDOWN_MS)) {
      cooling = true;
      return null;
    }
    launched = launchFor(state);
    return launched ? JSON.stringify(withLaunchStamp(state, sessionId, now()), null, 2) : null;
  });
  if (!ran) {
    const state = parseState(readStateOrNull(stateFile));
    if (inCooldown(state, sessionId, now(), COOLDOWN_MS)) cooling = true;
    else launched = launchFor(state);
  }
  if (cooling) {
    return { continue: true, systemMessage: "[PreCompact:L0] Cooldown active, skipping extraction" };
  }
  const message = launched ? "[PreCompact:L0] Memory extraction launched (background)" : "[PreCompact:L0] Memory extraction unavailable";
  return { continue: true, systemMessage: message };
}
async function main() {
  if (process.env.CCV3_DISTILL_CHILD) {
    console.log(JSON.stringify({ continue: true }));
    return;
  }
  const input = await readStdin();
  if (!input.trim()) {
    console.log(JSON.stringify({ continue: true }));
    return;
  }
  let data;
  try {
    data = JSON.parse(input);
  } catch {
    console.log(JSON.stringify({ continue: true }));
    return;
  }
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  console.log(JSON.stringify(runPreCompactExtract(data, projectDir)));
}
async function readStdin() {
  return new Promise((resolve4) => {
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => data += chunk);
    process.stdin.on("end", () => resolve4(data));
  });
}
if ((process.argv[1] || "").includes("pre-compact-extract")) {
  main().catch((err) => {
    console.error("pre-compact-extract error:", err);
    console.log(JSON.stringify({ continue: true }));
  });
}

// src/pre-compact-continuity.ts
import * as fs4 from "fs";
import * as path2 from "path";

// src/lib/transcript-parser.ts
import * as fs3 from "fs";
function parseTranscript(transcriptPath) {
  const summary = {
    lastTodos: [],
    recentToolCalls: [],
    lastAssistantMessage: "",
    filesModified: [],
    errorsEncountered: []
  };
  if (!fs3.existsSync(transcriptPath)) {
    return summary;
  }
  let content;
  try {
    content = fs3.readFileSync(transcriptPath, "utf-8");
  } catch {
    return summary;
  }
  const lines = content.split("\n").filter((line) => line.trim());
  const allToolCalls = [];
  const modifiedFiles = /* @__PURE__ */ new Set();
  const errors = [];
  let lastTodoState = [];
  let lastAssistant = "";
  for (const line of lines) {
    try {
      const entry = JSON.parse(line);
      if (entry.role === "assistant" && typeof entry.content === "string") {
        lastAssistant = entry.content;
      } else if (entry.type === "assistant" && typeof entry.content === "string") {
        lastAssistant = entry.content;
      }
      if (entry.tool_name || entry.type === "tool_use") {
        const toolName = entry.tool_name || entry.name;
        if (toolName) {
          const toolCall = {
            name: toolName,
            timestamp: entry.timestamp,
            input: entry.tool_input,
            success: true
            // Will be updated by result
          };
          if (toolName === "TodoWrite" || toolName.toLowerCase().includes("todowrite")) {
            const input = entry.tool_input;
            if (input?.todos) {
              lastTodoState = input.todos.map((t, idx) => {
                const rawStatus = t.status;
                const status = rawStatus === "pending" || rawStatus === "in_progress" || rawStatus === "completed" ? rawStatus : "pending";
                return {
                  id: t.id || `todo-${idx}`,
                  content: t.content || "",
                  status
                };
              });
            }
          }
          if (toolName === "Edit" || toolName === "Write" || toolName.toLowerCase().includes("edit") || toolName.toLowerCase().includes("write")) {
            const input = entry.tool_input;
            const filePath = input?.file_path || input?.path;
            if (filePath && typeof filePath === "string") {
              modifiedFiles.add(filePath);
            }
          }
          if (toolName === "Bash" || toolName.toLowerCase().includes("bash")) {
            const input = entry.tool_input;
            if (input?.command) {
              toolCall.input = { command: input.command };
            }
          }
          allToolCalls.push(toolCall);
        }
      }
      if (entry.type === "tool_result" || entry.tool_result !== void 0) {
        const result = entry.tool_result;
        if (result) {
          const exitCode = result.exit_code ?? result.exitCode;
          if (exitCode !== void 0 && exitCode !== 0) {
            if (allToolCalls.length > 0) {
              allToolCalls[allToolCalls.length - 1].success = false;
            }
            const errorMsg = result.stderr || result.error || "Command failed";
            const lastTool = allToolCalls[allToolCalls.length - 1];
            const command = lastTool?.input?.command || "unknown command";
            errors.push(`${command}: ${errorMsg.substring(0, 200)}`);
          }
        }
        if (entry.error) {
          errors.push(entry.error.substring(0, 200));
          if (allToolCalls.length > 0) {
            allToolCalls[allToolCalls.length - 1].success = false;
          }
        }
      }
    } catch {
      continue;
    }
  }
  summary.lastTodos = lastTodoState;
  summary.recentToolCalls = allToolCalls.slice(-5);
  summary.lastAssistantMessage = lastAssistant.substring(0, 500);
  summary.filesModified = Array.from(modifiedFiles);
  summary.errorsEncountered = errors.slice(-5);
  return summary;
}
function yamlSafe(value) {
  if (value === null || value === void 0) return "";
  const s = typeof value === "string" ? value : String(value);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 92) {
      out += "\\\\";
      continue;
    }
    if (ch === 34) {
      out += '\\"';
      continue;
    }
    if (ch === 9) {
      out += "\\t";
      continue;
    }
    if (ch === 10) {
      out += "\\n";
      continue;
    }
    if (ch === 13) {
      out += "\\r";
      continue;
    }
    if (ch === 0) {
      out += "\\0";
      continue;
    }
    if (ch === 8) {
      out += "\\b";
      continue;
    }
    if (ch === 12) {
      out += "\\f";
      continue;
    }
    if (ch < 32 || ch >= 127 && ch < 160) {
      out += "\\x" + ch.toString(16).padStart(2, "0");
      continue;
    }
    out += s[i];
  }
  return out;
}
function yamlScalar(value) {
  if (value === null || value === void 0) return '""';
  const s = typeof value === "string" ? value : String(value);
  if (s.length === 0 || /[^A-Za-z0-9 _./\-]/.test(s) || /^\s|\s$/.test(s) || /^[-?@`!&*|>'%,\[\]\{\}#]/.test(s)) {
    return `"${yamlSafe(s)}"`;
  }
  return s;
}
function generateAutoHandoff(summary, sessionName) {
  const timestamp = (/* @__PURE__ */ new Date()).toISOString();
  const dateOnly = timestamp.split("T")[0];
  const lines = [];
  const inProgress = summary.lastTodos.filter((t) => t.status === "in_progress");
  const pending = summary.lastTodos.filter((t) => t.status === "pending");
  const completed = summary.lastTodos.filter((t) => t.status === "completed");
  const currentTask = inProgress[0]?.content || pending[0]?.content || "Continue from auto-compact";
  const goalSummary = completed.length > 0 ? `Completed ${completed.length} task(s) before auto-compact` : "Session auto-compacted";
  lines.push("---");
  lines.push(`session: ${yamlScalar(sessionName)}`);
  lines.push(`date: ${yamlScalar(dateOnly)}`);
  lines.push("status: partial");
  lines.push("outcome: PARTIAL_PLUS");
  lines.push("---");
  lines.push("");
  lines.push(`goal: ${yamlScalar(goalSummary)}`);
  lines.push(`now: ${yamlScalar(currentTask)}`);
  lines.push("test: # No test command captured");
  lines.push("");
  lines.push("done_this_session:");
  if (completed.length > 0) {
    completed.forEach((t) => {
      lines.push(`  - task: "${yamlSafe(t.content)}"`);
      lines.push("    files: []");
    });
  } else {
    lines.push('  - task: "Session started"');
    lines.push("    files: []");
  }
  lines.push("");
  lines.push("blockers:");
  if (summary.errorsEncountered.length > 0) {
    summary.errorsEncountered.slice(0, 3).forEach((e) => {
      const safeError = yamlSafe(typeof e === "string" ? e.substring(0, 100) : String(e).substring(0, 100));
      lines.push(`  - "${safeError}"`);
    });
  } else {
    lines.push("  []");
  }
  lines.push("");
  lines.push("questions:");
  if (pending.length > 0) {
    pending.slice(0, 3).forEach((t) => {
      lines.push(`  - "Resume: ${yamlSafe(t.content)}"`);
    });
  } else {
    lines.push("  []");
  }
  lines.push("");
  lines.push("decisions:");
  lines.push('  - auto_compact: "Context limit reached, auto-compacted"');
  lines.push("");
  lines.push("findings:");
  lines.push(`  - tool_calls: "${yamlSafe(summary.recentToolCalls.length + " recent tool calls")}"`);
  lines.push(`  - files_modified: "${yamlSafe(summary.filesModified.length + " files changed")}"`);
  lines.push("");
  lines.push("worked:");
  const successfulTools = summary.recentToolCalls.filter((t) => t.success);
  if (successfulTools.length > 0) {
    lines.push(`  - "${yamlSafe(successfulTools.map((t) => t.name).join(", ") + " completed successfully")}"`);
  } else {
    lines.push("  []");
  }
  lines.push("");
  lines.push("failed:");
  const failedTools = summary.recentToolCalls.filter((t) => !t.success);
  if (failedTools.length > 0) {
    lines.push(`  - "${yamlSafe(failedTools.map((t) => t.name).join(", ") + " encountered errors")}"`);
  } else {
    lines.push("  []");
  }
  lines.push("");
  lines.push("next:");
  if (inProgress.length > 0) {
    lines.push(`  - "Continue: ${yamlSafe(inProgress[0].content)}"`);
  }
  if (pending.length > 0) {
    pending.slice(0, 2).forEach((t) => {
      lines.push(`  - "${yamlSafe(t.content)}"`);
    });
  }
  if (inProgress.length === 0 && pending.length === 0) {
    lines.push('  - "Review session state and continue"');
  }
  lines.push("");
  lines.push("files:");
  lines.push("  created: []");
  lines.push("  modified:");
  if (summary.filesModified.length > 0) {
    summary.filesModified.slice(0, 10).forEach((f) => {
      lines.push(`    - "${yamlSafe(f)}"`);
    });
  } else {
    lines.push("    []");
  }
  return lines.join("\n");
}
var isMainModule = /(^|[\\/])transcript-parser\.[cm]?[jt]s$/.test(process.argv[1] ?? "");
if (isMainModule) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log("Usage: npx tsx transcript-parser.ts <transcript-path> [session-name]");
    process.exit(1);
  }
  const transcriptPath = args[0];
  const sessionName = args[1] || "test-session";
  console.log(`Parsing transcript: ${transcriptPath}`);
  const summary = parseTranscript(transcriptPath);
  console.log("\n--- Summary ---");
  console.log(JSON.stringify(summary, null, 2));
  console.log("\n--- Auto-Handoff ---");
  console.log(generateAutoHandoff(summary, sessionName));
}

// src/pre-compact-continuity.ts
function runPreCompactContinuity(input, projectDir) {
  const ledgerDir = path2.join(projectDir, "thoughts", "ledgers");
  const ledgerFiles = fs4.existsSync(ledgerDir) ? fs4.readdirSync(ledgerDir).filter((f) => f.startsWith("CONTINUITY_CLAUDE-") && f.endsWith(".md")) : [];
  let handoffFile = "";
  let ledgerMessage = "";
  if (ledgerFiles.length > 0) {
    const mostRecent = ledgerFiles.sort((a, b) => {
      const statA = fs4.statSync(path2.join(ledgerDir, a));
      const statB = fs4.statSync(path2.join(ledgerDir, b));
      return statB.mtime.getTime() - statA.mtime.getTime();
    })[0];
    const ledgerPath = path2.join(ledgerDir, mostRecent);
    if (input.trigger === "auto") {
      const sessionName = mostRecent.replace("CONTINUITY_CLAUDE-", "").replace(".md", "");
      if (input.transcript_path && fs4.existsSync(input.transcript_path)) {
        const summary = parseTranscript(input.transcript_path);
        const handoffContent = generateAutoHandoff(summary, sessionName);
        const handoffDir = path2.join(projectDir, "thoughts", "shared", "handoffs", sessionName);
        fs4.mkdirSync(handoffDir, { recursive: true });
        const timestamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-").slice(0, 19);
        handoffFile = `auto-handoff-${timestamp}.yaml`;
        const handoffPath = path2.join(handoffDir, handoffFile);
        fs4.writeFileSync(handoffPath, handoffContent);
        const briefSummary = generateAutoSummary(projectDir, input.session_id);
        if (briefSummary) {
          appendToLedger(ledgerPath, briefSummary);
        }
      } else {
        const briefSummary = generateAutoSummary(projectDir, input.session_id);
        if (briefSummary) {
          appendToLedger(ledgerPath, briefSummary);
        }
      }
      ledgerMessage = handoffFile ? `[PreCompact:auto] Created YAML handoff: thoughts/shared/handoffs/${mostRecent.replace("CONTINUITY_CLAUDE-", "").replace(".md", "")}/${handoffFile}` : `[PreCompact:auto] Session summary auto-appended to ${mostRecent}`;
    } else {
      ledgerMessage = `[PreCompact] Consider updating ledger before compacting: /continuity_ledger
Ledger: ${mostRecent}`;
    }
  }
  return {
    continue: true,
    systemMessage: ledgerMessage || handoffMessage(projectDir, input.session_id)
  };
}
async function main2() {
  const input = JSON.parse(await readStdin2());
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  console.log(JSON.stringify(runPreCompactContinuity(input, projectDir)));
}
function formatAge(ms) {
  if (!(ms >= 6e4)) return "just now";
  const mins = Math.floor(ms / 6e4);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
function listHandoffYaml(dir, out = []) {
  let entries;
  try {
    entries = fs4.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path2.join(dir, e.name);
    if (e.isDirectory()) listHandoffYaml(full, out);
    else if (e.isFile() && /\.ya?ml$/i.test(e.name)) out.push(full);
  }
  return out;
}
function newestByMtime(files) {
  let best = null;
  for (const file of files) {
    try {
      const mtime = fs4.statSync(file).mtimeMs;
      if (!best || mtime > best.mtime) best = { file, mtime };
    } catch {
    }
  }
  return best;
}
function handoffMessage(projectDir, sessionId, now = Date.now()) {
  const files = listHandoffYaml(path2.join(projectDir, "thoughts", "shared", "handoffs"));
  const sid8 = (sessionId || "").slice(0, 8);
  const mine = sid8.length === 8 ? files.filter((f) => path2.basename(f).includes(sid8)) : [];
  const best = newestByMtime(mine.length > 0 ? mine : files);
  if (!best) return "[PreCompact] no ledger and no handoff found";
  const rel = path2.relative(projectDir, best.file).split(path2.sep).join("/");
  return `[PreCompact] newest handoff: ${rel} (${formatAge(now - best.mtime)})`;
}
function generateAutoSummary(projectDir, sessionId) {
  const timestamp = (/* @__PURE__ */ new Date()).toISOString();
  const lines = [];
  const cacheDir = path2.join(projectDir, ".claude", "tsc-cache", sessionId || "default");
  const editedFilesPath = path2.join(cacheDir, "edited-files.log");
  let editedFiles = [];
  if (fs4.existsSync(editedFilesPath)) {
    const content = fs4.readFileSync(editedFilesPath, "utf-8");
    editedFiles = [...new Set(
      content.split("\n").filter((line) => line.trim()).map((line) => {
        const parts = line.split(":");
        return parts[1]?.replace(projectDir + "/", "") || "";
      }).filter((f) => f)
    )];
  }
  const gitClaudeDir = path2.join(projectDir, ".git", "claude", "branches");
  let buildAttempts = { passed: 0, failed: 0 };
  if (fs4.existsSync(gitClaudeDir)) {
    try {
      const branches = fs4.readdirSync(gitClaudeDir);
      for (const branch of branches) {
        const attemptsFile = path2.join(gitClaudeDir, branch, "attempts.jsonl");
        if (fs4.existsSync(attemptsFile)) {
          const content = fs4.readFileSync(attemptsFile, "utf-8");
          content.split("\n").filter((l) => l.trim()).forEach((line) => {
            try {
              const attempt = JSON.parse(line);
              if (attempt.type === "build_pass") buildAttempts.passed++;
              if (attempt.type === "build_fail") buildAttempts.failed++;
            } catch {
            }
          });
        }
      }
    } catch {
    }
  }
  if (editedFiles.length === 0 && buildAttempts.passed === 0 && buildAttempts.failed === 0) {
    return null;
  }
  lines.push(`
## Session Auto-Summary (${timestamp})`);
  if (editedFiles.length > 0) {
    lines.push(`- Files changed: ${editedFiles.slice(0, 10).join(", ")}${editedFiles.length > 10 ? ` (+${editedFiles.length - 10} more)` : ""}`);
  }
  if (buildAttempts.passed > 0 || buildAttempts.failed > 0) {
    lines.push(`- Build/test: ${buildAttempts.passed} passed, ${buildAttempts.failed} failed`);
  }
  return lines.join("\n");
}
function appendToLedger(ledgerPath, summary) {
  try {
    let content = fs4.readFileSync(ledgerPath, "utf-8");
    const stateMatch = content.match(/## State\n/);
    if (stateMatch) {
      const nowMatch = content.match(/(\n-\s*Now:)/);
      if (nowMatch && nowMatch.index) {
        content = content.slice(0, nowMatch.index) + summary + content.slice(nowMatch.index);
      } else {
        const nextSection = content.indexOf("\n## ", content.indexOf("## State") + 1);
        if (nextSection > 0) {
          content = content.slice(0, nextSection) + summary + "\n" + content.slice(nextSection);
        } else {
          content += summary;
        }
      }
    } else {
      content += summary;
    }
    fs4.writeFileSync(ledgerPath, content);
  } catch (err) {
  }
}
async function readStdin2() {
  return new Promise((resolve4) => {
    let data = "";
    process.stdin.on("data", (chunk) => data += chunk);
    process.stdin.on("end", () => resolve4(data));
  });
}
if ((process.argv[1] || "").includes("pre-compact-continuity")) {
  main2().catch(console.error);
}

// src/pre-compact-breakpoint.ts
import * as fs7 from "fs";
import * as path5 from "path";

// src/shared/breakpoint.ts
import * as fs5 from "fs";
import * as os2 from "os";
import * as path3 from "path";
var MAX_FILE_CHARS = 3500;
var TYPED_HEADER = "Dave's last lines (context, not decisions)";
var TAIL_BYTES = 8 * 1024 * 1024;
var MAX_TYPED = 5;
var TYPED_CUT = 300;
var QUESTION_CUT = 140;
var ANSWER_CUT = 160;
var NOTE_CUT = 80;
var NAME_CUT = 40;
var LANE_FIELD_CUT = 200;
var PRUNE_DAYS2 = 30;
var SAFE_LANE_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;
var SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,79}$/;
var OWN_FILE = /^[A-Za-z0-9][A-Za-z0-9-]{7,79}\.md$/;
var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var oneLine = (s) => s.replace(/\s+/g, " ").trim();
var proseHead = (s) => s.length <= 4096 ? s : s.slice(0, s.lastIndexOf(" ", 4096) + 1 || 4096);
var cut = (s, n) => s.length > n ? `${s.slice(0, Math.max(0, n - 1))}\u2026` : s;
function answersFromText(content, questions) {
  const out = {};
  for (const q2 of questions) {
    const start = content.indexOf(`"${q2}"="`);
    if (start < 0) continue;
    const from = start + q2.length + 4;
    const ends = [content.indexOf('". You can now', from), content.indexOf('", "', from)].filter((i) => i >= 0);
    out[q2] = content.slice(from, ends.length ? Math.min(...ends) : content.length).replace(/"$/, "");
  }
  return out;
}
function toolResultText(content) {
  if (!Array.isArray(content)) return "";
  for (const b of content) if (isObj(b) && b.type === "tool_result" && typeof b.content === "string") return b.content;
  return "";
}
function resultFor(o, call) {
  const tur = o.toolUseResult;
  if (isObj(tur) && isObj(tur.answers)) {
    const out = {};
    for (const [q2, a] of Object.entries(tur.answers)) if (typeof a === "string") out[q2] = a;
    return out;
  }
  const msg = isObj(o.message) ? o.message : {};
  return answersFromText(toolResultText(msg.content), call.questions.map((q2) => q2.question));
}
function noteFor(o, question) {
  const ann = isObj(o.toolUseResult) ? o.toolUseResult.annotations : void 0;
  const entry = isObj(ann) ? ann[question] : void 0;
  const notes = isObj(entry) ? entry.notes : void 0;
  return typeof notes === "string" && notes.trim() ? oneLine(notes) : void 0;
}
function parseTranscriptTail(text, maxTyped = MAX_TYPED) {
  const decisions = [];
  const typed = [];
  const pending = /* @__PURE__ */ new Map();
  for (const line of text.split("\n")) {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObj(o)) continue;
    const msg = isObj(o.message) ? o.message : null;
    if (!msg) continue;
    if (o.type === "assistant" && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (!isObj(b) || b.type !== "tool_use" || b.name !== "AskUserQuestion" || typeof b.id !== "string") continue;
        const qs = isObj(b.input) && Array.isArray(b.input.questions) ? b.input.questions : [];
        const questions = qs.filter(isObj).filter((q2) => typeof q2.question === "string").map((q2) => ({ header: typeof q2.header === "string" ? q2.header : "", question: q2.question }));
        if (questions.length) pending.set(b.id, { questions });
      }
    } else if (o.type === "user" && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (!isObj(b) || b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const call = pending.get(b.tool_use_id);
        if (!call) continue;
        pending.delete(b.tool_use_id);
        const answers = resultFor(o, call);
        const at = typeof o.timestamp === "string" ? o.timestamp : "";
        for (const q2 of call.questions) {
          if (typeof answers[q2.question] !== "string") continue;
          const note = noteFor(o, q2.question);
          decisions.push({ at, header: q2.header, question: q2.question, answer: answers[q2.question], ...note ? { note } : {} });
        }
      }
    } else if (o.type === "user" && typeof msg.content === "string" && !o.isMeta) {
      const origin = isObj(o.origin) ? o.origin : null;
      const body = msg.content.trim();
      if (origin?.kind !== "human" || !body || body.startsWith("<")) continue;
      typed.push({ at: typeof o.timestamp === "string" ? o.timestamp : "", text: cut(maskSecrets(oneLine(proseHead(body))), TYPED_CUT) });
    }
  }
  return { decisions, typed: typed.slice(-maxTyped) };
}
function readTranscriptTail(file, maxBytes = TAIL_BYTES) {
  if (!file) return "";
  let fd = null;
  try {
    fd = fs5.openSync(file, "r");
    const size2 = fs5.fstatSync(fd).size;
    const len = Math.min(size2, maxBytes);
    const buf = Buffer.alloc(len);
    fs5.readSync(fd, buf, 0, len, size2 - len);
    const text = buf.toString("utf8");
    if (size2 <= len) return text;
    const nl = text.indexOf("\n");
    return nl < 0 ? "" : text.slice(nl + 1);
  } catch {
    return "";
  } finally {
    if (fd !== null) {
      try {
        fs5.closeSync(fd);
      } catch {
      }
    }
  }
}
function laneFactsFrom(board, sessionId) {
  const lanes = isObj(board) ? board.lanes : void 0;
  if (!Array.isArray(lanes)) return [];
  const out = [];
  for (const l of lanes) {
    if (!isObj(l) || typeof l.id !== "string" || l.owner_session_id !== sessionId || l.state === "done") continue;
    if (!SAFE_LANE_ID.test(l.id)) continue;
    const note = typeof l.note === "string" ? l.note : "";
    out.push({
      id: l.id,
      title: typeof l.title === "string" ? l.title : "",
      goal: /GOAL:\s*(.*?)(?:\s+\|\s+|$)/.exec(note)?.[1]?.trim() ?? "",
      next: /NEXT[^:|]*:\s*(.*?)(?:\s+\|\s+|$)/.exec(note)?.[1]?.trim() ?? "",
      milestone: /MS:\s*(\S+)/.exec(note)?.[1] ?? null
    });
  }
  return out;
}
var MASTER_CARD_ID = "re-program";
var SEAT_CARD_FILE = "seat-role.md";
var SEAT_BLOCK_MAX = 1e3;
var SEAT_POINTER = "Seat role card (full text): ~/.claude/rules-ondemand/seat-role.md";
var UNSURE_POINTER = "Holder of re-program only: seat role card (full text) at ~/.claude/rules-ondemand/seat-role.md";
var BLOCK_START = "<!-- short-card:start -->";
var BLOCK_END = "<!-- short-card:end -->";
function readSeatShortCard(home) {
  try {
    const text = fs5.readFileSync(path3.join(home, ".claude", "rules-ondemand", SEAT_CARD_FILE), "utf8");
    const from = text.indexOf(BLOCK_START);
    const to = text.indexOf(BLOCK_END);
    if (from < 0 || to < from) return null;
    const block = text.slice(from + BLOCK_START.length, to).trim();
    return block ? block : null;
  } catch {
    return null;
  }
}
function seatRoleLines(state, card) {
  if (!state.boardOk) return [UNSURE_POINTER];
  if (!state.lanes.some((l) => l.id === MASTER_CARD_ID)) return [];
  return ["## Seat role", card ? cut(maskSecrets(card), SEAT_BLOCK_MAX) : SEAT_POINTER];
}
var hhmm = (at) => {
  const m = /T(\d\d:\d\d)/.exec(at)?.[1];
  return m ? `${m}Z` : "";
};
var mask = (s, n) => cut(maskSecrets(oneLine(s)), n);
function laneBlock(lanes, cut2 = LANE_FIELD_CUT) {
  if (!lanes.length) return [];
  const out = ["## Lanes held"];
  for (const l of lanes) {
    out.push(`- ${l.id}${l.title && cut2 ? `: ${mask(l.title, 100)}` : ""}`);
    if (!cut2) continue;
    if (l.goal) out.push(`  GOAL: ${mask(l.goal, cut2)}`);
    if (l.next) out.push(`  NEXT: ${mask(l.next, cut2)}`);
    if (l.milestone) out.push(`  MS: ${mask(l.milestone, Math.min(200, cut2))}`);
  }
  return out;
}
var size = (lines) => lines.length ? lines.join("\n").length + 1 : 0;
function decisionLine(d) {
  const head = d.header ? `${mask(d.header, 30)}: ` : "";
  const note = d.note ? ` (note: ${mask(d.note, NOTE_CUT)})` : "";
  return `- [${hhmm(d.at)}] ${head}${mask(d.question, QUESTION_CUT)} -> ${mask(d.answer, ANSWER_CUT)}${note}`;
}
var AUTO_RESUME = "Resume: go on with the same task. Run git status and git diff, check your run and land locks, and read your lane messages again. Do not re-ask a decision above.";
function buildBreakpoint(input) {
  const head = [
    "# Session breakpoint",
    `session: ${input.sessionId} | trigger: ${input.trigger} | at: ${input.now.toISOString().slice(0, 16)}Z`,
    ...input.branch ? [`branch: ${mask(input.branch, 100)}`] : [],
    ...input.name ? [`name: ${mask(input.name, NAME_CUT)}`] : []
  ];
  const resume = ["## Resume", input.trigger === "auto" ? AUTO_RESUME : "Resume: continue with the NEXT step of the lane note. Do not re-ask a decision above."];
  const role = input.roleLines ?? [];
  let room = MAX_FILE_CHARS - size(head) - size(resume) - size(role) - 40;
  const fresh = input.decisions.map(decisionLine);
  const freshSet = new Set(fresh);
  const lines = [...(input.carried ?? []).filter((l) => !freshSet.has(l)), ...fresh];
  const decHead = "## Decisions made (Do not ask these again)";
  const baseRoom = room - size(laneBlock(input.lanes, 0)) - decHead.length - 1;
  const keep2 = (decRoom) => {
    const out = [];
    for (let i = lines.length - 1; i >= 0 && lines[i].length + 1 <= decRoom; i--) {
      out.unshift(lines[i]);
      decRoom -= lines[i].length + 1;
    }
    return out;
  };
  let kept = keep2(baseRoom);
  let dropNote = [];
  if (kept.length < lines.length && input.fullListPath) {
    const note = (n) => `${n} decision lines not shown: full list ${cut(oneLine(input.fullListPath ?? ""), 200)}`;
    kept = keep2(baseRoom - note(lines.length).length - 1);
    dropNote = [note(lines.length - kept.length)];
  }
  const decisions = kept.length || dropNote.length ? [decHead, ...dropNote, ...kept] : [];
  room -= size(decisions);
  const lanes = [LANE_FIELD_CUT, 80, 0].map((c) => laneBlock(input.lanes, c)).find((b) => size(b) <= room) ?? laneBlock(input.lanes, 0);
  room -= size(lanes);
  const typedLines = input.typed.map((t) => `- [${hhmm(t.at)}] ${mask(t.text, TYPED_CUT)}`);
  const typedKept = [];
  let typedRoom = room - TYPED_HEADER.length - 4;
  for (let i = typedLines.length - 1; i >= 0 && typedLines[i].length + 1 <= typedRoom; i--) {
    typedKept.unshift(typedLines[i]);
    typedRoom -= typedLines[i].length + 1;
  }
  const typed = typedKept.length ? [`## ${TYPED_HEADER}`, ...typedKept] : [];
  const text = [...head, ...role, ...lanes, ...decisions, ...typed, ...resume].join("\n") + "\n";
  return text.length > MAX_FILE_CHARS ? text.slice(0, MAX_FILE_CHARS - 1) : text;
}
function carriedDecisionLines(fileText) {
  if (!fileText) return [];
  const out = [];
  let inBlock = false;
  for (const line of fileText.split("\n")) {
    if (line.startsWith("## ")) {
      inBlock = line.startsWith("## Decisions made");
      continue;
    }
    if (inBlock && /^- \[/.test(line)) out.push(line);
  }
  return out.slice(-100);
}
var hasContent = (text) => /^- /m.test(text);
function shouldReplace(existing, next) {
  if (existing === null) return true;
  return !(hasContent(existing) && !hasContent(next));
}
function breakpointPath(home, sessionId) {
  if (typeof sessionId !== "string" || !SAFE_SESSION_ID.test(sessionId)) return null;
  return path3.join(home, ".claude", "state", "breakpoint", `${sessionId}.md`);
}
function pruneOld2(dir, nowMs) {
  let removed = 0;
  try {
    for (const e of fs5.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !OWN_FILE.test(e.name)) continue;
      const file = path3.join(dir, e.name);
      try {
        if (nowMs - fs5.statSync(file).mtimeMs > PRUNE_DAYS2 * 24 * 3600 * 1e3) {
          fs5.unlinkSync(file);
          removed++;
        }
      } catch {
      }
    }
  } catch {
  }
  return removed;
}
var FRESH_MS = 10 * 60 * 1e3;
var userHome = () => process.env.CCV3_USER_HOME || os2.homedir();
function asAuto(fileText) {
  return fileText.replace(/^(session: .*\| trigger: )[^|]*( \|)/m, "$1auto$2").replace(/^Resume: .*$/m, () => AUTO_RESUME);
}

// src/pre-compact-lane-note.ts
import * as fs6 from "fs";
import * as os3 from "os";
import * as path4 from "path";
import { spawn as spawn2 } from "child_process";
var COOLDOWN_MS2 = 5 * 60 * 1e3;
var CALL_TIMEOUT_MS = 4e3;
var TOTAL_BUDGET_MS = 1e4;
var TODO_MAX = 120;
var NOTE_MAX = 300;
var BRANCH_MAX = 80;
var TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024;
var SAFE_LANE_ID2 = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;
var skipped = (why) => ({ continue: true, systemMessage: `[PreCompact] lane note skipped: ${why}` });
function pickHeldLanes(boardJson, sessionId) {
  const lanes = boardJson?.lanes;
  if (!Array.isArray(lanes)) return [];
  const ids = [];
  for (const l of lanes) {
    const lane = l;
    if (!lane || typeof lane.id !== "string") continue;
    if (lane.owner_session_id !== sessionId || lane.state === "done") continue;
    if (SAFE_LANE_ID2.test(lane.id)) ids.push(lane.id);
  }
  return ids;
}
function toOneLine(text) {
  return text.replace(/\s+/g, " ").replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim();
}
function buildCompactText(opts) {
  const trigger = opts.trigger === "manual" || opts.trigger === "auto" ? opts.trigger : "unknown";
  const hh = String(opts.now.getHours()).padStart(2, "0");
  const mm = String(opts.now.getMinutes()).padStart(2, "0");
  const todo = toOneLine(opts.todo ?? "").slice(0, TODO_MAX).trim();
  const branch = toOneLine(opts.branch ?? "").slice(0, BRANCH_MAX).trim();
  const text = `Compacting (${trigger}) at ${hh}:${mm} local${branch ? ` on branch ${branch}` : ""}.` + (todo ? ` Open task: ${todo}.` : "");
  return text.slice(0, NOTE_MAX);
}
function lastTodoWrite(transcriptText) {
  let last = null;
  let at = -1;
  const lines = transcriptText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("TodoWrite")) continue;
    try {
      const entry = JSON.parse(lines[i]);
      if (entry?.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
      for (const part of entry.message.content) {
        if (part?.type === "tool_use" && part.name === "TodoWrite" && Array.isArray(part.input?.todos)) {
          last = part.input.todos;
          at = i;
        }
      }
    } catch {
    }
  }
  const hit = last?.find((t) => t && t.status === "in_progress" && typeof t.content === "string");
  return hit ? { text: hit.content, at } : null;
}
function firstInProgressTask(transcriptText) {
  const pending = /* @__PURE__ */ new Map();
  const subjects = /* @__PURE__ */ new Map();
  const status = /* @__PURE__ */ new Map();
  const lines = transcriptText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes("TaskCreate") && !line.includes("TaskUpdate") && !line.includes('"task"')) continue;
    try {
      const entry = JSON.parse(line);
      const content = entry?.message?.content;
      if (!Array.isArray(content)) continue;
      if (entry.type === "assistant") {
        for (const part of content) {
          if (part?.type !== "tool_use") continue;
          if (part.name === "TaskCreate" && typeof part.input?.subject === "string" && typeof part.id === "string") {
            pending.set(part.id, part.input.subject);
          } else if (part.name === "TaskUpdate" && typeof part.input?.taskId === "string") {
            if (typeof part.input.subject === "string") subjects.set(part.input.taskId, part.input.subject);
            if (typeof part.input.status === "string") status.set(part.input.taskId, { status: part.input.status, at: i });
          }
        }
      } else if (entry.type === "user" && typeof entry.toolUseResult?.task?.id === "string") {
        for (const part of content) {
          const subject = part?.type === "tool_result" ? pending.get(part.tool_use_id) : void 0;
          if (subject !== void 0) subjects.set(entry.toolUseResult.task.id, subject);
        }
      }
    } catch {
    }
  }
  const open = [...status.entries()].filter(([id, s]) => s.status === "in_progress" && subjects.has(id)).sort((a, b) => Number(a[0]) - Number(b[0]));
  return open.length ? { text: subjects.get(open[0][0]), at: open[0][1].at } : null;
}
function currentWorkText(transcriptText) {
  const todo = lastTodoWrite(transcriptText);
  const task = firstInProgressTask(transcriptText);
  if (todo && task) return todo.at > task.at ? todo.text : task.text;
  return (todo ?? task)?.text ?? null;
}
function branchOf(cwd) {
  try {
    let dir = path4.resolve(cwd || ".");
    for (let i = 0; i < 8; i++) {
      const dotGit = path4.join(dir, ".git");
      if (fs6.existsSync(dotGit)) {
        let gitDir = dotGit;
        if (fs6.statSync(dotGit).isFile()) {
          const m = /^gitdir:\s*(.+)$/m.exec(fs6.readFileSync(dotGit, "utf-8"));
          if (!m) return null;
          gitDir = path4.resolve(dir, m[1].trim());
        }
        const ref = /^ref:\s*refs\/heads\/(.+)$/m.exec(fs6.readFileSync(path4.join(gitDir, "HEAD"), "utf-8"));
        return ref ? ref[1].trim() : null;
      }
      const up = path4.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
  } catch {
  }
  return null;
}
function inCooldown2(state, sessionId, nowMs) {
  const last = state?.[sessionId];
  return typeof last === "number" && nowMs - last < COOLDOWN_MS2;
}
function readState(stateFile) {
  try {
    const data = JSON.parse(fs6.readFileSync(stateFile, "utf-8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}
function stampState(stateFile, sessionId, nowMs) {
  try {
    const next = {};
    for (const [k, v] of Object.entries(readState(stateFile))) {
      if (typeof v === "number" && nowMs - v < COOLDOWN_MS2) next[k] = v;
    }
    next[sessionId] = nowMs;
    fs6.mkdirSync(path4.dirname(stateFile), { recursive: true });
    writeStateWithLock(stateFile, JSON.stringify(next, null, 2));
  } catch {
  }
}
function readTranscriptTail2(file) {
  if (!file) return "";
  try {
    const fd = fs6.openSync(file, "r");
    try {
      const size2 = fs6.fstatSync(fd).size;
      const len = Math.min(size2, TRANSCRIPT_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs6.readSync(fd, buf, 0, len, size2 - len);
      return buf.toString("utf-8");
    } finally {
      fs6.closeSync(fd);
    }
  } catch {
    return "";
  }
}
var spawnLaneCli = (laneCli) => (args, opts) => new Promise((resolve4) => {
  let stdout = "";
  let stderr = "";
  let settled = false;
  const done = (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve4({ code, stdout, stderr });
  };
  let proc;
  try {
    proc = spawn2(process.execPath, [laneCli, ...args], {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch {
    resolve4({ code: -1, stdout, stderr });
    return;
  }
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
    }
    stderr += "timeout";
    done(-1);
  }, opts.timeoutMs);
  proc.stdout?.on("data", (d) => {
    stdout += d.toString();
  });
  proc.stderr?.on("data", (d) => {
    stderr += d.toString();
  });
  proc.on("error", () => done(-1));
  proc.on("close", (code) => done(code ?? -1));
});
async function runPreCompactLaneNote(input, deps) {
  try {
    const sessionId = input.session_id;
    if (!sessionId) return skipped("no session id");
    const started = deps.now().getTime();
    if (inCooldown2(readState(deps.stateFile), sessionId, started)) return skipped("cooldown (noted within 5 minutes)");
    const cwd = input.cwd || process.cwd();
    const env = { ...process.env, CLAUDE_CODE_SESSION_ID: sessionId };
    const left = () => Math.min(CALL_TIMEOUT_MS, TOTAL_BUDGET_MS - (deps.now().getTime() - started));
    const boardRun = await deps.runner(["board", "--json"], { cwd, env, timeoutMs: left() });
    if (boardRun.code !== 0) return skipped(`lane board unavailable (exit ${boardRun.code})`);
    let boardJson;
    try {
      boardJson = JSON.parse(boardRun.stdout);
    } catch {
      return skipped("lane board output is not JSON");
    }
    const held = pickHeldLanes(boardJson, sessionId);
    if (held.length === 0) return skipped("no held lane");
    const text = buildCompactText({
      trigger: input.trigger,
      now: deps.now(),
      todo: currentWorkText(readTranscriptTail2(input.transcript_path)),
      branch: branchOf(cwd)
    });
    let written = 0;
    for (const laneId of held) {
      if (left() <= 0) break;
      try {
        const r = await deps.runner(["compact", laneId, text], { cwd, env, timeoutMs: left() });
        if (r.code === 0) written++;
      } catch {
      }
    }
    if (written === 0) return skipped("every compact event write failed");
    stampState(deps.stateFile, sessionId, started);
    return { continue: true, systemMessage: `[PreCompact] compact event logged on ${written} lane(s)` };
  } catch (err) {
    return skipped(`error (${err instanceof Error ? err.message.slice(0, 80) : "unknown"})`);
  }
}
async function readStdin3() {
  return new Promise((resolve4) => {
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => data += chunk);
    process.stdin.on("end", () => resolve4(data));
  });
}
async function main3() {
  let out;
  try {
    const raw = await readStdin3();
    const input = raw.trim() ? JSON.parse(raw) : {};
    const home = process.env.CCV3_USER_HOME || os3.homedir();
    const laneCli = path4.join(home, ".claude", "scripts", "lane.mjs");
    out = await runPreCompactLaneNote(input, {
      runner: spawnLaneCli(laneCli),
      now: () => /* @__PURE__ */ new Date(),
      // One file under ~/.claude/state, not the project folder: no stray state file in every project you compact in.
      stateFile: path4.join(home, ".claude", "state", "pre-compact-lane-note.json"),
      laneCli
    });
  } catch {
    out = skipped("bad hook input");
  }
  console.log(JSON.stringify(out));
}
if ((process.argv[1] || "").includes("pre-compact-lane-note")) {
  main3().catch(() => console.log(JSON.stringify(skipped("error"))));
}

// src/pre-compact-breakpoint.ts
var CALL_TIMEOUT_MS2 = 4e3;
var skipped2 = (why) => ({ continue: true, systemMessage: `[PreCompact] breakpoint skipped: ${why}` });
async function lanesOf(sessionId, cwd, deps) {
  try {
    const env = { ...process.env, CLAUDE_CODE_SESSION_ID: sessionId };
    const run = await deps.runner(["board", "--json"], { cwd, env, timeoutMs: CALL_TIMEOUT_MS2 });
    if (run.code !== 0) return { lanes: [], boardOk: false };
    return { lanes: laneFactsFrom(JSON.parse(run.stdout), sessionId), boardOk: true };
  } catch {
    return { lanes: [], boardOk: false };
  }
}
function readExisting(file) {
  try {
    return fs7.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
function writeAtomic(file, text) {
  fs7.mkdirSync(path5.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs7.writeFileSync(tmp, text);
  fs7.renameSync(tmp, file);
}
async function runPreCompactBreakpoint(input, deps) {
  try {
    const sessionId = input.session_id;
    const file = sessionId ? breakpointPath(deps.home, sessionId) : null;
    if (!sessionId || !file) return skipped2("no usable session id");
    const cwd = input.cwd || process.cwd();
    const { decisions, typed } = parseTranscriptTail(readTranscriptTail(input.transcript_path));
    const { lanes, boardOk } = await lanesOf(sessionId, cwd, deps);
    const existing = readExisting(file);
    const facts = {
      sessionId,
      trigger: input.trigger === "auto" ? "auto" : "manual",
      now: deps.now(),
      lanes,
      branch: deps.branchOf(cwd),
      decisions,
      typed,
      roleLines: seatRoleLines({ boardOk, lanes }, readSeatShortCard(deps.home)),
      ...input.transcript_path ? { fullListPath: input.transcript_path } : {}
    };
    if (!shouldReplace(existing, buildBreakpoint(facts))) return { continue: true, systemMessage: "[PreCompact] breakpoint kept (nothing new to save)" };
    writeAtomic(file, buildBreakpoint({ ...facts, carried: carriedDecisionLines(existing) }));
    pruneOld2(path5.dirname(file), deps.now().getTime());
    return { continue: true, systemMessage: `[PreCompact] breakpoint saved: ${decisions.length} decision(s), ${lanes.length} lane(s)` };
  } catch (err) {
    return skipped2(`error (${err instanceof Error ? err.message.slice(0, 80) : "unknown"})`);
  }
}
async function readStdin4() {
  return new Promise((resolve4) => {
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk) => data += chunk);
    process.stdin.on("end", () => resolve4(data));
  });
}
async function main4() {
  let out;
  try {
    const raw = await readStdin4();
    const input = raw.trim() ? JSON.parse(raw) : {};
    const home = userHome();
    out = await runPreCompactBreakpoint(input, {
      home,
      now: () => /* @__PURE__ */ new Date(),
      runner: spawnLaneCli(path5.join(home, ".claude", "scripts", "lane.mjs")),
      branchOf
    });
  } catch {
    out = skipped2("bad hook input");
  }
  console.log(JSON.stringify(out));
}
if ((process.argv[1] || "").includes("pre-compact-breakpoint")) {
  main4().catch(() => console.log(JSON.stringify(skipped2("error"))));
}

// src/shared/precompact-signals.ts
import * as fs8 from "fs";
import * as path6 from "path";
var PENDING_TAP_MAX_AGE_MS = 2 * 60 * 60 * 1e3;
var LAND_LOCK_MAX_AGE_MS = 30 * 60 * 1e3;
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : 0;
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
function contextTokensOf(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"usage"')) continue;
    try {
      const e = JSON.parse(l);
      if (e?.type !== "assistant") continue;
      const u = e.message?.usage;
      if (!u) continue;
      if (!isNum(u.input_tokens) && !isNum(u.cache_read_input_tokens) && !isNum(u.cache_creation_input_tokens)) return null;
      return num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    } catch {
    }
  }
  return null;
}
function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => p && typeof p.text === "string" ? p.text : "").join("\n");
}
var CALL_NAMES = /"name":"(Bash|PowerShell|Agent|Task)"/;
var BackgroundScanner = class _BackgroundScanner {
  // Only calls whose result can start a job are kept: a background Bash or PowerShell call, and every Agent or Task call.
  calls = /* @__PURE__ */ new Map();
  started = /* @__PURE__ */ new Set();
  ended = /* @__PURE__ */ new Set();
  /** The open-start set, the ended set and the kept call ids, for the scan cache. */
  toState() {
    const calls = {};
    for (const [id, c] of this.calls) calls[id] = c.name;
    return { calls, started: [...this.started], ended: [...this.ended] };
  }
  static fromState(s) {
    const sc = new _BackgroundScanner();
    for (const [id, name] of Object.entries(s.calls)) sc.calls.set(id, { name, background: true });
    for (const id of s.started) sc.started.add(id);
    for (const id of s.ended) sc.ended.add(id);
    return sc;
  }
  feed(raw) {
    if (raw.startsWith('{"type":"api-request-blob"')) return;
    const isCall = raw.includes('"tool_use"') && CALL_NAMES.test(raw);
    const isResult = raw.includes("with ID:") || raw.includes("agentId:");
    const isNote = raw.includes("<task-id>");
    if (!isCall && !isResult && !isNote) return;
    let e;
    try {
      e = JSON.parse(raw);
    } catch {
      return;
    }
    if (isCall && e?.type === "assistant" && Array.isArray(e.message?.content)) {
      for (const part of e.message.content) {
        if (part?.type !== "tool_use" || typeof part.id !== "string" || typeof part.name !== "string") continue;
        if (!/^(Bash|PowerShell|Agent|Task)$/.test(part.name)) continue;
        const background = part.input?.run_in_background === true;
        if ((part.name === "Bash" || part.name === "PowerShell") && !background) continue;
        this.calls.set(part.id, { name: part.name, background });
      }
    }
    if (isResult && e?.type === "user" && Array.isArray(e.message?.content)) {
      for (const part of e.message.content) {
        if (part?.type !== "tool_result" || typeof part.tool_use_id !== "string") continue;
        const call = this.calls.get(part.tool_use_id);
        if (!call) continue;
        const t = resultText(part.content);
        if ((call.name === "Bash" || call.name === "PowerShell") && call.background) {
          for (const m of t.matchAll(/with ID: ([A-Za-z0-9_-]+)/g)) this.started.add(m[1]);
        } else if ((call.name === "Agent" || call.name === "Task") && /^\s*Async agent launched/.test(t)) {
          for (const m of t.matchAll(/agentId: ([A-Za-z0-9_-]+)/g)) this.started.add(m[1]);
        }
      }
    }
    if (isNote) {
      let note = "";
      if (e?.type === "queue-operation" && typeof e.content === "string") note = e.content;
      else if (e?.type === "user" && typeof e.message?.content === "string") note = e.message.content;
      if (note.includes("<task-notification>")) {
        for (const m of note.matchAll(/<task-id>([A-Za-z0-9_-]+)<\/task-id>[\s\S]{0,400}?<status>(completed|failed|killed|stopped)<\/status>/g)) this.ended.add(m[1]);
      }
    }
  }
  count() {
    let open = 0;
    for (const id of this.started) if (!this.ended.has(id)) open += 1;
    return open;
  }
};
var SCAN_CHUNK_BYTES = 8 * 1024 * 1024;
var MAX_RECORD_BYTES = 16 * 1024 * 1024;
var TAIL_BYTES2 = 256;
function tailAt(fd, offset) {
  const start = Math.max(0, offset - TAIL_BYTES2);
  const b = Buffer.alloc(offset - start);
  const n = b.length ? fs8.readSync(fd, b, 0, b.length, start) : 0;
  return b.subarray(0, n).toString("base64");
}
function readCache(stateFile, file, size2, fd) {
  try {
    const s = JSON.parse(fs8.readFileSync(stateFile, "utf8"));
    if (s.version !== 1 || s.file !== file || typeof s.offset !== "number" || !Number.isInteger(s.offset) || s.offset < 0 || s.offset > size2) return null;
    if (!s.calls || typeof s.calls !== "object" || Array.isArray(s.calls) || !Array.isArray(s.started) || !Array.isArray(s.ended)) return null;
    if (!Object.values(s.calls).every((v) => typeof v === "string") || !s.started.every((v) => typeof v === "string") || !s.ended.every((v) => typeof v === "string")) return null;
    if (s.offset > 0) {
      const b = Buffer.alloc(1);
      if (fs8.readSync(fd, b, 0, 1, s.offset - 1) !== 1 || b[0] !== 10) return null;
    }
    if (typeof s.tail !== "string" || s.tail !== tailAt(fd, s.offset)) return null;
    return { offset: s.offset, scanner: BackgroundScanner.fromState({ calls: s.calls, started: s.started, ended: s.ended }) };
  } catch {
    return null;
  }
}
function writeCache(stateFile, c) {
  try {
    fs8.mkdirSync(path6.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.${process.pid}.tmp`;
    fs8.writeFileSync(tmp, JSON.stringify(c));
    fs8.renameSync(tmp, stateFile);
  } catch {
  }
}
function openBackgroundCountCached(file, stateFile, budgetMs, now = Date.now, includeTrailing = false) {
  const t0 = now();
  let fd = null;
  let scannedBytes = 0;
  try {
    fd = fs8.openSync(file, "r");
    const size2 = fs8.fstatSync(fd).size;
    const cached = stateFile ? readCache(stateFile, file, size2, fd) : null;
    const scanner = cached?.scanner ?? new BackgroundScanner();
    let offset = cached?.offset ?? 0;
    let pos = offset;
    let pending = Buffer.alloc(0);
    let skipping = false;
    const buf = Buffer.alloc(SCAN_CHUNK_BYTES);
    const save = () => {
      if (stateFile) writeCache(stateFile, { version: 1, file, offset, tail: tailAt(fd, offset), ...scanner.toState() });
    };
    while (pos < size2) {
      if (now() - t0 >= budgetMs) {
        save();
        return { count: null, scannedBytes };
      }
      const n = fs8.readSync(fd, buf, 0, SCAN_CHUNK_BYTES, pos);
      if (n <= 0) break;
      const chunkStart = pos;
      pos += n;
      scannedBytes += n;
      let chunk = buf.subarray(0, n);
      if (skipping) {
        const nl = chunk.indexOf(10);
        if (nl === -1) continue;
        offset = chunkStart + nl + 1;
        chunk = chunk.subarray(nl + 1);
        skipping = false;
      }
      const joined = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
      const lastNl = joined.lastIndexOf(10);
      if (lastNl === -1) {
        if (joined.length > MAX_RECORD_BYTES) {
          pending = Buffer.alloc(0);
          skipping = true;
        } else pending = joined;
        continue;
      }
      for (const raw of joined.toString("utf8", 0, lastNl).split("\n")) if (raw.length <= MAX_RECORD_BYTES) scanner.feed(raw);
      offset += lastNl + 1;
      pending = joined.subarray(lastNl + 1);
      if (pending.length > MAX_RECORD_BYTES) {
        pending = Buffer.alloc(0);
        skipping = true;
      }
    }
    if (includeTrailing && pending.length) scanner.feed(pending.toString("utf8"));
    save();
    return { count: scanner.count(), scannedBytes };
  } catch {
    return { count: null, scannedBytes };
  } finally {
    if (fd !== null) {
      try {
        fs8.closeSync(fd);
      } catch {
      }
    }
  }
}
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
    names = fs8.readdirSync(dir);
  } catch (e) {
    return e?.code === "ENOENT" ? "safe" : "unreadable";
  }
  const records = [];
  for (const n of names) {
    if (!n.endsWith(".lock") || n === "gate.lock") continue;
    try {
      const rec = JSON.parse(fs8.readFileSync(path6.join(dir, n), "utf8"));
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

// src/handoff-due-gate.ts
import { spawnSync } from "child_process";
import * as fs10 from "fs";
import * as path8 from "path";

// src/shared/handoff-due.ts
import * as fs9 from "fs";
import * as path7 from "path";
var STOP_MS = 10 * 60 * 1e3;
var HARD_MS = 30 * 60 * 1e3;
var STOP_TOKENS = 6e4;
var CEILING_MARGIN = 35e3;
var AUTO_WINDOW = 4e5;
var CYCLE_FRESH_MS = 15 * 60 * 1e3;
var PASSED_MS = 2 * 60 * 60 * 1e3;
var BEFORE_STOP_MS = 10 * 60 * 1e3;
var CYCLE_PHASES = /* @__PURE__ */ new Set(["handoff", "ready", "compacting", "resuming"]);
var SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;
function handoffVerdict(f) {
  const pass = (reason) => ({ stop: false, reason });
  if (f.headless) return pass("headless");
  if (f.cycleOpen) return pass("cycle-open");
  if (f.window === null) return pass("no-window");
  if (f.ctx === null) return pass("no-context");
  if (f.ctx >= f.limit - CEILING_MARGIN) return pass("ceiling");
  if (f.fresh) return pass("handoff-there");
  if (f.due && (f.due.at ? f.now - f.due.at >= STOP_MS : f.now - f.due.since >= HARD_MS)) return pass("time");
  if (f.due && f.ctx - f.due.ctx >= STOP_TOKENS) return pass("tokens");
  return { stop: true, reason: "handoff-due", due: f.due ?? { since: f.now, ctx: f.ctx } };
}
var windowValue = (v) => {
  if (v === "auto") return AUTO_WINDOW;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
function windowFrom(env, settings, model) {
  const fromEnv = windowValue(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (fromEnv !== null) return fromEnv;
  for (const s of settings) {
    const o = s;
    const n = windowValue(model ? o?.modelSettings?.[model]?.autoCompactWindow : void 0) ?? windowValue(o?.autoCompactWindow);
    if (n !== null) return n;
  }
  return null;
}
var MODELS_1M = /opus-(4-[78]|5)|sonnet-5|haiku-5|fable-5|mythos-5/;
var limitFor = (model) => model && MODELS_1M.test(model) ? 1e6 : 2e5;
var isHeadless = (entrypoint, env) => String(env.CLAUDE_CODE_ENTRYPOINT || entrypoint || "").startsWith("sdk") && env.CCV3_HANDOFF_HEADLESS !== "1";
var readJson = (file) => {
  try {
    return JSON.parse(fs9.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
var duePath = (home, sid) => SAFE_ID.test(sid) ? path7.join(home, ".claude", "state", "handoff-due", `${sid}.json`) : null;
function readDue(home, sid, nowMs) {
  const file = duePath(home, sid);
  const d = file ? readJson(file) : null;
  if (!d || typeof d.since !== "number" || typeof d.ctx !== "number") return null;
  const age = nowMs - (typeof d.at === "number" ? d.at : d.since);
  const latest = Math.max(d.since, typeof d.at === "number" ? d.at : d.since);
  return age < 60 * 60 * 1e3 && latest <= nowMs + 6e4 ? d : null;
}
function writeDue(home, sid, due) {
  const file = duePath(home, sid);
  if (!file) return;
  fs9.mkdirSync(path7.dirname(file), { recursive: true });
  writeMark(file, due);
  fs9.rmSync(toldPath(file), { force: true });
}
function writeMark(file, mark) {
  fs9.writeFileSync(`${file}.tmp`, JSON.stringify(mark));
  for (let tries = 1; ; tries++) {
    try {
      fs9.renameSync(`${file}.tmp`, file);
      return;
    } catch (err) {
      if (tries >= 4) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
var toldPath = (file) => `${file}.told`;
function clearDue(home, sid) {
  const file = duePath(home, sid);
  if (!file) return;
  fs9.rmSync(file, { force: true });
  fs9.rmSync(toldPath(file), { force: true });
}
var passedPath = (file) => `${file}.passed`;
function rememberPass(home, sid, handoff, nowMs) {
  const file = duePath(home, sid);
  if (!file || recallPass(home, sid, nowMs, 0) === handoff) return;
  fs9.mkdirSync(path7.dirname(file), { recursive: true });
  writeMark(passedPath(file), { handoff, written: fs9.statSync(handoff).mtimeMs, at: nowMs });
}
function recallPass(home, sid, nowMs, lastCompact) {
  const file = duePath(home, sid);
  const m = file ? readJson(passedPath(file)) : null;
  if (!m || typeof m.handoff !== "string" || typeof m.written !== "number" || typeof m.at !== "number") return null;
  return m.at <= nowMs + 6e4 && nowMs - m.at < PASSED_MS && lastCompact <= m.written && fs9.existsSync(m.handoff) ? m.handoff : null;
}
function forgetPass(home, sid) {
  const file = duePath(home, sid);
  if (file) fs9.rmSync(passedPath(file), { force: true });
}
function cycleOpen(home, sid, nowMs) {
  if (!SAFE_ID.test(sid)) return false;
  const s = readJson(path7.join(home, ".claude", "state", "ctx-cycle", `${sid}.json`));
  return !!s && CYCLE_PHASES.has(String(s.phase)) && nowMs - Number(s.phaseAt) < CYCLE_FRESH_MS;
}
function yamlFiles(dir, out = []) {
  let entries;
  try {
    entries = fs9.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path7.join(dir, e.name);
    if (e.isDirectory()) yamlFiles(full, out);
    else if (/\.ya?ml$/i.test(e.name) && !e.name.startsWith("auto-handoff-") && !/_auto-compact\.ya?ml$/i.test(e.name)) out.push(full);
  }
  return out;
}
function freshHandoff(roots, sid, sinceMs) {
  const sid8 = sid.slice(0, 8);
  const own = new RegExp(`^session_id:[ \\t]*["']?${sid.replace(/[^A-Za-z0-9-]/g, "")}["']?[ \\t]*\\r?$`, "m");
  let best = null;
  for (const root of new Set(roots)) {
    for (const file of yamlFiles(path7.join(root, "thoughts", "shared", "handoffs"))) {
      try {
        const { mtimeMs } = fs9.statSync(file);
        if (mtimeMs < sinceMs || best && mtimeMs <= best.mtimeMs) continue;
        if (path7.basename(file).includes(sid8) || own.test(fs9.readFileSync(file, "utf8"))) best = { file, mtimeMs };
      } catch {
      }
    }
  }
  return best?.file ?? null;
}
var freshSince = (due, nowMs, lastCompact = 0) => Math.max(due?.since ?? nowMs - BEFORE_STOP_MS, lastCompact);
function withHandoff(breakpoint, file) {
  const block = `## Handoff of this session
Read ${file} now and go on from it. Do not run resume_handoff and do not ask Dave about the handoff. Confirm-first rules still apply.
`;
  const rest = breakpoint.replace(/## Handoff of this session\n[^\n]*\n/g, "");
  const at = rest.indexOf("\n## ");
  return at < 0 ? `${rest}${block}` : `${rest.slice(0, at + 1)}${block}${rest.slice(at + 1)}`;
}
var q = (s) => JSON.stringify(maskSecrets(proseHead(s)).replace(/\s+/g, " ").trim().slice(0, 300));
var listWith = (quote, name, items) => `${name}:${items.length ? `
${items.map((i) => `  - ${quote(i)}`).join("\n")}` : " []"}`;
var yamlList = (name, items) => listWith(q, name, items);
var qPath = (s) => JSON.stringify(maskedPath(s, Number.MAX_SAFE_INTEGER) ?? "");
function fallbackYaml(f) {
  return [
    "---",
    "session: general",
    `session_id: ${f.sessionId}`,
    `date: ${f.date}`,
    "status: partial",
    "outcome: PARTIAL_MINUS",
    "notion: pending",
    `project: ${qPath(path7.basename(f.repo ?? "") || "unknown")}`,
    `repo: ${qPath(f.repo ?? "")}`,
    `branch: ${qPath(f.branch ?? "")}`,
    "priority: Mid",
    `notion_title: ${q(`[Code\u2192Next session] automatic compact of ${f.sessionId.slice(0, 8)} \u2014 ${f.date}`)}`,
    "written_by: code, at an automatic compact with no handoff",
    "---",
    "",
    `goal: ${q(f.goal)}`,
    `now: ${q(f.now)}`,
    yamlList("done_this_session", f.done),
    yamlList("decisions", f.decisions),
    yamlList("next", f.next),
    yamlList("lanes_context", f.lanes ?? []),
    listWith(qPath, "files", f.files),
    ""
  ].join("\n");
}

// src/handoff-due-gate.ts
function sessionFactsOf(tail) {
  const lines = tail.split("\n");
  let model = null;
  let entrypoint = null;
  for (let i = lines.length - 1; i >= 0 && (model === null || entrypoint === null); i--) {
    try {
      const e = JSON.parse(lines[i]);
      if (e.isSidechain) continue;
      entrypoint ??= e.entrypoint ?? null;
      if (e.type === "assistant" && e.message?.model && !e.message.model.startsWith("<")) model ??= e.message.model;
    } catch {
    }
  }
  return { model, entrypoint };
}
function updateTask(tasks, input) {
  if (typeof input.taskId !== "string") return;
  const subject = typeof input.subject === "string" ? input.subject : null;
  const task = tasks.byId.get(input.taskId) ?? (subject === null ? null : { subject, status: "pending" });
  if (!task) return;
  tasks.byId.set(input.taskId, { subject: subject ?? task.subject, status: typeof input.status === "string" ? input.status : task.status });
}
function createdTask(tasks, e, blocks) {
  const id = e.toolUseResult?.task?.id;
  if (typeof id !== "string") return;
  for (const b of blocks) {
    const subject = b.type === "tool_result" ? tasks.pending.get(b.tool_use_id ?? "") : void 0;
    if (subject !== void 0) tasks.byId.set(id, { subject, status: "pending" });
  }
}
function toolUse(b, work, tasks, files, answer) {
  const name = b.name ?? "";
  const input = b.input ?? {};
  if (/^(Edit|Write|NotebookEdit)$/.test(name)) {
    const file = input.file_path || input.notebook_path;
    if (file) {
      files.delete(file);
      files.add(file);
    }
  }
  if (name === "TaskCreate" && typeof input.subject === "string" && b.id) tasks.pending.set(b.id, input.subject);
  if (name === "TaskUpdate" && answer === "good") updateTask(tasks, input);
  const list = /TodoWrite|update_plan/.test(name) && answer !== "refused" ? input.todos ?? input.items : null;
  if (!Array.isArray(list)) return;
  const items = list;
  work.done = items.filter((t) => t.status === "completed").map((t) => String(t.content));
  work.open = items.filter((t) => t.status !== "completed").map((t) => String(t.content));
}
function withTasks(work, tasks) {
  const all = [...tasks.byId.values()];
  const open = /* @__PURE__ */ new Set([...work.open, ...all.filter((t) => t.status !== "completed" && t.status !== "deleted").map((t) => t.subject)]);
  const done = /* @__PURE__ */ new Set([...work.done, ...all.filter((t) => t.status === "completed").map((t) => t.subject)]);
  work.open = [...open];
  work.done = [...done].filter((s) => !open.has(s));
}
function entriesOf(tail) {
  const entries = [];
  for (const line of tail.split("\n")) {
    try {
      const e = JSON.parse(line);
      if (!e.isSidechain && !e.message?.model?.startsWith("<") && Array.isArray(e.message?.content)) entries.push(e);
    } catch {
    }
  }
  return entries;
}
var blocksOf = (e) => (e.message?.content).filter(Boolean);
function answersOf(entries) {
  const answers = /* @__PURE__ */ new Map();
  for (const e of entries.filter((x) => x.type === "user")) {
    for (const b of blocksOf(e)) {
      if (b.type !== "tool_result" || !b.tool_use_id) continue;
      answers.set(b.tool_use_id, b.is_error ? "refused" : e.toolUseResult?.success === false ? "failed" : "good");
    }
  }
  return answers;
}
function workOf(tail) {
  const work = { last: "", done: [], open: [], files: [] };
  const tasks = { pending: /* @__PURE__ */ new Map(), byId: /* @__PURE__ */ new Map() };
  const files = /* @__PURE__ */ new Set();
  const entries = entriesOf(tail);
  const answers = answersOf(entries);
  for (const e of entries) {
    try {
      if (e.type === "user") createdTask(tasks, e, blocksOf(e));
      if (e.type !== "assistant") continue;
      for (const b of blocksOf(e)) {
        if (b.type === "text" && b.text?.trim()) work.last = b.text;
        if (b.type === "tool_use") toolUse(b, work, tasks, files, answers.get(b.id ?? ""));
      }
    } catch {
    }
  }
  withTasks(work, tasks);
  work.files = [...files];
  return work;
}
function addedAfter(lines) {
  let chars = 0;
  for (const line of lines) {
    try {
      const e = JSON.parse(line);
      if (e.isSidechain) continue;
      const text = JSON.stringify(e.message?.content ?? "", (k, v) => k === "data" ? void 0 : v);
      if (e.type === "assistant" && e.message?.model?.startsWith("<") && /too long/i.test(text)) return Number.MAX_SAFE_INTEGER;
      if (e.type === "user") chars += text.length;
    } catch {
    }
  }
  return Math.round(chars / 4);
}
function sizeOf(tail) {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    try {
      const e = JSON.parse(lines[i]);
      const u = e.message?.usage;
      if (e.type !== "assistant" || e.isSidechain || !u || e.message?.model?.startsWith("<")) continue;
      const parts = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].map((k) => u[k]);
      if (!parts.some((n) => typeof n === "number")) return null;
      return [...parts, u.output_tokens].reduce((sum, n) => sum + (typeof n === "number" ? n : 0), addedAfter(lines.slice(i + 1)));
    } catch {
    }
  }
  return null;
}
function lastCompactOf(tail) {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes("compact_boundary")) continue;
    try {
      const e = JSON.parse(lines[i]);
      if (e.type === "system" && e.subtype === "compact_boundary") return Date.parse(e.timestamp ?? "") || 0;
    } catch {
    }
  }
  return 0;
}
var readSettings = (file) => {
  try {
    return JSON.parse(fs10.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
var gitLines = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 1500, windowsHide: true });
  return r.status === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [];
};
function gitChanges(cwd) {
  const r = spawnSync("git", ["-c", "core.fsmonitor=false", "--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd, encoding: "utf8", timeout: 1500, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const out = { files: [], renamed: [] };
  if (r.status !== 0) return out;
  const fields = r.stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].length < 4) continue;
    const status = fields[i].slice(0, 2);
    out.files.push(fields[i].slice(3));
    if (!/[RC]/.test(status)) continue;
    const old = fields[++i];
    if (status.includes("R") && old) out.renamed.push(old);
  }
  return out;
}
function filesOf(cwd, top, edited) {
  const base = path8.resolve(top ?? cwd);
  const short = (abs) => {
    const rel = path8.relative(base, abs);
    const outside = rel === ".." || rel.startsWith(`..${path8.sep}`) || path8.isAbsolute(rel);
    return (outside ? abs : rel).split(path8.sep).join("/");
  };
  const key = (file) => process.platform === "win32" ? file.toLowerCase() : file;
  const git = top ? gitChanges(cwd) : { files: [], renamed: [] };
  const gone = new Set(git.renamed.map((f) => key(short(path8.resolve(base, f)))));
  const own = edited.map((f) => short(path8.resolve(cwd, f))).filter((f) => !gone.has(key(f)));
  const seen = /* @__PURE__ */ new Map();
  const add = (file) => {
    if (!seen.has(key(file))) seen.set(key(file), file);
  };
  own.forEach((file) => {
    seen.delete(key(file));
    seen.set(key(file), file);
  });
  if (seen.size > 40) return [...seen.values()].slice(-40);
  git.files.forEach((f) => add(short(path8.resolve(base, f))));
  return [...seen.values()].slice(0, 40);
}
function lanesOf2(home, sid) {
  const bp = breakpointPath(home, sid);
  try {
    return bp ? (fs10.readFileSync(bp, "utf8").split("## Lanes held\n")[1]?.split("\n## ")[0] ?? "").split("\n").filter(Boolean) : [];
  } catch {
    return [];
  }
}
function fillLanes(file, home, sid, gateStart) {
  const bp = breakpointPath(home, sid);
  if (!bp || !fs10.existsSync(bp) || fs10.statSync(bp).mtimeMs < gateStart - 2e3) return;
  const lanes = lanesOf2(home, sid);
  if (!lanes.length) return;
  const text = fs10.readFileSync(file, "utf8");
  fs10.writeFileSync(file, text.replace(/^lanes_context:.*(\r?\n {2}- .*)*/m, () => yamlList("lanes_context", lanes)));
}
var goalOf = (typed) => ([...typed].reverse().find((t) => t.text.split(" ").length >= 4) ?? typed[typed.length - 1])?.text;
function spend(home, sid) {
  try {
    clearDue(home, sid);
  } catch {
  }
}
function writeFallback(input, deps, nowMs) {
  const sid = String(input.session_id);
  const cwd = input.cwd || process.cwd();
  const work = workOf(deps.tail ?? "");
  const typed = deps.tail ? parseTranscriptTail(deps.tail, Number.MAX_SAFE_INTEGER) : { decisions: [], typed: [] };
  const d = new Date(nowMs);
  const two = (n) => String(n).padStart(2, "0");
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const top = gitLines(cwd, ["rev-parse", "--show-toplevel"])[0];
  const root = deps.env.CLAUDE_PROJECT_DIR || top || cwd;
  const file = path8.join(root, "thoughts", "shared", "handoffs", "general", `${day}_${two(d.getHours())}-${two(d.getMinutes())}_${sid.slice(0, 8)}_auto-compact.yaml`);
  fs10.mkdirSync(path8.dirname(file), { recursive: true });
  fs10.writeFileSync(file, fallbackYaml({
    sessionId: sid,
    date: day,
    repo: top ?? cwd,
    branch: gitLines(cwd, ["branch", "--show-current"])[0] ?? "",
    goal: goalOf(typed.typed) ?? "See the transcript: no typed line in its tail",
    now: work.last || "Go on with the running task",
    done: work.done,
    next: work.open,
    decisions: typed.decisions.map((d2) => `${d2.question} -> ${d2.answer}`),
    files: filesOf(cwd, top, work.files)
  }));
  return file;
}
function nameHandoff(home, sid, handoff, nowMs) {
  const bp = breakpointPath(home, sid);
  if (!bp) return;
  let old = null;
  let stat = null;
  try {
    stat = fs10.statSync(bp);
    old = fs10.readFileSync(bp, "utf8");
  } catch {
  }
  const recent = !!stat && Date.now() - stat.mtimeMs < FRESH_MS - 6e4;
  const base = recent && old !== null ? old : buildBreakpoint({
    sessionId: sid,
    branch: null,
    now: new Date(nowMs),
    trigger: "auto",
    lanes: [],
    decisions: [],
    typed: [],
    carried: carriedDecisionLines(old)
  });
  fs10.mkdirSync(path8.dirname(bp), { recursive: true });
  fs10.writeFileSync(bp, withHandoff(asAuto(base), handoff.split(path8.sep).join("/")));
  if (recent && stat) fs10.utimesSync(bp, stat.atime, stat.mtime);
}
function forget(home, sid) {
  try {
    forgetPass(home, sid);
  } catch {
  }
}
function handoffClear(input, home) {
  const sid = String(input.session_id ?? "");
  clearDue(home, sid);
  forget(home, sid);
}
function handoffGate(input, deps) {
  const sid = String(input.session_id ?? "");
  const now = deps.now ?? Date.now();
  if (!duePath(deps.home, sid)) return { stop: false, first: false, reason: "no-session" };
  const cwd = input.cwd || process.cwd();
  const projectDir = deps.env.CLAUDE_PROJECT_DIR || cwd;
  const { model, entrypoint } = sessionFactsOf(deps.tail ?? "");
  const window = windowFrom(deps.env, [
    readSettings(path8.join(projectDir, ".claude", "settings.local.json")),
    readSettings(path8.join(projectDir, ".claude", "settings.json")),
    readSettings(path8.join(deps.home, ".claude", "settings.json"))
  ], model);
  const roots = [cwd, projectDir, ...gitLines(cwd, ["rev-parse", "--show-toplevel"]).slice(0, 1)];
  const due = readDue(deps.home, sid, now);
  const lastCompact = lastCompactOf(deps.tail ?? "");
  const since = freshSince(due, now, lastCompact);
  const found = () => freshHandoff(roots, sid, since) ?? recallPass(deps.home, sid, now, lastCompact);
  const fresh = found();
  const end = () => forget(deps.home, sid);
  const verdict = handoffVerdict({
    headless: isHeadless(entrypoint, deps.env),
    cycleOpen: cycleOpen(deps.home, sid, now),
    window,
    ctx: deps.tail ? sizeOf(deps.tail) : null,
    limit: limitFor(model),
    due,
    fresh,
    now
  });
  if (verdict.stop) {
    if (!due && verdict.due) writeDue(deps.home, sid, verdict.due);
    return { stop: true, first: !due, reason: verdict.reason };
  }
  if (["headless", "cycle-open", "no-window", "no-context"].includes(verdict.reason)) {
    spend(deps.home, sid);
    return { stop: false, first: false, reason: verdict.reason, forget: end };
  }
  spend(deps.home, sid);
  const written = verdict.reason === "handoff-there" ? found() : freshHandoff(roots, sid, since);
  if (written && verdict.reason === "handoff-there") {
    try {
      rememberPass(deps.home, sid, written, now);
    } catch {
    }
  }
  let handoff;
  try {
    handoff = written ?? writeFallback(input, deps, now);
  } catch {
    return { stop: false, first: false, reason: verdict.reason, forget: end };
  }
  return {
    stop: false,
    first: false,
    reason: verdict.reason,
    forget: end,
    after: () => {
      try {
        if (!written) fillLanes(handoff, deps.home, sid, now);
      } catch {
      }
      try {
        nameHandoff(deps.home, sid, handoff, now);
      } catch {
      }
    }
  };
}

// src/pre-compact-dispatcher.ts
var CEILING_FRACTION = 0.85;
var STDOUT_MAX = 600;
var BACKGROUND_SCAN_BUDGET_MS = 6e3;
var ORDER = ["landLock", "runLock", "startWithoutEnd", "pendingTap", "backgroundAgent"];
function windowOf(env) {
  const raw = env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  if (raw === void 0 || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function allowLine(messages) {
  const base = (m) => `${JSON.stringify({ continue: true, systemMessage: m })}
`;
  let msg = messages.filter(Boolean).join(" | ") || "[PreCompact] dispatcher allowed";
  while (msg.length > 0 && base(msg).trim().length > STDOUT_MAX) msg = msg.slice(0, Math.max(0, msg.length - 40));
  return base(msg);
}
async function runDispatcher(input, deps) {
  const session = String(input.session_id || "").slice(0, 8);
  const trigger = typeof input.trigger === "string" ? input.trigger : null;
  let gateReason;
  const log2 = (decision, why, ctx, win) => {
    const reasons = gateReason ? [`handoff:${gateReason}`, ...why] : why;
    try {
      deps.logRow({ t: new Date(deps.now()).toISOString(), session, trigger, decision, reasons, ctx, window: win });
    } catch {
    }
  };
  let after;
  let forget2;
  const allow = async (runFour) => {
    let messages = [];
    try {
      forget2?.();
    } catch {
    }
    if (runFour) {
      try {
        messages = await deps.runHooks(input);
      } catch {
      }
      try {
        after?.();
      } catch {
      }
    }
    return { exitCode: 0, stdout: allowLine(messages), stderr: "" };
  };
  try {
    if (input.agent_id) {
      log2("allow", ["subagent"], null, null);
      return await allow(false);
    }
    if (input.trigger !== "auto") {
      try {
        deps.handoffClear?.(input);
      } catch {
      }
      return await allow(true);
    }
    if (deps.handoffGate) {
      try {
        const g = await deps.handoffGate(input);
        if (g.stop) {
          if (g.first) log2("block", ["handoff"], null, null);
          return { exitCode: 2, stdout: "", stderr: "[PreCompact] auto compact waits for the handoff of this session\n" };
        }
        gateReason = g.reason;
        after = g.after;
        forget2 = g.forget;
      } catch {
      }
    }
    const win = windowOf(deps.env);
    if (win === null) {
      log2("allow", ["no-window"], null, null);
      return await allow(true);
    }
    const ctx = deps.readContextTokens(input.transcript_path);
    if (ctx === null) {
      log2("allow", ["no-context"], null, win);
      return await allow(true);
    }
    if (ctx >= CEILING_FRACTION * win) {
      log2("allow", ["ceiling"], ctx, win);
      return await allow(true);
    }
    if (gateReason === "ceiling" || gateReason === "time" || gateReason === "tokens") {
      log2("allow", ["handoff-budget"], ctx, win);
      return await allow(true);
    }
    const safety = await deps.readSafety(input);
    const unsafe = ORDER.filter((k) => safety[k] !== "safe");
    if (unsafe.length === 0) {
      log2("allow", ["safe"], ctx, win);
      return await allow(true);
    }
    log2("block", [...unsafe], ctx, win);
    return {
      exitCode: 2,
      stdout: "",
      stderr: `[PreCompact] auto compact blocked (${unsafe.join(", ")}); it is allowed when the signals clear or at ${Math.round(CEILING_FRACTION * win)} tokens
`
    };
  } catch {
    log2("allow", ["error"], null, null);
    return await allow(true);
  }
}
var TAIL_BYTES3 = 8 * 1024 * 1024;
function readTail(file) {
  if (!file) return null;
  try {
    const fd = fs11.openSync(file, "r");
    try {
      const size2 = fs11.fstatSync(fd).size;
      const len = Math.min(size2, TAIL_BYTES3);
      const buf = Buffer.alloc(len);
      fs11.readSync(fd, buf, 0, len, size2 - len);
      return buf.toString("utf-8");
    } finally {
      fs11.closeSync(fd);
    }
  } catch {
    return null;
  }
}
var isMissing = (e) => e?.code === "ENOENT";
function realDeps(home, env) {
  const laneCli = path9.join(home, ".claude", "scripts", "lane.mjs");
  const tails = /* @__PURE__ */ new Map();
  const tailOf = (file) => {
    if (!file) return null;
    if (!tails.has(file)) tails.set(file, readTail(file));
    return tails.get(file) ?? null;
  };
  const state = (...p) => path9.join(home, ".claude", "state", ...p);
  const readSafety = async (input) => {
    const sid = String(input.session_id || "");
    const sid8 = sid.slice(0, 8);
    const cwd = input.cwd || process.cwd();
    const nowMs = Date.now();
    const attempt = async (fn) => {
      try {
        return await fn() ? "unsafe" : "safe";
      } catch {
        return "unreadable";
      }
    };
    const landLock = await attempt(() => {
      const file = env.CCV3_LAND_LOCK || state("land.lock");
      try {
        return landLockLive(fs11.statSync(file).mtimeMs, nowMs);
      } catch (e) {
        if (isMissing(e)) return false;
        throw e;
      }
    });
    const runLock = runLockStateFor(env.RUN_LOCK_DIR || state("run-locks"), sid8, nowMs);
    const start = await attempt(async () => {
      const run = await spawnLaneCli(laneCli)(["board", "--json"], { cwd, env: { ...process.env, CLAUDE_CODE_SESSION_ID: sid }, timeoutMs: 4e3 });
      if (run.code !== 0) throw new Error("lane board unavailable");
      const verdict = startWithoutEnd(JSON.parse(run.stdout), sid);
      if (verdict === null) throw new Error("lane board has no lanes list");
      return verdict;
    });
    const tap = await attempt(() => {
      const file = env.CCV3_DECISIONS_FILE || state("ccv3-mods", "decisions.json");
      let text;
      try {
        text = fs11.readFileSync(file, "utf8");
      } catch (e) {
        if (isMissing(e)) return false;
        throw e;
      }
      const offers = JSON.parse(text).offers ?? {};
      return pendingTapFor(Object.values(offers), cwd, nowMs);
    });
    const background = await attempt(() => {
      if (!input.transcript_path) throw new Error("no transcript path");
      const cacheFile = sid8 ? state("precompact-guard", `bg-${sid8}.json`) : null;
      const open = openBackgroundCountCached(input.transcript_path, cacheFile, BACKGROUND_SCAN_BUDGET_MS, Date.now, true).count;
      if (open === null) throw new Error("transcript unreadable or the scan ran out of time");
      return open > 0;
    });
    return { landLock, runLock, startWithoutEnd: start, pendingTap: tap, backgroundAgent: background };
  };
  const runHooks = async (input) => {
    const projectDir = env.CLAUDE_PROJECT_DIR || process.cwd();
    const asHook = { trigger: input.trigger, session_id: String(input.session_id || ""), transcript_path: String(input.transcript_path || "") };
    const guard = async (fn) => {
      try {
        return await fn() ?? "";
      } catch {
        return "";
      }
    };
    const msgs = await Promise.all([
      // A distiller child must never extract (recursion sentinel, pre-compact-extract.ts main()).
      guard(() => env.CCV3_DISTILL_CHILD ? "" : runPreCompactExtract(asHook, projectDir).systemMessage),
      guard(() => runPreCompactContinuity(asHook, projectDir).systemMessage),
      guard(async () => (await runPreCompactBreakpoint(input, {
        home,
        now: () => /* @__PURE__ */ new Date(),
        runner: spawnLaneCli(laneCli),
        branchOf
      })).systemMessage),
      guard(async () => (await runPreCompactLaneNote(input, {
        runner: spawnLaneCli(laneCli),
        now: () => /* @__PURE__ */ new Date(),
        laneCli,
        stateFile: path9.join(home, ".claude", "state", "pre-compact-lane-note.json")
      })).systemMessage)
    ]);
    return msgs.filter(Boolean);
  };
  const logRow = (row) => {
    const file = state("precompact-guard", "blocks.jsonl");
    fs11.mkdirSync(path9.dirname(file), { recursive: true });
    try {
      if (fs11.statSync(file).size > 1024 * 1024) fs11.renameSync(file, `${file}.1`);
    } catch {
    }
    fs11.appendFileSync(file, `${JSON.stringify(row)}
`);
  };
  return {
    env,
    now: () => Date.now(),
    readContextTokens: (file) => {
      const text = tailOf(file);
      return text === null ? null : contextTokensOf(text);
    },
    readSafety,
    runHooks,
    logRow,
    handoffGate: async (input) => handoffGate(input, { home, env, tail: tailOf(input.transcript_path) }),
    handoffClear: (input) => handoffClear(input, home)
  };
}
async function readStdin5() {
  return new Promise((resolve4) => {
    let data = "";
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (c) => data += c);
    process.stdin.on("end", () => resolve4(data));
  });
}
async function main5() {
  let result;
  try {
    const raw = await readStdin5();
    const input = raw.trim() ? JSON.parse(raw) : {};
    const home = process.env.CCV3_USER_HOME || os4.homedir();
    result = await runDispatcher(input, realDeps(home, process.env));
  } catch {
    result = { exitCode: 0, stdout: `${JSON.stringify({ continue: true, systemMessage: "[PreCompact] dispatcher error: allowed" })}
`, stderr: "" };
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
if ((process.argv[1] || "").includes("pre-compact-dispatcher")) {
  main5().catch(() => {
    process.exitCode = 0;
  });
}
export {
  CEILING_FRACTION,
  allowLine,
  runDispatcher,
  windowOf
};
