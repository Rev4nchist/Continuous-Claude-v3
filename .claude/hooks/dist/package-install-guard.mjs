#!/usr/bin/env node
import{createRequire as __hookCreateRequire}from'module';const require=__hookCreateRequire(import.meta.url);

// src/lib/trace-boot.ts
import fs from "fs";
import { homedir as homedir2 } from "os";
import { basename, join as join2, resolve, sep } from "path";
import { syncBuiltinESMExports } from "module";

// src/shared/guard-log.ts
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, statSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
var COMMAND_HEAD_CHARS = 80;
var REASON_CHARS = 200;
var PATH_CHARS = 300;
var TARGET_FIELD = {
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  Agent: "subagent_type",
  Task: "subagent_type",
  Skill: "skill"
};
function guardLogPath(env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir();
  return env.CCV3_GUARD_DECISIONS_LOG || join(home, ".claude", "logs", "guard-decisions.jsonl");
}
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
function commandHead(command) {
  return maskSecrets(boundedForMask(command)).replace(/\s+/g, " ").trim().slice(0, COMMAND_HEAD_CHARS);
}
function shouldWrite(env) {
  return !!env.CCV3_GUARD_DECISIONS_LOG || !Object.hasOwn(env, "VITEST");
}
function guardSource(env) {
  const named = env.CCV3_GUARD_SOURCE;
  if (named === "test" || named === "probe") return named;
  if (Object.hasOwn(env, "VITEST")) return "test";
  return env.CCV3_GUARD_DECISIONS_LOG ? "probe" : "live";
}
function pathText(value, max = PATH_CHARS) {
  return typeof value === "string" && value ? value.slice(0, max) : void 0;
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
  const shielded = boundedForMask(value).replace(UUID_SEGMENT, (_m, sep2, uuid) => {
    kept.push(uuid);
    return `${sep2}${MARK_OPEN}${kept.length - 1}${MARK_CLOSE}`;
  });
  const masked = PATH_MASKS.reduce((acc, [re, to]) => acc.replace(re, to), shielded);
  return masked.replace(UUID_MARK, (m, i) => kept[Number(i)] ?? m).slice(0, max);
}
function targetOf(input, tool) {
  const explicit = maskedPath(input?.target);
  if (explicit) return explicit;
  const field = Object.hasOwn(TARGET_FIELD, tool) ? TARGET_FIELD[tool] : void 0;
  const toolInput = input?.tool_input;
  if (!field || typeof toolInput !== "object" || toolInput === null) return void 0;
  const raw = toolInput[field];
  return field === "file_path" ? maskedPath(raw) : pathText(raw);
}
function logGuardDecision(hook, input, decision, reason, opts = {}) {
  const env = opts.env ?? process.env;
  try {
    if (!shouldWrite(env)) return;
    const agent = input?.agent_id || env.CLAUDE_AGENT_ID || void 0;
    const tool = input?.tool_name || input?.tool || "";
    const entry = {
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      hook,
      tool,
      decision,
      reason: maskSecrets(boundedForMask(String(reason))).replace(/\s+/g, " ").trim().slice(0, REASON_CHARS),
      session_id: input?.session_id || "",
      agent: !!agent,
      source: guardSource(env)
    };
    if (agent) entry.agent_id = agent;
    const toolUseId = pathText(input?.tool_use_id, 80);
    if (toolUseId) entry.tool_use_id = toolUseId;
    const cwd = maskedPath(input?.cwd);
    if (cwd) entry.cwd = cwd;
    const mode = pathText(input?.permission_mode, 40);
    if (mode) entry.permission_mode = mode;
    const target = targetOf(input, tool);
    if (target) entry.target = target;
    if (typeof opts.command === "string" && opts.command) entry.command = commandHead(opts.command);
    const path = guardLogPath(env);
    mkdirSync(dirname(path), { recursive: true, mode: 448 });
    appendFileSync(path, JSON.stringify(entry) + "\n", { mode: 384 });
  } catch {
  }
}
var ERROR_FIELD_CHARS = 200;
function oneLine(text) {
  return maskSecrets(boundedForMask(text)).replace(/\s+/g, " ").trim().slice(0, ERROR_FIELD_CHARS);
}
function errorMessage(err) {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : safeJson(err);
  return oneLine(String(raw).split(/\r?\n/)[0]);
}
function safeJson(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
function firstFrame(err) {
  const stack = err instanceof Error ? err.stack : void 0;
  const frame = typeof stack === "string" ? stack.split(/\r?\n/).find((l) => /^\s*at\s/.test(l)) : void 0;
  return frame ? oneLine(frame) : "";
}
function logGuardError(hook, err, opts = {}) {
  try {
    const env = opts.env ?? process.env;
    if (!shouldWrite(env)) return;
    const entry = { ts: (/* @__PURE__ */ new Date()).toISOString(), hook, kind: "error", message: errorMessage(err), stack: firstFrame(err), source: guardSource(env) };
    const path = guardLogPath(env);
    mkdirSync(dirname(path), { recursive: true, mode: 448 });
    appendFileSync(path, JSON.stringify(entry) + "\n", { mode: 384 });
  } catch {
  }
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
    text = read(env.CCV3_HOOK_TRACE_MODE_FILE || join2(homedir2(), ".claude", "state", "hook-trace-mode"));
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
    return caseKey(realPath(script)).startsWith(caseKey(realPath(join2(home, ".claude", "hooks", "dist"))) + sep);
  } catch {
    return false;
  }
}
function traceSource(env, script = process.argv[1], home = homedir2()) {
  const g = guardSource(env);
  if (g !== "live") return g;
  if (env.CCV3_HOOK_TRACE_DIR) return "probe";
  return underLiveDist(script, home) ? "live" : "probe";
}
var traceDir = (env) => env.CCV3_HOOK_TRACE_DIR || join2(homedir2(), ".claude", "cache");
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
        fs.unlinkSync(join2(dir, f));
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
function appendTraceRow(row2, opts = {}) {
  try {
    const dir = opts.dir ?? traceDir(process.env);
    const day = row2.ts.slice(0, 10);
    const file = join2(dir, `hook-trace-${day}.jsonl`);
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
      bumpDropped(join2(dir, `hook-trace-${day}.dropped`));
      return "dropped";
    }
    fs.appendFileSync(file, `${JSON.stringify(row2)}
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
        const row2 = buildRow({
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
        appendTraceRow(row2, { dir: traceDir(env) });
      } catch {
      }
    });
  } catch {
  }
}
if (!Object.hasOwn(process.env, "VITEST")) bootTrace(process.env, "__CCV3_HOOK_TRACE_BOOT_V1__");

// src/package-install-guard.ts
import { closeSync as closeSync2, existsSync, openSync as openSync2, readFileSync, readSync as readSync2, statSync as statSync2 } from "fs";
import { homedir as homedir3 } from "os";
import { dirname as dirname2, join as join3, resolve as resolve2 } from "path";
import https from "https";

// src/shared/output.ts
function outputContinue() {
  console.log(JSON.stringify({ result: "continue" }));
}
function outputDeny(reason, decision = "deny") {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision,
      permissionDecisionReason: reason
    }
  }));
}

// src/shared/eas-command.ts
var DOTENV_FLAGS = ["-e", "-v", "-c"];
var LAUNCHERS = {
  command: { values: /* @__PURE__ */ new Set() },
  env: { values: /* @__PURE__ */ new Set(["-u", "-C", "--unset", "--chdir"]) },
  timeout: { values: /* @__PURE__ */ new Set(["-k", "-s", "--kill-after", "--signal"]), args: 1 },
  xargs: { values: /* @__PURE__ */ new Set(["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s"]) },
  nice: { values: /* @__PURE__ */ new Set(["-n"]) },
  sudo: { values: /* @__PURE__ */ new Set(["-u", "-g", "-p", "-C", "-h"]) },
  "env-cmd": { values: /* @__PURE__ */ new Set(["-f", "-e"]) },
  exec: { values: /* @__PURE__ */ new Set(["-a"]) },
  stdbuf: { values: /* @__PURE__ */ new Set(["-i", "-o", "-e"]) },
  wsl: { values: /* @__PURE__ */ new Set(["-d", "-u", "--cd", "--distribution", "--user"]) },
  dotenv: { values: new Set(DOTENV_FLAGS) },
  "dotenv-cli": { values: new Set(DOTENV_FLAGS) }
};

// src/shared/doc-heredoc.ts
var PATH = String.raw`(?<path>[\w./\\:~-]+\.(?:md|txt))`;
var DELIM = String.raw`(?<dash>-?)(?<q>['"])(?<d>[A-Za-z_]\w*)\k<q>`;
var HEAD_FILE_FIRST = new RegExp(String.raw`^[ \t]*cat[ \t]+>>?[ \t]*${PATH}[ \t]*<<${DELIM}[ \t]*$`);
var HEAD_MARKER_FIRST = new RegExp(String.raw`^[ \t]*cat[ \t]*<<${DELIM}[ \t]*>>?[ \t]*${PATH}[ \t]*$`);

// src/shared/destructive-classifier.ts
var abbrev = (word2, min) => word2.slice(0, min) + [...word2.slice(min)].reduceRight((rest, c) => `(?:${c}${rest})?`, "");
var gitFlag = (sub, flags) => new RegExp(String.raw`\bgit\s+${sub}\b[^;&|\n]*\s(?:${flags})`, "i");
var CHECKOUT_SWITCH_OPTIONS = String.raw`(?:track|no-track|detach|orphan)`;
var DESTRUCTIVE_PATTERNS = [
  // filesystem — recursive deletion only (single-file `rm -f x` is allowed).
  // The flag may sit ANYWHERE after rm (`rm -f -r x`, `rm build -rf`, F04). It must be a SHORT
  // cluster containing r/R (-r, -rf, -fr) OR the long --recursive — NOT any long flag that
  // merely contains the letter r (round-2 FP fix: `rm --force` / `--verbose` /
  // `--interactive` are single-file deletes and must stay allowed). `(?<![-\w])` keeps
  // `docker run --rm -it` out; `(?=\s)` keeps `$(echo rm) -rf` an accepted gap. One bounded scan:
  // the old `(?:\s+-{1,2}[^\s]+)*` split `--a` two ways and took 4 s on 28 repeats (F16).
  { name: "recursive rm", re: /(?<![-\w])rm(?=\s)[^;&|\n]*?\s(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/i },
  { name: "find -delete", re: /\bfind\b[^&|;]*-delete\b/i },
  { name: "find -exec(dir) rm", re: /\bfind\b[^&|;]*-exec(?:dir)?\s+rm\b/i },
  // bulk delete via xargs — e.g. `find … | xargs rm`. Catches the non-recursive
  // form too (plain `xargs rm`), which the recursive-rm pattern alone misses.
  { name: "xargs rm", re: /\bxargs\b[^|&;]*\brm\b/i },
  // rsync --delete removes dest files absent from source; with an empty/sparse source
  // it wipes the destination tree. Only the --delete* variants are gated.
  { name: "rsync --delete", re: /\brsync\b[^&|;]*--delete(-\w+)?\b/i },
  { name: "dd to/from device", re: /\bdd\s+[^&|;]*\b(if|of)=/i },
  { name: "mkfs", re: /\bmkfs(\.\w+)?\b/i },
  // shred/wipefs/blkdiscard are bare verbs — anchor to a command POSITION (start,
  // or after a separator) so the word as an ARGUMENT (`echo shred`, `grep -r shred .`)
  // does NOT false-trigger (round-2 FP fix).
  { name: "shred", re: /(?:^|[;&|(]|&&|\|\|)\s*(?:sudo\s+)?shred\b/i },
  { name: "wipefs (disk signature wipe)", re: /(?:^|[;&|(]|&&|\|\|)\s*(?:sudo\s+)?wipefs\b/i },
  { name: "blkdiscard (device discard)", re: /(?:^|[;&|(]|&&|\|\|)\s*(?:sudo\s+)?blkdiscard\b/i },
  { name: "truncate to zero", re: /\btruncate\s+-s\s*0\b/i },
  { name: "write to block device", re: /(?:>|of=)\s*\/dev\/(sd|nvme|disk|hd)/i },
  // Windows cmd recursive/force delete (also reached via the `cmd /c …` wrapper).
  // rmdir /s is the Windows recursive form; POSIX `rmdir foo` (empty-dir only) has
  // no /s and stays allowed.
  { name: "rd/rmdir /s (recursive)", re: /\b(?:rd|rmdir)\b[^&|;]*\s\/s\b/i },
  { name: "del /f|/s (force/recursive)", re: /\bdel\b[^&|;]*\s\/[fs]\b/i },
  // git — history rewrite / working-tree or remote destruction
  // --hard anywhere after reset (`git reset HEAD~3 --hard`, `git reset -q --hard`, F05).
  // Abbreviations count (`--har`, R4).
  { name: "git reset --hard", re: gitFlag("reset", String.raw`--${abbrev("hard", 1)}\b`) },
  // Force push: --force, a short cluster with f (-f, -uf, -fu), or a +refspec (`origin +main`, F05).
  // `--for` and longer (R4): --follow-tags shares `--fo`. --force-with-lease matches at the `-` boundary.
  { name: "git push --force", re: new RegExp(String.raw`\bgit\s+push\b[^&|;]*(?:--${abbrev("force", 3)}\b|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s\+\S)`, "i") },
  { name: "git push --delete", re: /\bgit\s+push\b[^&|;]*(--delete|\s-d\b)/i },
  { name: "git push --mirror", re: /\bgit\s+push\b[^&|;]*--mirror\b/i },
  // colon-refspec remote delete: `git push origin :branch`. The leading SPACE before
  // the colon distinguishes it from `src:dst` (a normal push to a remote branch).
  { name: "git push :refspec delete", re: /\bgit\s+push\b[^&|;]*\s:[^\s]/i },
  // One bounded scan (F16: the old `(?:\s+-{1,2}[^\s]+)*` backtracked exponentially on `--a` runs).
  // `--f` and longer (R4): --force is the only clean option that starts with f.
  { name: "git clean -f", re: gitFlag("clean", String.raw`--${abbrev("force", 1)}\b|-[a-zA-Z]*f`) },
  // Anywhere after checkout (`git checkout main -- src`, F05): a bare `--`; a path that starts with `.`
  // (`.`, `./src`, `../x`: a ref name cannot start with a dot, R3); -f; and ANY long option outside the
  // branch-switch set (B2: --no-overlay, --quiet, --merge, --conflict=x restore files). This covers every
  // abbreviation too (R4: `--forc`, `--theirs`, `--pathspec-from-file`). An abbreviated switch (`--det`) asks.
  { name: "git checkout discard", re: gitFlag("checkout", String.raw`--(?=\s|$)|\.|-[a-zA-Z]*f[a-zA-Z]*\b|--(?!${CHECKOUT_SWITCH_OPTIONS}(?=[\s=]|$))\w`) },
  // git restore discarding the WORKTREE (parity with `git checkout .`/`--`). `--staged`-only
  // (reversible unstage) and single-file `git restore file` are NOT gated (accepted).
  { name: "git restore discard", re: /\bgit\s+restore\b[^&|;]*(--worktree\b|\s\.(?:\s|$))/i },
  { name: "git switch --discard-changes", re: /\bgit\s+switch\b[^&|;]*--discard-changes\b/i },
  // case-SENSITIVE on the force letter so `git branch -d` (lowercase, merged-only,
  // safe) is NOT flagged — only `-D` / `-fD` / `--delete --force` (round-2 FP fix).
  { name: "git branch -D", re: /\bgit\s+branch\s+(-D\b|--delete\s+--force|--force\s+--delete|-[a-zA-Z]*D[a-zA-Z]*\s)/ },
  // `git branch -f main abc123` moves a branch and drops the commits it pointed at (F05).
  // `--forc` and longer (R4): --format shares `--for`.
  { name: "git branch -f (force move)", re: gitFlag("branch", String.raw`(?:-[a-zA-Z]*f[a-zA-Z]*|--${abbrev("force", 4)})\b`) },
  // `git checkout -B x main` and `git switch -C x main` reset an existing branch the same way (CR 299).
  // Case-SENSITIVE on the letter: lowercase -b / -c only create a new branch and stay allowed.
  { name: "git checkout -B / switch -C (force reset a branch)", re: /\bgit\s+(?:checkout\b[^;&|\n]*\s-[a-zA-Z]*B[a-zA-Z]*\b|switch\b[^;&|\n]*\s(?:-[a-zA-Z]*C[a-zA-Z]*\b|--force-c(?:r(?:e(?:a(?:t(?:e)?)?)?)?)?\b))/ },
  { name: "git worktree remove --force", re: /\bgit\s+worktree\s+remove\b[^&|;]*(--force|\s-f\b)/i },
  { name: "git submodule deinit -f", re: /\bgit\s+submodule\s+deinit\b[^&|;]*(--force|\s-f\b)/i },
  // bare `git rebase` rewrites history, but the recovery subcommands UNDO / continue an
  // in-progress rebase and must not be gated (round-2 FP fix).
  { name: "git rebase", re: /\bgit\s+rebase\b(?!\s+(--abort|--continue|--skip|--quit|--edit-todo|--show-current-patch)\b)/i },
  { name: "git stash clear/drop", re: /\bgit\s+stash\s+(clear|drop)\b/i },
  // `git stash -u` / `--include-untracked` / `--all` sweeps UNTRACKED files out of the
  // working tree; they come back only if someone finds and pops that stash. On 2026-09-17
  // this emptied a pre-demo FourthBot artifacts folder (45 files), recovered only because the
  // stash survived. Plain `git stash` (tracked changes) and pop/apply/list stay allowed.
  { name: "git stash -u (sweeps untracked files)", re: /\bgit\s+stash\b(?!\s+(?:list|show|pop|apply|branch|drop|clear|create|store)\b)[^&|;]*\s(?:-u|--include-untracked|-a|--all)\b/i },
  { name: "git update-ref -d", re: /\bgit\s+update-ref\s+-d\b/i },
  { name: "git reflog expire", re: /\bgit\s+reflog\s+expire\b/i },
  { name: "git gc --prune", re: /\bgit\s+gc\b[^&|;]*--prune/i },
  { name: "git filter-branch/repo", re: /\bgit\s+filter-(branch|repo)\b/i },
  // docker — volume/image/system destruction
  { name: "docker prune", re: /\bdocker\s+(system|volume|network|container|image)\s+prune\b/i },
  { name: "docker volume rm", re: /\bdocker\s+volume\s+rm\b/i },
  { name: "docker force rm", re: /\bdocker\s+(rm|rmi)\s+[^&|;]*(--force|-f\b|-\w*f\b)/i },
  // `docker compose down -v` deletes the project's named volumes (F05).
  // `down` is a whole word (`-f down.yml` is a file, R5). The lookahead takes the FIRST down and the
  // backreference consumes it atomically, so a failed `-v` scan never retries a later down (two greedy
  // scans around down were cubic on `docker compose down` x500). A -v after any down is after the first.
  { name: "docker compose down --volumes", re: /\bdocker(?:-compose|\s+compose)\b(?=([^;&|\n]*?\sdown(?=\s|$)))\1[^;&|\n]*\s(?:-v|--volumes)\b/i }
];
var LEAD_ITEM = String.raw`(?:[A-Za-z_]\w*=\S*(?=\s|$)|\$\w+\s*=|\[\w+\]|\(|\{|\)|&|\.|sudo|time(?=\s|\()|nohup|call|(?:try|else|finally|do|ForEach-Object|ForEach|Where-Object|%)\s*\{|(?:if|elseif|foreach|while|switch)\s*\((?:[^()]|\([^()]*\))*\)\s*\{)`;
var SEG_START = String.raw`^\s*(?:${LEAD_ITEM}\s*)*`;
var HTTP_CLIENT = String.raw`(?:az(?:\.cmd|\.exe)?\s+rest|fab(?:\.exe)?\s+api|curl(?:\.exe)?|Invoke-RestMethod|Invoke-WebRequest|Invoke-AzRestMethod|irm|iwr)\b`;
var methodIs = (verbs) => String.raw`(?=.*(?:(?:--method|--request|-(?:Custom)?Meth\w*)[\s=:]+["']?(?:${verbs})\b|\s-[Xm]\s*["']?(?:${verbs})\b))`;
var CAPACITY_RESOURCE = String.raw`.*(?:Microsoft\.(?:Fabric|PowerBIDedicated)/|management\.azure\.com(?:(?!management\.azure\.com)\S)*/)capacities/[^/\s"'?#]+/?(?:[?#"'\s]|$)`;
var TOKCH = String.raw`[^\s"';&|(){}=,\x60<>]`;
var PROG = String.raw`(?:"[^"\n]*[\\/]|'[^'\n]*[\\/]|(?<!${TOKCH})${TOKCH}*[\\/])?`;
var SCRIPT_PATH = String.raw`(?:"[^"\n]*[\\/]|'[^'\n]*[\\/]|["']|(?<!${TOKCH})${TOKCH}*[\\/])?`;
var WRAPPER_LAUNCH = String.raw`(?:(?:pwsh|powershell)(?:\.exe)?["']?\s+(?:[^\s"']+\s+){0,10}|[&.]\s*|\.[\\/])`;
var WRAPPER_NAME = String.raw`scheduled-worktree-reaper(?:\.ps1)?["']?(?=\s|$)`;
var BARE_PATH = String.raw`(?:"[^"\n]*[\\/]|'[^'\n]*[\\/]|(?<!${TOKCH})${TOKCH}*[\\/])`;
var BARE_NAME = String.raw`scheduled-worktree-reaper(?:\.ps1)?["']?(?=\s*(?:$|[)}\]])|\s+-)`;
var row = (name, head, tail = "", flags = "i", need = "", reHead = head) => ({ name, head, tail, flags, need, reHead, re: new RegExp(SEG_START + reHead + tail, flags) });
var SEGMENT_PATTERNS = [
  row("Fabric capacity suspend/resume/resize/delete", String.raw`az(?:\.cmd|\.exe)?\s+fabric\s+capacity\s+(?:suspend|resume|update|delete)\b`, "", "i", "capacity"),
  row("Az.Fabric capacity cmdlet (suspend/resume/update/remove)", String.raw`(?:Suspend|Resume|Update|Remove)-AzFabricCapacity\b`, "", "i", "azfabriccapacity"),
  // az resource on a capacity: delete, update (--set sku...), create (PUT), invoke-action suspend|resume.
  row(
    "az resource change of a Fabric capacity",
    String.raw`az(?:\.cmd|\.exe)?\s+resource\s+(?:delete|update|create|invoke-action)\b`,
    String.raw`.*Microsoft\.(?:Fabric|PowerBIDedicated)/capacities`,
    "i",
    "capacities"
  ),
  // Fabric CLI verbs that act on a capacity path (.capacities/<name>.Capacity). Case-sensitive on purpose.
  row(
    "Fabric CLI capacity stop/start/set/rm/create",
    String.raw`fab(?:\.exe)?\s+(?:stop|start|set|rm|create)\b`,
    String.raw`.*(?:\.capacities[\\/]|\.Capacity(?:["'\s]|$))`,
    "",
    "capacit"
  ),
  row("Fabric capacity suspend/resume via REST", HTTP_CLIENT, String.raw`.*/capacities/[^/\s"'?#]+/(?:suspend|resume)\b`, "i", "capacities"),
  // ARM PATCH, PUT or DELETE on the capacity resource itself changes its SKU or removes it. GET and subpaths stay allowed.
  row("Fabric capacity SKU change or delete via REST (PATCH/PUT/DELETE)", HTTP_CLIENT, methodIs("patch|put|delete") + CAPACITY_RESOURCE, "i", "capacities"),
  // PUT .../dataAccessRoles replaces EVERY OneLake role (DefaultReader too). A named role
  // (.../dataAccessRoles/<name>) and POST are not the bulk replace.
  row("OneLake bulk PUT dataAccessRoles (replaces ALL roles)", HTTP_CLIENT, methodIs("put") + String.raw`.*/dataAccessRoles/?(?:[?#"'\s]|$)`, "i", "dataaccessroles"),
  // Card reaper-apply-guard: the worktree reaper removes worktree folders, and only `--apply` makes it remove. A model never runs it applied, and never starts
  // the task that adds `--apply` itself when the MODE file says apply. The script path and the task name are usually QUOTED, so these rows live here (quotes kept),
  // not in DESTRUCTIVE_PATTERNS. Each row starts at a command position (SEG_START), so a message or a grep that only names the words never matches.
  // Not covered, named in the PR: the MODE file edited to apply, launchers (timeout, env, nice, npx node, pnpm exec), Start-Process -ArgumentList, globs and variables, a path
  // built at run time, schtasks /create or /change, the COM scheduler Run, a spawn from `node -e` or a script, a node option that takes a value word, and
  // `Get-ScheduledTask ... | Start-ScheduledTask` (the name and the verb stand in two pipeline segments).
  // Every scan is linear: an unquoted path starts at a word start and holds no blank or separator (TOKCH), a quoted path ends at its next quote, node options are at most
  // six words that start with a dash, and each tail stops at a separator (`[^;&|\n]*`), so a padded line costs one scan per row and the whole-line view never crosses a `;` or `&&`.
  row(
    "worktree reaper run with --apply (removes worktree folders)",
    String.raw`${PROG}node(?:\.exe)?["']?\s+(?:-[^\s"']*\s+){0,6}${SCRIPT_PATH}reap-worktrees(?:\.mjs)?["']?(?=\s|$)`,
    String.raw`[^;&|\n]*\s["']?--apply["']?(?=[\s)}\]]|$)`,
    "i",
    "reap-worktrees"
  ),
  row(
    "schtasks /run of the worktree reaper task",
    String.raw`${PROG}schtasks(?:\.exe)?["']?(?=\s)`,
    String.raw`(?=[^;&|\n]*\s(?:/{1,2}|-)run(?:["'\s]|$))(?=[^;&|\n]*CCv3-Worktree-Reaper(?![\w-]))`,
    "i",
    "schtasks"
  ),
  row(
    "Start-ScheduledTask of the worktree reaper task",
    String.raw`${PROG}Start-ScheduledTask(?![\w-])`,
    String.raw`(?=[^;&|\n]*CCv3-Worktree-Reaper(?![\w-]))`,
    "i",
    "start-scheduledtask"
  ),
  // The task runs this wrapper, which adds --apply itself when the MODE file says apply (and a MODE-file env override can force it): a model-run of the script asks too.
  row(
    "worktree reaper task wrapper run (adds --apply when MODE says apply)",
    // The launcher is part of the head (pwsh or powershell with up to ten words, the call operator `&`, the dot operator `.`, or a `./` start), because the raw-text
    // backstop finds a head anywhere in a line: a bare path (`cat <path>`, `git diff -- <path>`, `Get-Content <path>`) is a read, not a run, and must stay allowed.
    // The parser path (`reHead`) has the command position and also takes the bare path: PowerShell runs `C:\x\scheduled-worktree-reaper.ps1` and `.claude\scripts\...` as typed.
    String.raw`${WRAPPER_LAUNCH}${SCRIPT_PATH}${WRAPPER_NAME}`,
    "",
    "i",
    "scheduled-worktree-reaper",
    String.raw`(?:${WRAPPER_LAUNCH}${SCRIPT_PATH}${WRAPPER_NAME}|${BARE_PATH}${BARE_NAME})`
  )
];
var BACKSTOP = SEGMENT_PATTERNS.map((p) => ({
  name: p.name,
  need: p.need,
  find: new RegExp(String.raw`(?<![\w.-])(?:${p.head})`, p.flags),
  whole: new RegExp(String.raw`^(?:${p.head})${p.tail}`, p.flags)
}));
var PS_QUOTED = /`.|"(?:[^"`]|`.)*"|'(?:[^']|'')*'/g;
var BASH_QUOTED = /\\.|"(?:[^"\\]|\\.)*"|'[^']*'/g;
var ESCAPE_CHARS = "\\`";
function stripQuotedStrings(command, tool = "Bash") {
  return command.replace(tool === "PowerShell" ? PS_QUOTED : BASH_QUOTED, (m) => ESCAPE_CHARS.includes(m[0]) ? m : m[0] + m[0]);
}
function parseExecutable(command) {
  const segments = [];
  const substitutions = [];
  let seg = "";
  let inSingle = false;
  let inDouble = false;
  const n = command.length;
  let i = 0;
  const pushSeg = () => {
    const t = seg.trim();
    if (t) segments.push(t);
    seg = "";
  };
  while (i < n) {
    const c = command[i];
    const next = command[i + 1];
    if (inSingle) {
      seg += c;
      if (c === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      if (c === "\\" && next !== void 0) {
        seg += c + next;
        i += 2;
        continue;
      }
      if (c === '"') {
        inDouble = false;
        seg += c;
        i++;
        continue;
      }
      if (c === "$" && next === "(") {
        const { inner, end } = readBalanced(command, i + 2, "(", ")");
        substitutions.push(inner);
        seg += command.slice(i, end);
        i = end;
        continue;
      }
      if (c === "`") {
        const { inner, end } = readBacktick(command, i + 1);
        substitutions.push(inner);
        seg += command.slice(i, end);
        i = end;
        continue;
      }
      seg += c;
      i++;
      continue;
    }
    if (c === "\\" && next !== void 0) {
      seg += c + next;
      i += 2;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      seg += c;
      i++;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      seg += c;
      i++;
      continue;
    }
    if (c === "$" && next === "(") {
      const { inner, end } = readBalanced(command, i + 2, "(", ")");
      substitutions.push(inner);
      seg += command.slice(i, end);
      i = end;
      continue;
    }
    if (c === "`") {
      const { inner, end } = readBacktick(command, i + 1);
      substitutions.push(inner);
      seg += command.slice(i, end);
      i = end;
      continue;
    }
    if (c === ";" || c === "\n") {
      pushSeg();
      i++;
      continue;
    }
    if (c === "&" && next === "&" || c === "|" && next === "|") {
      pushSeg();
      i += 2;
      continue;
    }
    if (c === "&" && next === ">") {
      seg += i > 0 && !/\s/.test(command[i - 1]) ? " &" : "&";
      i++;
      continue;
    }
    if (c === "|" || c === "&") {
      pushSeg();
      i++;
      continue;
    }
    seg += c;
    i++;
  }
  pushSeg();
  return { segments, substitutions };
}
function readBalanced(s, start, open, close) {
  let depth = 1;
  let i = start;
  let inS = false;
  let inD = false;
  while (i < s.length) {
    const c = s[i];
    if (inS) {
      if (c === "'") inS = false;
      i++;
      continue;
    }
    if (inD) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === '"') inD = false;
      i++;
      continue;
    }
    if (c === "'") {
      inS = true;
      i++;
      continue;
    }
    if (c === '"') {
      inD = true;
      i++;
      continue;
    }
    if (c === "$" && s[i + 1] === open) {
      depth++;
      i += 2;
      continue;
    }
    if (c === open) {
      depth++;
      i++;
      continue;
    }
    if (c === close) {
      depth--;
      if (depth === 0) return { inner: s.slice(start, i), end: i + 1 };
      i++;
      continue;
    }
    i++;
  }
  return { inner: s.slice(start), end: s.length };
}
function readBacktick(s, start) {
  let i = start;
  while (i < s.length) {
    if (s[i] === "\\") {
      i += 2;
      continue;
    }
    if (s[i] === "`") return { inner: s.slice(start, i), end: i + 1 };
    i++;
  }
  return { inner: s.slice(start), end: s.length };
}
var PATH_PREFIX = String.raw`(?:\S*[\\/])?`;
var LAUNCHER_PATH = String.raw`(?:[^\s=]*[\\/])?`;
var valueFlags = (letters) => String.raw`(?:\s+-[${letters}]\s+(?!-)\S+|\s+-(?![${letters}](?:\s|$))\S+)*`;
var SIMPLE_FLAGS = String.raw`(?:\s+-[^\s=\\/]*)*`;
var LAUNCHER = String.raw`(?:${LAUNCHER_PATH}(?:sudo${valueFlags("ug")}|env${valueFlags("u")}|nohup${SIMPLE_FLAGS}|time${SIMPLE_FLAGS}|exec|command|nice(?:\s+-\S+)*|wsl(?:\s+-\S+)*|xargs(?:\s+-\S+)*|timeout(?:\s+-\S+)*\s+(?!-)\S+)\s+|[^\s=]+=\S+\s+)*`;
var OPTION_AREA = String.raw`(?:[^'"]|"[^"]*"|'[^']*')*?`;
var PAYLOAD = String.raw`\s*(?:("(?:[^"\\]|\\[\s\S])*"|'[^']*')(?=\s|$)(?:\s([\s\S]*))?|(\S[\s\S]*))$`;
var wrapper = (interp, flag) => new RegExp(`^${LAUNCHER}${PATH_PREFIX}${interp}\\b${OPTION_AREA}${flag}${PAYLOAD}`, "i");
var POSIX_EXEC_FLAG = String.raw`\s-[a-z]{0,5}c[a-z]{0,5}\b`;
var PWSH_EXEC_FLAG = String.raw`\s-(?:c(?:o(?:m(?:m(?:a(?:n(?:d(?:withargs)?)?)?)?)?)?)?|cwa)\b`;
var WRAPPER_RES = [
  { shell: "posix", re: wrapper("(?:bash|sh|zsh|dash|ksh|ash)(?:\\.exe)?", POSIX_EXEC_FLAG) },
  { shell: "powershell", re: wrapper("(?:powershell|pwsh)(?:\\.exe)?", PWSH_EXEC_FLAG) },
  { shell: "cmd", re: wrapper("cmd(?:\\.exe)?", String.raw`\s\/[ck]\b`) },
  { shell: "eval", re: new RegExp(`^${LAUNCHER}eval(?=\\s)${PAYLOAD}`, "i") }
];
function unwrapPayload(raw) {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/\\(["`$\\])/g, "$1");
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
  return s;
}
var dropQuotes = (s) => s.replace(/["']/g, "");
function unquoteWords(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      out += s.slice(i + 1, close < 0 ? s.length : close);
      i = close < 0 ? s.length : close + 1;
    } else if (c === '"') {
      let k = i + 1;
      for (; k < s.length && s[k] !== '"'; k += 1) {
        if (s[k] === "\\" && k + 1 < s.length && '"\\$`'.includes(s[k + 1])) k += 1;
        out += s[k];
      }
      i = k + 1;
    } else if (c === "$" && s[i + 1] === "'") {
      let k = i + 2;
      while (k < s.length && s[k] !== "'") k += s[k] === "\\" ? 2 : 1;
      out += decodeAnsiC(s.slice(i + 2, k)) ?? s.slice(i + 2, k);
      i = k + 1;
    } else if (c === "\\" && i + 1 < s.length) {
      out += s[i + 1];
      i += 2;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}
function matchWrapper(segment, tool = "Bash") {
  const seg = stripRedirects(segment, tool);
  for (const { shell, re } of WRAPPER_RES) {
    const m = seg.match(re);
    if (!m || !(m[1] || m[3])) continue;
    if (!m[1]) {
      const dequote = shell === "posix" || shell === "eval" || /^["']/.test(m[3]);
      const alt = (shell === "posix" || shell === "eval") && /\\/.test(m[3]) ? unquoteWords(m[3]) : void 0;
      return { payload: dequote ? dropQuotes(m[3]) : unwrapPayload(m[3]), shell, alt };
    }
    if (!m[2]?.trim()) return { payload: unwrapPayload(m[1]), shell };
    const join4 = shell === "posix" ? " ; " : " ";
    return { payload: unwrapPayload(m[1]) + join4 + dropQuotes(m[2]), shell };
  }
  return null;
}
function taggedWrapperPayloads(segments) {
  return segments.map((s) => matchWrapper(s)).filter((w) => w !== null);
}
function wrapperPayloadsFromSegments(segments) {
  return taggedWrapperPayloads(segments).map((w) => w.payload);
}
var WRAPPER_VAL = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'-]\S*)`;
var WRAPPER_OPT = String.raw`-[A-Za-z]\S*(?:\s+(?!push\b)${WRAPPER_VAL})?`;
var WRAPPER_FORCE_PUSH = new RegExp(
  String.raw`git-(?:safe|for)\.ps1["']?(?:\s+${WRAPPER_OPT})*\s+["']?push\b[^\n;&|]*?\s["']?(?:--(?:force|mirror|all|delete|prune)|-[A-Za-z]*[fd][A-Za-z]*(?=[\s"']|$)|[+:]\S)`,
  "i"
);
function bodySubstitutions(body, tool) {
  const out = [];
  const esc = tool === "PowerShell" ? "`" : "\\";
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === esc) {
      i += 2;
      continue;
    }
    if (c === "$" && body[i + 1] === "(") {
      const { inner, end } = readBalanced(body, i + 2, "(", ")");
      out.push(inner);
      i = end;
      continue;
    }
    if (c === "`" && tool !== "PowerShell") {
      const { inner, end } = readBacktick(body, i + 1);
      out.push(inner);
      i = end;
      continue;
    }
    i++;
  }
  return out;
}
function bashQuoteAfter(line, open) {
  let state = open;
  for (let i = 0; i < line.length && state !== "stuck"; i += 1) {
    const c = line[i];
    if (c === "\\" && state !== "'") {
      if (i + 1 >= line.length || line[i + 1] === "\r") {
        if (state === '"') state = "stuck";
      } else i += 1;
    } else if (c === state) state = "";
    else if (!state && (c === '"' || c === "'")) state = c;
  }
  return state;
}
function executableView(command, tool) {
  const out = [];
  let quote = "";
  let end = null;
  let expands = false;
  let body = [];
  const flush = () => {
    if (expands) for (const s of bodySubstitutions(body.join("\n"), tool)) out.push(`$(${s})`);
    end = null;
    body = [];
  };
  for (const line of command.split("\n")) {
    if (end) {
      if (end.test(line)) flush();
      else body.push(line);
      continue;
    }
    if (tool === "PowerShell") {
      const h = line.match(/^\s*\$\w+\s*=\s*@(['"])\s*$/);
      if (h) {
        end = new RegExp(`^\\s*${h[1]}@`);
        expands = h[1] === '"';
        continue;
      }
      out.push(line);
      continue;
    }
    out.push(line);
    const m = line.match(/^\s*(?:cat|tee)\b[^|;&<()]*<<-?\s*(['"]?)([A-Za-z_]\w*)\1\s*(?:>>?\s*[^\s()]+)?\s*$/);
    const open = m !== null && bashQuoteAfter(line.slice(0, line.indexOf("<<")), quote) !== "";
    quote = bashQuoteAfter(line, quote);
    if (m && !open) {
      end = new RegExp(`^\\s*${m[2]}\\s*$`);
      expands = m[1] === "";
    }
  }
  if (end) flush();
  return out.join("\n");
}
function normalizeEscapes(s, tool) {
  if (tool !== "PowerShell") return s.replace(/\\\r?\n/g, "");
  return s.replace(/`\r?\n/g, " ").replace(/`([A-Za-z0-9])/g, "$1").replace(/`./g, "").replace(/\\(\r?\n)/g, "\\ $1");
}
var ANSI_C_SIMPLE = { a: "\x07", b: "\b", e: "\x1B", E: "\x1B", f: "\f", n: "\n", r: "\r", t: "	", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
function decodeAnsiC(body) {
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = body[i + 1];
    if (n === void 0) return null;
    if (n in ANSI_C_SIMPLE) {
      out += ANSI_C_SIMPLE[n];
      i += 1;
      continue;
    }
    const hex = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8}))/.exec(body.slice(i + 1, i + 10));
    if (hex) {
      const code = parseInt(hex[1] ?? hex[2] ?? hex[3], 16);
      if (code === 0) return out;
      if (code > 1114111) return null;
      out += String.fromCodePoint(code);
      i += hex[0].length;
      continue;
    }
    const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1, i + 4));
    if (oct) {
      const code = parseInt(oct[0], 8) & 255;
      if (code === 0) return out;
      out += String.fromCharCode(code);
      i += oct[0].length;
      continue;
    }
    return null;
  }
  return out;
}
var SEGMENT_HINT = new RegExp(["fabric", "capacit", "dataAccessRoles", ...BACKSTOP.map((p) => p.need)].filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
var DB_CLI = /(?<![\w.-])(?:Invoke-)?(?:psql|mysql|mariadb|sqlite3|sqlcmd|neonctl)(?:\.exe)?(?![\w-])/i;
var DB_CLI_ALL = new RegExp(DB_CLI.source, "gi");
var INTERPRETERS = [
  { word: /(?<![\w.-])(?:bash|sh|zsh|dash|ksh|ash)(?:\.exe)?\b/i, flag: new RegExp(POSIX_EXEC_FLAG) },
  { word: /(?<![\w.-])(?:pwsh|powershell)(?:\.exe)?\b/i, flag: new RegExp(PWSH_EXEC_FLAG, "i") },
  { word: /(?<![\w.-])cmd(?:\.exe)?\b/i, flag: /\s\/[ck](?=\s|["']|$)/i }
];
var REDIR_OPS = String.raw`&>>?|<<<|>>|>\||>&|<&|<>|>(?!\()|(?<!<)<(?![<(])`;
var redirectRegex = (tool) => {
  const ps = tool === "PowerShell";
  const quoted = (ps ? PS_QUOTED : BASH_QUOTED).source;
  const plain = ps ? String.raw`(?:[^\s;&|<>()'"\x60$]|\$(?![({]))` : String.raw`(?:[^\s;&|<>()'"\\\x60$]|\$(?![({]))`;
  const fd = String.raw`(?:(?<![^\s;&|(])${ps ? String.raw`(?:\d+|\*)` : String.raw`(?:\d+|\{\w+\})`})?`;
  const subst = String.raw`\$\((?:[^()]|\([^()]*\)){0,300}\)|\$\{[^{}\s]*\}` + (ps ? "" : "|`[^`]{0,300}`");
  return new RegExp(`(${quoted})|${fd}(?:${REDIR_OPS})[ \\t]*(?=((?:${quoted}|${subst}|${plain})+))\\2(?![$\\x60(])`, "g");
};
var REDIRECT_RES = { Bash: redirectRegex("Bash"), PowerShell: redirectRegex("PowerShell") };
var heredocRegex = (tool) => {
  const quoted = (tool === "PowerShell" ? PS_QUOTED : BASH_QUOTED).source;
  return new RegExp(String.raw`(${quoted})|(?<!<)<<(?!<)-?[ \t]*(?:\\?\w+|${quoted})(?=[ \t]+[^\s;&|<>])`, "g");
};
var HEREDOC_RES = { Bash: heredocRegex("Bash"), PowerShell: heredocRegex("PowerShell") };
function stripRedirects(text, tool = "Bash") {
  const key = tool === "PowerShell" ? "PowerShell" : "Bash";
  const keepQuoted = (m, quoted) => quoted !== void 0 ? quoted : " ";
  return text.replace(REDIRECT_RES[key], keepQuoted).replace(HEREDOC_RES[key], keepQuoted);
}
var UNPARSED_REDIRECT_RE = new RegExp(
  String.raw`(${BASH_QUOTED.source})|[<>][ \t]*(?:[^\s;&|<>()'"\\\x60$]|\$(?![({]))*(?:\$[({]|\x60|[<>]\()`,
  "g"
);

// src/shared/unattended.ts
function isUnattended(input, env = process.env) {
  if (input.permission_mode === "bypassPermissions") return true;
  if (env.CLAUDE_AGENT_ID) return true;
  if (env.CI === "true" || env.CI === "1") return true;
  return false;
}
function overrideLocked(input, env = process.env) {
  if (typeof input.agent_id === "string" && input.agent_id !== "") return true;
  return isUnattended(input, env) || env.CLAUDE_CODE_SESSION_ATTENDED === "0";
}
var OVERRIDE_IGNORED_NOTE = "A typed SKIP_ override is ignored in an unattended or bypass run. Ask Dave to run it, or leave bypass mode.";

// src/shared/typosquat-detect.ts
var POPULAR_PYPI = [
  "requests",
  "flask",
  "django",
  "numpy",
  "pandas",
  "boto3",
  "urllib3",
  "setuptools",
  "cryptography",
  "pillow",
  "scikit-learn",
  "tensorflow",
  "torch",
  "pytorch",
  "beautifulsoup4",
  "sqlalchemy",
  "celery",
  "redis",
  "psycopg2",
  "fastapi",
  "pydantic",
  "httpx",
  "aiohttp",
  "paramiko",
  "colorama",
  "litellm",
  "pip",
  "wheel",
  "six",
  "pyyaml"
];
var POPULAR_NPM = [
  "express",
  "react",
  "lodash",
  "axios",
  "chalk",
  "commander",
  "webpack",
  "typescript",
  "eslint",
  "prettier",
  "next",
  "vue",
  "angular",
  "moment",
  "underscore",
  "debug",
  "uuid",
  "dotenv",
  "cors",
  "jsonwebtoken",
  "bcrypt",
  "mongoose",
  "socket.io",
  "tailwindcss",
  "vite",
  "esbuild",
  "zod",
  "prisma",
  "drizzle-orm",
  "turbo"
];
var LEGITIMATE_NEAR_MISSES_NPM = /* @__PURE__ */ new Set([
  "vitest",
  // Vite-team test runner (vitest-dev/vitest); 2 from "vite"
  "vite-node",
  // Vitest's node runner; 2+ from "vite" once hyphen counted, kept explicit
  "vitepress",
  // Vite-team docs generator
  "chai",
  // assertion library; 2 from "chalk"
  "ora",
  // spinner (sindresorhus); 2 from "cors"
  "uid",
  // tiny id generator; 1 from "uuid"
  "zx"
  // Google shell scripting; 2 from "zod"
]);
var LEGITIMATE_NEAR_MISSES_PYPI = /* @__PURE__ */ new Set([
  "sympy",
  // symbolic math; 2 from "numpy"
  "pipx",
  // PyPA tool; 1 from "pip"
  "httpie",
  // HTTP client; 2 from "httpx"
  "hiredis",
  // redis C parser binding; 2 from "redis"
  "torchx",
  // Meta's TorchX; 1 from "torch"
  "sh",
  // subprocess wrapper; 1 from "six"
  "mcp"
  // Model Context Protocol Python SDK (modelcontextprotocol/python-sdk); 2 from "pip"
]);
var KNOWN_PYPI_TYPOSQUATS = {
  // requests variants
  "requets": "requests",
  "reqeusts": "requests",
  "reequests": "requests",
  "request": "requests",
  "requsts": "requests",
  "reqests": "requests",
  // flask
  "flaask": "flask",
  "flasks": "flask",
  "flaskk": "flask",
  // django
  "djnago": "django",
  "djagno": "django",
  "dajngo": "django",
  // numpy
  "numppy": "numpy",
  "numby": "numpy",
  "nympy": "numpy",
  // pandas
  "pandaas": "pandas",
  "pandsa": "pandas",
  // boto3
  "bto3": "boto3",
  "boto33": "boto3",
  // urllib3
  "urlib3": "urllib3",
  "urrlib3": "urllib3",
  // cryptography
  "cryptograpy": "cryptography",
  "criptography": "cryptography",
  // pillow
  "pilow": "pillow",
  "pilllow": "pillow",
  // colorama
  "colourama": "colorama",
  "collorama": "colorama",
  "coloramma": "colorama",
  // litellm
  "litelm": "litellm",
  "litellmm": "litellm",
  "lite-llm": "litellm",
  "litellm-proxy": "litellm",
  // fastapi
  "fastapl": "fastapi",
  "fast-api": "fastapi",
  // pydantic
  "pydantiic": "pydantic",
  "pydantik": "pydantic",
  // setuptools
  "setuptool": "setuptools",
  "setuptoolss": "setuptools",
  // tensorflow
  "tenserflow": "tensorflow",
  "tensorfow": "tensorflow",
  // torch/pytorch
  "pytorchh": "pytorch",
  "py-torch": "pytorch",
  // sqlalchemy
  "sqlaclhemy": "sqlalchemy",
  "sqlalcemy": "sqlalchemy",
  // httpx
  "htppx": "httpx",
  "httppx": "httpx",
  // paramiko
  "parmaiko": "paramiko",
  "paramko": "paramiko"
};
var KNOWN_NPM_TYPOSQUATS = {
  // express
  "exprss": "express",
  "expres": "express",
  "expresss": "express",
  "exppress": "express",
  // react
  "reakt": "react",
  "reactt": "react",
  "raect": "react",
  // lodash
  "lodasj": "lodash",
  "loddash": "lodash",
  "lodahs": "lodash",
  "loadash": "lodash",
  // axios
  "axois": "axios",
  "axiso": "axios",
  "axioss": "axios",
  // chalk
  "challk": "chalk",
  "chalks": "chalk",
  // commander
  "comander": "commander",
  "commanderr": "commander",
  // webpack
  "webpck": "webpack",
  "wepback": "webpack",
  // typescript
  "typscript": "typescript",
  "tyepscript": "typescript",
  "typescrpt": "typescript",
  // eslint
  "esllint": "eslint",
  "elsint": "eslint",
  // next
  "nextt": "next",
  "nex": "next",
  // vue
  "veu": "vue",
  "vuee": "vue",
  // moment
  "momnet": "moment",
  "momet": "moment",
  // dotenv
  "dotnev": "dotenv",
  "dot-env": "dotenv",
  // jsonwebtoken
  "jsonwebtokn": "jsonwebtoken",
  "json-web-token": "jsonwebtoken",
  // tailwindcss
  "tailwindcs": "tailwindcss",
  "tailwincss": "tailwindcss",
  // vite
  "vitte": "vite",
  "viite": "vite",
  // esbuild
  "esbuld": "esbuild",
  "esbulid": "esbuild",
  // zod
  "zodd": "zod",
  "zodt": "zod"
};
function levenshteinDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 999;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        // deletion
        dp[i][j - 1] + 1,
        // insertion
        dp[i - 1][j - 1] + cost
        // substitution
      );
    }
  }
  return dp[m][n];
}
function checkTyposquat(packageName, ecosystem) {
  const name = packageName.toLowerCase();
  const popularList = ecosystem === "pypi" ? POPULAR_PYPI : POPULAR_NPM;
  if (popularList.includes(name)) {
    return { isTyposquat: false };
  }
  const legit = ecosystem === "pypi" ? LEGITIMATE_NEAR_MISSES_PYPI : LEGITIMATE_NEAR_MISSES_NPM;
  if (legit.has(name)) {
    return { isTyposquat: false };
  }
  const knownList = ecosystem === "pypi" ? KNOWN_PYPI_TYPOSQUATS : KNOWN_NPM_TYPOSQUATS;
  if (knownList[name]) {
    return {
      isTyposquat: true,
      similarTo: knownList[name],
      reason: `Known typosquat variant of "${knownList[name]}"`
    };
  }
  for (const popular of popularList) {
    const dist = levenshteinDistance(name, popular);
    if (dist > 0 && dist <= 2) {
      return {
        isTyposquat: true,
        similarTo: popular,
        reason: `Name is ${dist} edit(s) away from popular package "${popular}"`
      };
    }
  }
  return { isTyposquat: false };
}

// src/shared/shell-tools.ts
var BOTH = ["Bash", "PowerShell"];
var SHELL_TOOLS = /* @__PURE__ */ new Map([
  ["Bash", { field: "command", dialects: ["Bash"], failClosed: false }],
  ["PowerShell", { field: "command", dialects: ["PowerShell"], failClosed: false }],
  ["mcp__plugin_desktop-commander_desktop-commander__start_process", { field: "command", dialects: BOTH, failClosed: true }],
  ["mcp__plugin_desktop-commander_desktop-commander__interact_with_process", { field: "input", dialects: BOTH, failClosed: true }]
]);
function readShellCommand(input) {
  const tool = input.tool_name || input.tool;
  const spec = tool ? SHELL_TOOLS.get(tool) : void 0;
  if (!tool || !spec) return { kind: "not-shell" };
  const toolInput = input.tool_input;
  const text = toolInput && typeof toolInput === "object" ? toolInput[spec.field] : void 0;
  if (typeof text !== "string") {
    return spec.failClosed ? { kind: "unreadable", tool, field: spec.field } : { kind: "command", tool, text: "", dialects: spec.dialects };
  }
  return { kind: "command", tool, text, dialects: spec.dialects };
}
function mayRunUnderCmd(tool) {
  return !!tool && tool.startsWith("mcp__plugin_desktop-commander_");
}

// src/package-install-guard.ts
import { fileURLToPath } from "url";
var DIR = String.raw`(?:&\s*)?(?:"[^"]*[\\/]|'[^']*[\\/]|[^\s"']*[\\/])?`;
var PIP_OPTS = String.raw`(?:\s+(?:--(?:proxy|log|cache-dir|timeout|retries|cert|client-cert|exists-action|trusted-host|python|use-feature|keyring-provider)\s+(?!-[-\w]+(?:=\S+)?(?!\S))\S+|-[-\w]+(?:=\S+)?))*`;
var PY_OPTS = String.raw`(?:\s+(?:-[XW]\s*\S+|-[IuBEsSOqbdv]+|-\d(?:\.\d+)?))*`;
var UV_OPTS = String.raw`(?:\s+(?:--(?:directory|project|config-file|cache-dir|python|color|python-preference|allow-insecure-host|index-strategy)(?:=|\s+(?!-))\S+|(?:-[qv]+|-n|--(?:quiet|verbose|offline|no-cache|no-progress|no-config|native-tls))(?=\s|$)))*`;
var PY_VAR = String.raw`["']?\$(?:\{[^}\s]+\}|(?:env:)?\w+)`;
function installPattern(body, ecosystem, opts = {}) {
  const f = opts.ignoreCase ? "i" : "";
  return {
    regex: new RegExp(`^${body}`, f),
    loose: new RegExp(String.raw`(?:^|[\s;&|({])${body}`, f),
    ecosystem,
    requirePin: opts.requirePin,
    kind: opts.kind ?? "list",
    flags: opts.flags ?? "other",
    remoteOnly: opts.remoteOnly,
    preferLocal: opts.preferLocal,
    npmExec: opts.npmExec,
    localPaths: opts.localPaths
  };
}
var END = String.raw`(?=\s|$)`;
var bin = (name) => String.raw`${DIR}${name}(?:\.cmd|\.exe|\.ps1)?["']?`;
var NODE_OPTS = String.raw`(?:\s+(?:--(?:prefix|registry|cache|userconfig|globalconfig|loglevel|workspace|cwd|dir|filter|modules-folder|package)\s+(?!-)\S+|-C\s+(?!-)\S+|-\S+))*`;
var NPM_INSTALL = "(?:install|i|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall|add|ad|install-test|install-t|install-te|install-tes|it)";
var NPM_CI = "(?:ci|clean-install|ic|install-clean|isntall-clean|install-ci-test|cit|clean-install-test|sit)";
var NPM_UPDATE = "(?:update|updat|upda|upd|up|upgrade|upgrad|upgra|upgr|upg|udpate)";
var PIP_VERBS = "(?:install|download|wheel)";
var INSTALL_PATTERNS = [
  // Python (Windows runs Python.exe and PIP the same as python and pip, so these ignore case)
  installPattern(String.raw`${DIR}pip(?:3(?:\.\d+)?)?(?:\.exe)?["']?${PIP_OPTS}\s+${PIP_VERBS}${END}`, "pypi", { requirePin: true, flags: "pip", ignoreCase: true }),
  // -m and its module may be one word: python -mpip install x.
  installPattern(String.raw`${DIR}(?:python(?:3(?:\.\d+)?)?|py|${PY_VAR})(?:\.exe)?["']?${PY_OPTS}\s+-m\s*pip${PIP_OPTS}\s+${PIP_VERBS}${END}`, "pypi", { requirePin: true, flags: "pip", ignoreCase: true }),
  installPattern(String.raw`uv${UV_OPTS}\s+pip\s+install${END}`, "pypi", { requirePin: true, flags: "pip" }),
  installPattern(String.raw`uv${UV_OPTS}\s+add${END}`, "pypi", { flags: "pip" }),
  installPattern(String.raw`poetry\s+add${END}`, "pypi", { flags: "pip" }),
  // pdm add resolves from PyPI and writes a lockfile, like poetry add.
  installPattern(String.raw`${bin("pdm")}\s+add${END}`, "pypi", { flags: "pip" }),
  installPattern(String.raw`pipenv\s+install${END}`, "pypi", { flags: "pip" }),
  // Python runners and tool installs (F13): the first token is the package, the rest is its argv.
  installPattern(String.raw`(?:uvx|uv${UV_OPTS}\s+tool\s+(?:run|install)|pipx\s+(?:run|install))${END}`, "pypi", { kind: "first", flags: "pyrunner" }),
  installPattern(String.raw`uv${UV_OPTS}\s+run${END}`, "pypi", { kind: "run", flags: "pyrunner" }),
  // JavaScript / Node
  installPattern(String.raw`${bin("npm")}${NODE_OPTS}\s+${NPM_INSTALL}${END}`, "npm", { flags: "node" }),
  installPattern(String.raw`${bin("npm")}${NODE_OPTS}\s+${NPM_UPDATE}${END}`, "npm", { flags: "node" }),
  installPattern(String.raw`${bin("npm")}${NODE_OPTS}\s+${NPM_CI}${END}`, "npm", { kind: "lockfile", flags: "node" }),
  installPattern(String.raw`${bin("npm")}${NODE_OPTS}\s+(?:exec|exe|x)${END}`, "npm", { kind: "first", flags: "node", preferLocal: true, npmExec: true }),
  // npm link <name> installs the name from the registry when it is not installed yet.
  installPattern(String.raw`${bin("npm")}${NODE_OPTS}\s+(?:link|lin|ln)${END}`, "npm", { flags: "node", localPaths: true }),
  installPattern(String.raw`(?:${bin("npm")}${NODE_OPTS}\s+(?:create|creat|crea|cre|cr|init|ini|innit)|${bin("(?:yarn|pnpm|bun)")}${NODE_OPTS}\s+create)${END}`, "npm", { kind: "create", flags: "node" }),
  installPattern(String.raw`${bin("yarn")}${NODE_OPTS}\s+(?:global\s+)?(?:add|up|upgrade)${END}`, "npm", { flags: "node" }),
  // A bare `yarn` / `yarn install` names no package. needsCheck counts it only when the command sets a registry (G2).
  // Its loose form never matches: `which yarn` and `echo yarn install` are not installs.
  { ...installPattern(String.raw`${bin("yarn")}${NODE_OPTS}(?:\s+install${END}|\s*$)`, "npm", { flags: "node" }), loose: /(?!)/ },
  installPattern(String.raw`${bin("pnpm")}${NODE_OPTS}\s+(?:add|install|i|update|up|upgrade)${END}`, "npm", { flags: "node" }),
  installPattern(String.raw`${bin("bun")}${NODE_OPTS}\s+(?:add|a|install|i|update)${END}`, "npm", { flags: "node" }),
  installPattern(String.raw`(?:${bin("npx")}|${bin("bunx")}|${bin("bun")}${NODE_OPTS}\s+x)${END}`, "npm", { kind: "first", flags: "node", preferLocal: true }),
  // pnpx is pnpm dlx. These always fetch, even when a local bin of that name exists.
  installPattern(String.raw`(?:${bin("pnpx")}|${bin("yarn")}${NODE_OPTS}\s+dlx|${bin("pnpm")}${NODE_OPTS}\s+dlx)${END}`, "npm", { kind: "first", flags: "node" }),
  // deno names its sources npm:x, jsr:x or a URL; the classifier asks on each of them.
  installPattern(String.raw`${bin("deno")}\s+(?:install|i|add)${END}`, "npm", { flags: "node" }),
  // Rust, Go, Ruby, PHP: matched so the guard can ask. It has no blocklist or age check for them.
  installPattern(String.raw`cargo\s+(?:add|install|binstall)${END}`, "cargo"),
  // NuGet and Homebrew (G4): same policy as cargo, the guard has no blocklist, OSV or age check for them.
  // Up to 8 option words may come first (dotnet -d add package X), and up to 8 project words after add.
  // Both loops are bounded, so the loose scan stays linear: 1500 "dotnet add" words must not stall the hook.
  installPattern(String.raw`${bin("dotnet")}(?:\s+\S+){0,8}?\s+(?:add(?:\s+\S+){0,8}?\s+package|package\s+add|tool\s+(?:install|update|exec|run)|dnx)${END}`, "nuget"),
  installPattern(String.raw`${bin("dnx")}${END}`, "nuget", { kind: "first" }),
  installPattern(String.raw`brew\s+(?:install|reinstall|upgrade)${END}`, "brew"),
  installPattern(String.raw`go\s+(?:get|install)${END}`, "go"),
  installPattern(String.raw`go\s+run${END}`, "go", { remoteOnly: true }),
  installPattern(String.raw`gem\s+install${END}`, "gem"),
  installPattern(String.raw`composer\s+require${END}`, "composer")
];
var DEADLINE_MS = 7e3;
var LOOKUP_CONCURRENCY = 8;
var NOT_CHECKED = "These packages were not checked";
var EXACT_PIN = /^[A-Za-z0-9_.-]+(?:\[[^\]]*\])?===?[^=<>~!*,;\s]+$/;
var PIP_VALUE = [
  // uv global options (uvx --directory DIR tool, uvx --color never tool)
  "--directory",
  "--project",
  "--color",
  "--python-preference",
  "--allow-insecure-host",
  "-t",
  "--target",
  "--prefix",
  "--root",
  "--src",
  // pip and uv pip (a value here is not a package; the pin check would deny it)
  "--trusted-host",
  "--python",
  "-p",
  "--python-version",
  "--platform",
  "--abi",
  "--implementation",
  "--timeout",
  "--retries",
  "--proxy",
  "--cert",
  "--client-cert",
  "--cache-dir",
  "--log",
  "--upgrade-strategy",
  "--progress-bar",
  "--exists-action",
  "--report",
  "-C",
  "--config-settings",
  "--index-strategy",
  "--resolution",
  "--prerelease",
  "--keyring-provider",
  "--root-user-action"
];
var PIP_SOURCE = ["-r", "--requirement", "-c", "--constraint", "-e", "--editable", "--with-requirements", "--with-editable"];
var PIP_INDEX = ["-i", "--index-url", "--extra-index-url", "--index", "--default-index", "-f", "--find-links", "--source", "--config-file"];
var PY_BARE = [
  "--",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "-n",
  "--no-cache",
  "--offline",
  "--isolated",
  "--refresh",
  "-U",
  "--upgrade",
  "--force",
  "--native-tls",
  "--no-config",
  "--no-progress",
  "--preview",
  "-e",
  "--editable",
  "--include-deps"
];
var none = () => /* @__PURE__ */ new Set();
var FLAG_TABLES = {
  pip: { value: new Set(PIP_VALUE), pkg: none(), source: new Set(PIP_SOURCE), index: new Set(PIP_INDEX), extra: none(), bare: none() },
  // Only --from and --spec name the package that runs; --with adds one more (F11/F13 repair).
  pyrunner: {
    value: new Set(PIP_VALUE),
    pkg: /* @__PURE__ */ new Set(["--from", "--spec"]),
    source: new Set(PIP_SOURCE.filter((f) => f !== "-e" && f !== "--editable")),
    index: new Set(PIP_INDEX),
    extra: /* @__PURE__ */ new Set(["--with", "-w"]),
    bare: new Set(PY_BARE)
  },
  node: {
    value: /* @__PURE__ */ new Set([
      "--prefix",
      "--cache",
      "--tag",
      "--workspace",
      "-w",
      "--filter",
      "--dir",
      "--cwd",
      "--loglevel",
      "--omit",
      "--include",
      "--save-prefix",
      "--modules-folder",
      "--network-concurrency",
      "-C",
      "--call",
      "-c",
      "--node-options",
      "--shell",
      "--script-shell"
    ]),
    pkg: /* @__PURE__ */ new Set(["-p", "--package"]),
    source: none(),
    // A user or global config file can set the registry (F11 repair).
    index: /* @__PURE__ */ new Set(["--registry", "--userconfig", "--globalconfig"]),
    extra: none(),
    bare: /* @__PURE__ */ new Set([
      "--",
      "-y",
      "--yes",
      "--no",
      "-q",
      "--quiet",
      "-s",
      "--silent",
      "--ignore-existing",
      "--no-install",
      "--prefer-offline",
      "--prefer-online",
      "--offline",
      "-g",
      "--global",
      "-D",
      "--dev",
      "-E",
      "--exact"
    ])
  },
  other: { value: none(), pkg: none(), source: none(), index: none(), extra: none(), bare: none() }
};
function isPackageInstallCommand(command) {
  return extractPackageNames(command).length > 0;
}
function parseEcosystem(command) {
  return matchInstall(command)?.pattern.ecosystem ?? null;
}
function extractPackageNames(command) {
  return analyzeInstall(command)?.packages ?? [];
}
function unpinnedPipPackages(command) {
  const install = analyzeInstall(command);
  if (!install?.pattern.requirePin) return [];
  return install.named.filter(({ raw }) => !EXACT_PIN.test(pipSpec(raw))).map(({ pkg }) => pkg.name);
}
function pipSpec(token) {
  return token.split(";")[0].replace(/\s+/g, "");
}
var COREPACK = String.raw`(?:[^\s"']*[\\/])?corepack(?:\.(?:cmd|exe|ps1))?`;
var LEADER = new RegExp(String.raw`^(?:(?:${[
  String.raw`sudo(?:\s+(?:-[ugCDhpRrTt]\s+(?!-)\S+|-\S+))*`,
  String.raw`doas(?:\s+-u\s+\S+)?`,
  String.raw`env(?:\s+(?:-[uCS]\s+(?!-)\S+|-\S+))*`,
  String.raw`timeout(?:\s+(?:-[sk]\s+(?!-)\S+|-\S+))*\s+\d+(?:\.\d+)?[smhd]?`,
  String.raw`nice(?:\s+-n\s+-?\d+|\s+-\d+)?`,
  String.raw`exec(?:\s+-a\s+\S+|\s+-[cl]+)*`,
  "time",
  "nohup",
  "command",
  "builtin",
  COREPACK
].join("|")})\s+|[{(]\s*)+`);
function stripLeaders(segment) {
  return segment.trim().replace(
    new RegExp(String.raw`((?:^|\s)${COREPACK}["']?\s+(?:-\S+\s+)?["']?)(npm|npx|pnpm|pnpx|yarnpkg|yarn)@[^\s"']+`, "i"),
    (_, head, name) => head + (name.toLowerCase() === "yarnpkg" ? "yarn" : name)
  ).replace(LEADER, "").replace(/\s*[})]\s*$/, "");
}
function stripPrefixes(command) {
  let s = command.trim();
  for (let prev = ""; s !== prev; ) {
    prev = s;
    s = stripLeaders(stripEnvPrefix(s)).trim();
  }
  return s;
}
function installSegments(command, tool = "Bash", depth = 0) {
  return installPlans(command, tool, null, depth).map((p) => p.segment);
}
var FD_REDIRECT_BASH = /(?:(?:\d+)?>>?&(?:\d+|-)|(?:\d+|&)?>>?[ \t]*\/dev\/null)(?=[\s;|&)]|$)/y;
var FD_REDIRECT_PWSH = /(?:(?:\d+|\*)?>>?&(?:\d+|-)|(?:\d+|\*)?>>?[ \t]*(?:\/dev\/null|\$null))(?=[\s;|&)]|$)/y;
function stripFdRedirects(text, tool = "Bash") {
  const ps = tool === "PowerShell";
  const re = ps ? FD_REDIRECT_PWSH : FD_REDIRECT_BASH;
  const esc = ps ? "`" : "\\";
  let out = "";
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === esc && quote !== "'") {
      out += c + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      out += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      out += c;
      continue;
    }
    if (i === 0 || /\s/.test(text[i - 1])) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m) {
        i += m[0].length - 1;
        continue;
      }
    }
    if (!ps && c === "&" && text[i + 1] === ">" && i > 0 && !/[\s&|]/.test(text[i - 1])) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m) {
        out += " ";
        i += m[0].length - 1;
        continue;
      }
    }
    out += c;
  }
  return out;
}
var PWSH_WORD = /^(?:pwsh|powershell)$/;
var ENCODED_FLAG = /^[-/]([a-z]+)(?:[:=]([\s\S]*))?$/i;
var ENCODED_MAX = 8;
function isEncodedFlag(name) {
  const lower = name.toLowerCase();
  return lower === "ec" || "encodedcommand".startsWith(lower);
}
function endsEncodedScan(name) {
  const lower = name.toLowerCase();
  return "file".startsWith(lower) || "command".startsWith(lower) || lower === "cwa" || "commandwithargs".startsWith(lower);
}
function decodeEncodedCommand(raw) {
  const value = raw.replace(/^["']|["']$/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length % 2 !== 0) return null;
  const text = bytes.toString("utf16le");
  return text.trim() === "" || text.includes("\0") ? null : text;
}
function encodedCommands(segment) {
  const whole = scanEncodedCommands(segment);
  if (!/[\r\n]/.test(segment)) return whole;
  const payloads = new Set(whole.payloads);
  let bad = whole.bad;
  for (const line of segment.split(/\r\n|\n|\r/)) {
    const part = scanEncodedCommands(line);
    bad = bad || part.bad;
    part.payloads.forEach((text) => payloads.add(text));
  }
  return { payloads: [...payloads].slice(0, ENCODED_MAX), bad: bad || payloads.size > ENCODED_MAX };
}
function scanEncodedCommands(segment) {
  if (!/pwsh|powershell/i.test(segment.replace(/[\\'"`^]/g, ""))) return { payloads: [], bad: false };
  const words = tokenize(stripPrefixes(segment)).flatMap((w) => w.split(",")).filter(Boolean);
  const payloads = [];
  let bad = false;
  let inShell = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/^[({]+(?=.)/, "");
    if (PWSH_WORD.test(commandName(w)) || PWSH_WORD.test(commandName(w.replace(/\\/g, "")))) {
      inShell = !(i > 0 && LOOKUP.test(words[i - 1]));
      continue;
    }
    const m = inShell ? ENCODED_FLAG.exec(w) : null;
    if (!m) continue;
    if (endsEncodedScan(m[1])) {
      inShell = false;
      continue;
    }
    if (!isEncodedFlag(m[1])) continue;
    const value = m[2] !== void 0 ? m[2] : words[++i];
    const text = value === void 0 ? null : decodeEncodedCommand(value);
    if (text === null || payloads.length >= ENCODED_MAX) bad = true;
    else payloads.push(text);
  }
  return { payloads, bad };
}
var IEX_WORD = /^(?:iex|invoke-expression)$/i;
var IEX_COMMAND_FLAG = /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i;
function iexPayload(segment) {
  const words = tokenize(stripPrefixes(segment));
  if (words[0] === "&") words.shift();
  if (!IEX_WORD.test(words[0] ?? "")) return null;
  const text = words.slice(1).filter((w) => !IEX_COMMAND_FLAG.test(w)).join(" ").trim();
  return text === "" ? null : text;
}
var PIPE_TEXT_WRITER = /^(?:echo|write-output|write-host|printf)$/i;
function joinConcat(text) {
  let out = text;
  for (let i = 0; i < 64; i++) {
    const next = out.replace(/(["'])((?:(?!\1).)*)\1[ \t]*\+[ \t]*(["'])((?:(?!\3).)*)\3/g, "$1$2$4$1");
    if (next === out) break;
    out = next;
  }
  return out;
}
var HERE_STRING_ONLY = /^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1@$/;
function literalText(previous) {
  const before = stripPrefixes(stripLeaders(joinConcat(previous).trim().replace(/^@(?=\()/, "")));
  const here = HERE_STRING_ONLY.exec(before);
  if (here) return here[2].trim() === "" ? null : here[2];
  const prior = tokenize(before);
  if (prior[0] === "&") prior.shift();
  let text;
  if (PIPE_TEXT_WRITER.test(prior[0] ?? "")) text = prior.slice(1).filter((w) => !w.startsWith("-"));
  else if (/^@?["']/.test(before)) text = prior;
  else return null;
  const joined = text.join(" ").trim();
  return joined === "" ? null : joined;
}
function pipedIexTexts(segment, earlier) {
  const words = tokenize(stripPrefixes(segment));
  if (words[0] === "&") words.shift();
  if (!IEX_WORD.test(words[0] ?? "") || iexPayload(segment) !== null) return [];
  return earlier.map(literalText).filter((t) => t !== null);
}
function iexRunsUnreadText(segment, earlier) {
  const words = tokenize(stripPrefixes(segment));
  if (words[0] === "&") words.shift();
  if (!IEX_WORD.test(words[0] ?? "")) return false;
  const direct = iexPayload(segment);
  if (direct !== null) return direct.includes("$");
  const hasOwnBlock = (s) => s.replace(/\{\s*(?:\$_|\$PSItem)\s*\}/gi, "").includes("{");
  return pipedIexTexts(segment, earlier).length === 0 || earlier.some(hasOwnBlock);
}
function uniqueBySegment(plans) {
  const seen = /* @__PURE__ */ new Set();
  return plans.filter((p) => seen.has(p.segment) ? false : (seen.add(p.segment), true));
}
var ASSIGNED_HERE_STRING = /^[ \t]*\$[\w:]+[ \t]*=[ \t]*@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1@/gm;
var IEX_ANYWHERE = /(?<![\w-])(?:iex|invoke-expression)(?![\w-])/i;
function hasIexWord(command) {
  return IEX_ANYWHERE.test(command) || IEX_ANYWHERE.test(command.replace(/[\\'"`^]/g, ""));
}
function assignedHereStringBodies(command) {
  if (!hasIexWord(command)) return [];
  return [...command.matchAll(ASSIGNED_HERE_STRING)].map((m) => m[2]).filter((body) => body.trim() !== "");
}
function hasManagerWord(command) {
  const joined = joinConcat(command).toLowerCase();
  return [joined, joined.replace(/[\\'"`^]/g, "")].some((text) => RC_GATE_NAMES.test(text) || RC_GATE_SHORT.test(text));
}
var PIPE_INTO_IEX = /\|\s*(?:&\s*)?(?:iex|invoke-expression)(?![\w-])/i;
function decodedTexts(command, tool, depth = 0) {
  if (depth >= 3 || !ENCODED_HINT.test(command)) return [];
  try {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(stripFdRedirects(executableView(command, tool), tool), tool));
    const own = segments.flatMap((s) => encodedCommands(s).payloads);
    const nested = [...substitutions, ...wrapperPayloadsFromSegments(segments)].flatMap((text) => decodedTexts(text, tool, depth + 1));
    return [...own, ...own.flatMap((text) => decodedTexts(text, "PowerShell", depth + 1)), ...nested];
  } catch {
    return [];
  }
}
var ENCODED_HINT = /(?:pwsh|powershell)[\s\S]*[-/]e/i;
function installPlans(command, tool = "Bash", cwd = null, depth = 0, configured) {
  const config = configured ?? configMarkersIn([command, ...decodedTexts(command, tool)].join("\n"), tool);
  try {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(stripFdRedirects(executableView(command, tool), tool), tool));
    const found = [];
    const viaIex = [];
    let unreadIex = false;
    for (const [k, raw] of segments.entries()) {
      const segment = stripLeaders(raw);
      const inner = depth < 3 && !checkOverride(segment) ? iexSegmentPlans(segment, segments.slice(0, k), tool, cwd, depth + 1, config) : [];
      viaIex.push(...inner);
      if (depth < 3 && !checkOverride(segment) && iexRunsUnreadText(segment, segments.slice(0, k))) unreadIex = true;
      if (inner.length === 0 && (needsCheck(segment, tool, config) || encodedCommands(segment).bad)) found.push({ segment, cwd, tool });
      const wrapped = depth < 16 && !checkOverride(segment) ? wrappedManager(segment) : null;
      if (wrapped !== null) found.push(...installPlans(wrapped, tool, cwd, depth + 1, config));
    }
    if (depth >= 3) return found;
    const nested = [...substitutions, ...wrapperPayloadsFromSegments(segments)];
    const decoded = segments.flatMap((s) => encodedCommands(s).payloads);
    const hereStrings = assignedHereStringBodies(command).flatMap((body) => iexPlans(body, tool, cwd, depth + 1, config));
    const unread = unreadIex && hasIexWord(command) && hasManagerWord(command);
    return [
      ...found,
      ...unread && !checkOverride(command) ? [{ segment: command.trim(), cwd: null, tool }] : [],
      ...uniqueBySegment([...viaIex, ...hereStrings]),
      ...nested.flatMap((text) => installPlans(text, tool, cwd, depth + 1, config)),
      ...decoded.flatMap((text) => installPlans(text, "PowerShell", null, depth + 1, config || void 0))
    ];
  } catch {
    const encoded = encodedCommands(command);
    const risky = needsCheck(command, tool, config) || encoded.bad || encoded.payloads.length > 0 || mayEncode(command) || pipesIntoIex(command);
    return risky ? [{ segment: command.trim(), cwd: null, tool }] : [];
  }
}
function iexSegmentPlans(segment, earlier, tool, cwd, depth, configured) {
  const direct = iexPayload(segment);
  if (direct === null) return uniqueBySegment(pipedIexTexts(segment, earlier).flatMap((text) => iexPlans(text, tool, cwd, depth, configured)));
  const joined = iexPayload(joinConcat(segment));
  const joinedPlans = joined !== null && joined !== direct ? iexPlans(joined, tool, cwd, depth, configured) : [];
  return joinedPlans.length > 0 ? joinedPlans : iexPlans(direct, tool, cwd, depth, configured);
}
function iexPlans(text, tool, cwd, depth, configured) {
  const own = installPlans(text, tool, cwd, depth, configured);
  if (tool === "PowerShell") return own;
  const seen = new Set(own.map((plan) => plan.segment));
  return [...own, ...installPlans(text, "PowerShell", cwd, depth, configured).filter((plan) => !seen.has(plan.segment))];
}
function pipesIntoIex(text) {
  return PIPE_INTO_IEX.test(text) || PIPE_INTO_IEX.test(text.replace(/[\\'"`^]/g, ""));
}
function mayEncode(text) {
  return ENCODED_HINT.test(text) || ENCODED_HINT.test(text.replace(/[\\'"`^]/g, ""));
}
function configMarkersIn(text, tool) {
  return indexConfigMarkers(text).length > 0 || persistentConfigMarkers(text, tool).length > 0 || rawConfigMarkers(text).length > 0;
}
var MAY_MOVE_WORD = /\b(?:cd|pushd|popd|chdir|sl|set-location|push-location|pop-location|source|eval|iex|invoke-expression)\b|(?:^|\s)\.\s|(?:^|\s)-(?:wd|wo\w*)(?=[\s:=]|$)/i;
var MAY_MOVE_OTHER = /(?:^|\s)(?:-[CD]|--chdir|--prefix|--cwd|--dir|--directory)(?=[\s=]|$)|(?:^|\s)-[CD]\S|[$`]/;
function mayMoveFolder(text) {
  const plain = text.replace(/\\\r?\n/g, "").replace(/[\\'"`^]/g, "");
  return MAY_MOVE_WORD.test(text) || MAY_MOVE_WORD.test(plain) || MAY_MOVE_OTHER.test(text) || /npm_config_prefix/i.test(text);
}
var GLOBAL_MODE = /(?:^|\s)(?:-g|--global|--location[=\s]+global)(?=\s|$)|npm_config_global|npm_config_location/i;
var PS_SCRIPT_END = /\.(?:ps1|psm1|bat|cmd)["']?\s*(?:[;|&)\r\n]|$)/i;
var PS_SCRIPT_PATH = /^["']?[^\s"']*[\\/][^\s"']*\.(?:ps1|psm1|bat|cmd)["']?$/i;
var PS_LOOKUP = /\b(?:gcm|get-command|icm|invoke-command|invoke-item)\b/i;
var PS_CALL_OP = /&\s*[($"']/;
var PS_INVOKE_ITEM_ALIAS = /^ii$/i;
function psMayMoveFolder(text) {
  const plain = text.replace(/[`'"]/g, "");
  if (PS_SCRIPT_END.test(text) || PS_SCRIPT_END.test(plain) || PS_LOOKUP.test(text) || PS_LOOKUP.test(plain) || PS_CALL_OP.test(text)) return true;
  return text.split(/[;|&\r\n(){}]/).some((piece) => {
    const first = piece.trim().split(/\s+/)[0] ?? "";
    return /[*?]/.test(first) || PS_SCRIPT_PATH.test(first) || PS_INVOKE_ITEM_ALIAS.test(first.replace(/[`'"]/g, ""));
  });
}
var MAY_REMOVE = /\b(?:uninstall|remove|unlink|prune|rm|rmdir|rimraf|del|erase|rd|ri|rni|mi|mv|move|ren|ln|Remove-Item|Move-Item|Rename-Item)\b|\bgit\s+clean\b|\s-delete\b|\b(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe|\.ps1)?\s+(?:un|r)\b|\b(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe|\.ps1)?\s+(?:ci|clean-install|ic|install-clean|isntall-clean|install-ci-test|cit|clean-install-test|sit)\b/i;
var mayRemove = (command) => {
  const joined = command.replace(/\\\r?\n/g, "");
  return MAY_REMOVE.test(joined) || MAY_REMOVE.test(joined.replace(/["'\\`^]/g, ""));
};
var localBinDistrusted = false;
function localBinCwd(command, cwd, tool = "Bash") {
  if (cwd === null || mayMoveFolder(command) || GLOBAL_MODE.test(command)) return null;
  return tool === "PowerShell" && psMayMoveFolder(command) ? null : cwd;
}
function needsCheck(segment, tool, configured = false) {
  const a = analyzeInstall(segment);
  if (!a) return hiddenInstall(segment, tool);
  return configured || a.packages.length > 0 || a.unparsed.length > 0 || a.customIndex.length > 0 || a.ambiguous.length > 0 || Boolean(a.runnerInstall) || a.pattern.kind === "lockfile";
}
var ANY_WORD = /./;
var word = (alts) => new RegExp(`^${alts}$`);
var MANAGER_VERBS = [
  [/^npm$/, new RegExp(`^(?:${NPM_INSTALL.slice(3, -1)}|${NPM_CI.slice(3, -1)}|${NPM_UPDATE.slice(3, -1)}|exec|exe|x|create|creat|crea|cre|cr|init|ini|innit|link|lin|ln)$`)],
  [/^pnpm$/, /^(?:add|install|i|dlx|create|update|up|upgrade)$/],
  [/^yarn$/, /^(?:add|dlx|create|up|upgrade)$/],
  [/^bun$/, /^(?:add|a|install|i|x|create|update)$/],
  [/^(?:pip\d*(?:\.\d+)?|pipx|pipenv)$/, word(PIP_VERBS)],
  // uv with an option the patterns do not know (uv --foo X run --with y) still asks. managerVerbs takes the first entry, so uv has one.
  [/^uv$/, /^(?:install|download|wheel|add|run|tool)$/],
  [/^(?:poetry|pdm)$/, /^add$/],
  [/^cargo$/, /^(?:add|install|binstall)$/],
  [/^brew$/, /^(?:install|reinstall|upgrade)$/],
  [/^go$/, /^(?:get|install)$/],
  [/^gem$/, /^install$/],
  [/^composer$/, /^require$/],
  [/^deno$/, /^(?:install|i|add)$/],
  [/^(?:npx|pnpx|bunx|uvx)$/, ANY_WORD]
];
function commandName(word2) {
  return (word2.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(?:cmd|exe|ps1)$/, "");
}
function managerVerbs(word2) {
  const names = [commandName(word2), commandName(word2.replace(/\\/g, ""))];
  return MANAGER_VERBS.find(([manager]) => names.some((n) => manager.test(n)))?.[1];
}
function verbOrHidden(word2, verbs) {
  return /^[$`]/.test(word2) || verbs.test(word2) || verbs.test(word2.replace(/\\/g, ""));
}
var ANY_VERB = new RegExp(`^(?:${MANAGER_VERBS.filter(([, v]) => v !== ANY_WORD).map(([, v]) => v.source.replace(/^\^|\$$/g, "")).join("|")})$`);
var START_PROCESS = /^(?:start-process|saps|start)$/i;
var NOT_INSTALL = /^(?:test|t|tst|run|run-script|start|stop|restart|build|exec)$/;
function anyManagerInstall(words) {
  const solved = /* @__PURE__ */ new Map();
  const solve = (verbs) => {
    const cached = solved.get(verbs);
    if (cached) return cached;
    const n = words.length;
    const table = [new Uint8Array(n + 1), new Uint8Array(n + 1)];
    for (let j = n - 1; j >= 1; j--) {
      const v = words[j];
      if (verbs.test(v)) {
        table[0][j] = 1;
        table[1][j] = 1;
        continue;
      }
      const flagLike = v.startsWith("-") || words[j - 1].startsWith("-");
      const stops = !flagLike && NOT_INSTALL.test(v);
      for (const seen of [0, 1]) {
        if (v === "--" && seen === 1) table[seen][j] = 0;
        else if (flagLike) table[seen][j] = table[seen][j + 1];
        else table[seen][j] = stops ? 0 : table[1][j + 1];
      }
    }
    solved.set(verbs, table);
    return table;
  };
  return words.some((w, i) => {
    const verbs = managerVerbs(w);
    return verbs !== void 0 && solve(verbs)[0][i + 1] === 1;
  });
}
function hiddenInstall(segment, tool) {
  const scan = stripQuotedStrings(segment, tool).replace(/\$\([^)]*\)?|`[^`]*`?/g, "");
  if (INSTALL_PATTERNS.some((p) => p.loose.test(scan))) return true;
  if (anyManagerInstall(tokenize(scan))) return true;
  return commandWordInstall(segment) || ecosystemInstall(segment) !== null;
}
var isFlagWord = (w) => /^[-/]/.test(w);
function positionals(rest, max) {
  const out = [];
  for (let j = rest.from; j < rest.words.length; j++) {
    if (out.length >= max) break;
    const w = rest.words[j];
    if (!isFlagWord(w)) out.push(w.replace(/\\/g, "").toLowerCase());
  }
  return out;
}
function installVerbFirst(rest, verbs, readOnly) {
  for (const w of positionals(rest, 4)) {
    if (/^[$`]/.test(w) || verbs.test(w)) return true;
    if (readOnly.test(w)) return false;
  }
  return false;
}
var CHOCO_VERBS = /^(?:install|upgrade|update|download|sync|synchronize)$/;
var CHOCO_READ_ONLY = /^(?:list|ls|search|find|info|help|outdated|config|source|feature|pin|apikey|setapikey|new|pack|push|uninstall|export|license|template|templates)$/;
var WINGET_VERBS = /^(?:install|add|upgrade|update|import|download|configure|repair)$/;
var WINGET_READ_ONLY = /^(?:list|ls|search|find|show|view|source|settings|setting|hash|validate|export|features|complete|uninstall|remove|rm|pin|test)$/;
var NUGET_VERBS = /^(?:install|update)$/;
var NUGET_READ_ONLY = /^(?:locals|sources|source|config|help|list|pack|push|delete|setapikey|spec|verify|sign|trusted-signers|client-certs|init|add)$/;
var NUGET_SOURCE_FLAG = /^-(?:source|configfile|fallbacksource)(?:[=:].*)?$/i;
var DOTNET_SOURCE_FLAG = /^(?:--source|-s|--add-source|--configfile|--config-file)(?:[=:].*)?$/i;
var DOTNET_SOURCE_PROP = /restoresources|restoreadditionalprojectsources|restoreconfigfile/i;
var DOTNET_INSTALL_FLAG = /^(?:--install|-i)(?:[=:].*)?$/i;
var DOTNET_RESTORING = /^(?:restore|build|publish|pack)$/;
var CONDA_VERBS = /^(?:install|create|update|upgrade)$/;
var CONDA_READ_ONLY = /^(?:list|search|info|config|clean|remove|uninstall|activate|deactivate|init|run|package|doctor|notices|compare|export|repoquery|env-list)$/;
var BREW_BUNDLE_READ_ONLY = /^(?:check|list|dump|cleanup|exec|env|sh|edit|remove)$/;
function pair(pos, a, next) {
  return pos.some((w, i) => w === a && next.test(pos[i + 1] ?? ""));
}
var SOURCE_VERBS = /^(?:add|update|remove|enable|disable)$/;
var TOOL_SOURCE_VERBS = /^(?:add|update|remove|reset|enable|disable)$/;
var SOURCE_WORDS = /^(?:source|sources)$/;
function nugetSourceChange(rest) {
  const pos = positionals(rest, 6);
  const at = pos.findIndex((w) => SOURCE_WORDS.test(w));
  return at >= 0 && pos.slice(at + 1).some((w) => SOURCE_VERBS.test(w));
}
function dotnetSourceChange(rest) {
  const pos = positionals(rest, 8);
  const nuget = pos.indexOf("nuget");
  const verb = nuget < 0 ? -1 : pos.findIndex((w, i) => i > nuget && SOURCE_VERBS.test(w));
  return verb >= 0 && pos.slice(verb + 1).some((w) => SOURCE_WORDS.test(w));
}
function toolSourceChange(rest) {
  const [first, verb] = positionals(rest, 2);
  return SOURCE_WORDS.test(first ?? "") && (/^[$`]/.test(verb ?? "") || TOOL_SOURCE_VERBS.test(verb ?? ""));
}
function dotnetInstall(rest) {
  const pos = positionals(rest, 8);
  const add = pos.indexOf("add");
  return pair(pos, "new", /^(?:install|update)$/) || pos.includes("new") && rest.has(DOTNET_INSTALL_FLAG) || pair(pos, "workload", /^(?:install|update|restore)$/) || pair(pos, "tool", /^(?:install|update|exec|run)$/) || pair(pos, "package", /^add$/) || add >= 0 && pos.indexOf("package", add + 1) >= 0 || pos.some((w) => DOTNET_RESTORING.test(w)) && rest.has(DOTNET_SOURCE_FLAG) || rest.has(DOTNET_SOURCE_PROP);
}
var ECO_RULES = [
  { ecosystem: "cargo", names: /^cargo-binstall$/, commandOnly: false, installs: () => true },
  { ecosystem: "chocolatey", names: /^choco$/, commandOnly: false, installs: (r) => installVerbFirst(r, CHOCO_VERBS, CHOCO_READ_ONLY) },
  { ecosystem: "chocolatey", names: /^cinst$/, commandOnly: false, installs: () => true },
  // cup is a common English word: it counts only as a command.
  { ecosystem: "chocolatey", names: /^cup$/, commandOnly: true, installs: () => true },
  { ecosystem: "winget", names: /^winget$/, commandOnly: false, installs: (r) => installVerbFirst(r, WINGET_VERBS, WINGET_READ_ONLY) },
  {
    ecosystem: "nuget",
    names: /^nuget$/,
    commandOnly: false,
    installs: (r) => installVerbFirst(r, NUGET_VERBS, NUGET_READ_ONLY) || positionals(r, 4).includes("restore") && r.has(NUGET_SOURCE_FLAG)
  },
  { ecosystem: "nuget", names: /^dotnet$/, commandOnly: false, installs: dotnetInstall },
  // Source changes: not installs, but a later install reads from the new source and no check covers it. Read forms (nuget sources list) are not here.
  { ecosystem: "nuget", names: /^nuget$/, commandOnly: false, installs: nugetSourceChange, source: true },
  { ecosystem: "nuget", names: /^dotnet$/, commandOnly: false, installs: dotnetSourceChange, source: true },
  { ecosystem: "chocolatey", names: /^choco$/, commandOnly: false, installs: toolSourceChange, source: true },
  { ecosystem: "winget", names: /^winget$/, commandOnly: false, installs: toolSourceChange, source: true },
  // PowerShellGet and PSResourceGet: register, change or remove a repository. Get-* is not here.
  { ecosystem: "powershell", names: /^(?:register|set|unregister)-(?:psrepository|packagesource|psresourcerepository)$/, commandOnly: false, installs: () => true, source: true },
  { ecosystem: "conda", names: /^(?:conda|mamba|micromamba)$/, commandOnly: false, installs: (r) => installVerbFirst(r, CONDA_VERBS, CONDA_READ_ONLY) },
  { ecosystem: "brew", names: /^brew$/, commandOnly: false, installs: (r) => {
    const [a, b] = positionals(r, 2);
    return a === "bundle" && !BREW_BUNDLE_READ_ONLY.test(b ?? "");
  } },
  // The cmdlets install, save or update a module, script or package. A block body counts ({ Install-Module x }).
  { ecosystem: "winget", names: /^(?:install|update)-wingetpackage$/, commandOnly: false, installs: () => true },
  { ecosystem: "powershell", names: /^(?:install-(?:module|script|package|psresource|packageprovider)|save-(?:module|script|package|psresource)|update-(?:module|script|psresource))$/, commandOnly: false, installs: () => true }
];
var LAUNCHER2 = /^(?:xargs|call|start|\/[ck]|cmd|cmd\.exe|[{(&]|then|do|else|elif|if|while|until|!)$/i;
var LOOKUP = /^(?:which|where|where\.exe|type|whereis|man|help|get-help|get-command|gcm|get-alias|echo|write-host|write-output|printf)$/i;
function ecosystemInstall(segment) {
  return ecosystemRule(segment)?.ecosystem ?? null;
}
function ecosystemRule(segment) {
  let words = tokenize(stripPrefixes(segment)).flatMap((w) => w.split(",")).filter(Boolean);
  if (words[0] === "&") words.shift();
  const spawns = START_PROCESS.test(words[0] ?? "") || /^(?:iex|invoke-expression)$/i.test(words[0] ?? "");
  if (spawns) words = words.flatMap((w) => w.split(/\s+/)).filter(Boolean);
  const last = /* @__PURE__ */ new Map();
  const lastIndex = (re) => {
    let at = last.get(re);
    if (at === void 0) {
      at = words.length - 1;
      while (at >= 0 && !re.test(words[at])) at--;
      last.set(re, at);
    }
    return at;
  };
  for (let i = 0; i < words.length; i++) {
    if (i > 0 && !spawns && LOOKUP.test(words[i - 1])) continue;
    const word2 = words[i].replace(/^[({]+(?=.)/, "");
    const names = [commandName(word2), commandName(word2.replace(/\\/g, ""))];
    const atCommand = i === 0 || spawns || LAUNCHER2.test(words[i - 1]) || word2 !== words[i];
    const rule = ECO_RULES.find((r) => names.some((n) => r.names.test(n)) && (atCommand || !r.commandOnly) && r.installs({ words, from: i + 1, has: (re) => lastIndex(re) > i }));
    if (rule) return rule;
  }
  return null;
}
function commandWordInstall(segment) {
  const words = tokenize(stripPrefixes(segment)).flatMap((w) => w.split(",")).filter(Boolean);
  if (words[0] === "&") words.shift();
  if (words.length < 2) return false;
  if (START_PROCESS.test(words[0])) return anyManagerInstall(words);
  const next = words.slice(1).find((w) => !w.startsWith("-"));
  if (next === void 0) return false;
  if (/^[$`]/.test(words[0])) return ANY_VERB.test(next);
  const verbs = managerVerbs(words[0]);
  return verbs !== void 0 && verbOrHidden(next, verbs);
}
var QUOTED_WORD = /(^|\s)(["'])([^"'\s]+)\2(?=\s|$)/g;
function matchInstall(command) {
  const trimmed = stripPrefixes(command);
  const unquoted = stripPrefixes(command.replace(QUOTED_WORD, "$1$3"));
  for (const text of trimmed === unquoted ? [trimmed] : [trimmed, unquoted]) {
    for (const pattern of INSTALL_PATTERNS) {
      const m = text.match(pattern.regex);
      if (m) return { pattern, head: m[0], args: text.slice(m[0].length) };
    }
  }
  return null;
}
var NPM_EXEC_FLAGS = {
  ...FLAG_TABLES.node,
  pkg: /* @__PURE__ */ new Set(["--package"]),
  bare: /* @__PURE__ */ new Set([...FLAG_TABLES.node.bare, "-p", "--parseable"])
};
function packageFlagValues(words, table, npmStyle) {
  const values = [];
  for (let i = 0; i < words.length && words[i] !== "--"; i++) {
    if (!words[i].startsWith("-")) continue;
    const { name, inline } = splitFlag(words[i], table);
    if (table.pkg.has(name)) {
      const value = inline ?? words[i + 1];
      if (value !== void 0) values.push(value);
    } else if (inline === void 0 && takesValue(table, name) && !(npmStyle && NPM_UNKNOWN_FLAGS.has(name))) {
      i++;
    }
  }
  return values;
}
var WRAPPED_NAME = /^(npm|pnpm|yarn|yarnpkg|bun|npx|pnpx|bunx|corepack)(?:@[^\s/]*)?$/;
var NPM_UNKNOWN_FLAGS = /* @__PURE__ */ new Set(["--dir", "--cwd", "--filter", "--modules-folder", "--network-concurrency"]);
var RUNNER_WORD = /(?:^|\s)(?:\S*[\\/])?(?:npm|npx|pnpm|pnpx|yarn|yarnpkg|bunx|bun|corepack)(?:\.(?:cmd|exe|ps1))?(?:@\S*)?(?=\s|$)/g;
var MAX_NESTED = 8;
function wrappedManager(segment) {
  const install = matchInstall(segment);
  if (install?.pattern.kind !== "first" || install.pattern.ecosystem !== "npm") return null;
  const table = install.pattern.npmExec ? NPM_EXEC_FLAGS : FLAG_TABLES[install.pattern.flags];
  const tokens = [...install.args.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)];
  for (let i = 0; i < tokens.length; i++) {
    const text = tokens[i][0].replace(/["']/g, "");
    if (text === "--") continue;
    if (text.startsWith("-")) {
      const { name, inline } = splitFlag(text, table);
      const next = tokens[i + 1]?.[0].replace(/["']/g, "") ?? "";
      if (inline === void 0 && takesValue(table, name) && !(NPM_UNKNOWN_FLAGS.has(name) && WRAPPED_NAME.test(next))) i++;
      continue;
    }
    const manager = text.match(WRAPPED_NAME)?.[1];
    if (!manager) return null;
    const rest = install.args.slice((tokens[i].index ?? 0) + tokens[i][0].length).replace(/^\s+--(?=\s|$)/, "");
    if (/[|&;<>]/.test(rest)) return null;
    return `${manager === "yarnpkg" ? "yarn" : manager}${rest}`;
  }
  return null;
}
var takesValue = (t, n) => t.value.has(n) || t.pkg.has(n) || t.source.has(n) || t.index.has(n) || t.extra.has(n);
var isIndexFlag = (t, n) => t.index.has(n) || /^--@[^:\s]+:registry$/.test(n);
function splitFlag(token, table) {
  const eq = token.indexOf("=");
  if (token.startsWith("--") && eq > 2) return { name: token.slice(0, eq), inline: token.slice(eq + 1) };
  const short = token.slice(0, 2);
  if (/^-[A-Za-z]./.test(token) && takesValue(table, short)) return { name: short, inline: token.slice(2) };
  return { name: token };
}
function createPackage(token) {
  if (NPM_NON_REGISTRY.test(token)) return token;
  const scoped = token.match(/^(@[^/@]+)(?:\/([^@]+))?(@.*)?$/);
  if (scoped) return `${scoped[1]}/create${scoped[2] ? `-${scoped[2]}` : ""}${scoped[3] ?? ""}`;
  return `create-${token}`;
}
var INDEX_ENV = /(?:^|\s)(?:PIP_(?:EXTRA_)?INDEX_URL|PIP_FIND_LINKS|UV_(?:EXTRA_|DEFAULT_)?INDEX(?:_URL)?|UV_FIND_LINKS|npm_config_registry|YARN_NPM_REGISTRY_SERVER|YARN_REGISTRY|BUN_CONFIG_REGISTRY)=\S*/gi;
var INDEX_VARS = String.raw`(?:PIP_(?:EXTRA_)?INDEX_URL|PIP_FIND_LINKS|PIP_CONFIG_FILE|UV_(?:EXTRA_|DEFAULT_)?INDEX(?:_URL)?|UV_FIND_LINKS|UV_CONFIG_FILE|npm_config_(?:registry|userconfig|globalconfig)|YARN_NPM_REGISTRY_SERVER|YARN_REGISTRY|YARN_RC_FILENAME|BUN_CONFIG_REGISTRY)`;
var RC_FILE = String.raw`(?:\.npmrc|\.yarnrc(?:\.yml)?|bunfig\.toml|pip\.ini|pip\.conf)\b`;
var PERSISTENT_CONFIG = [
  /\b(?:(?:config|c)\s+set|npm\s+set|pnpm\s+set)\s+\S*(?:registry|userconfig|globalconfig|index|find-links)\S*/gi,
  // A write into an npm, yarn, bun or pip config file: echo registry=URL > .npmrc, tee -a .yarnrc.yml.
  new RegExp(String.raw`(?:>>?|\btee(?:\s+-a)?)\s*["']?\S*${RC_FILE}`, "gi"),
  // The same through a PowerShell or copy command, up to 8 words before the file: Set-Content -Path '.npmrc', cp x .npmrc.
  new RegExp(String.raw`(?:^|[\s;&|({])(?:set-content|add-content|out-file|sc|ac|cp|copy|copy-item|cpi|mv|move|move-item|mi)(?:\s+[^\s;&|]+){0,8}?\s+["']?[^\s;&|"']*${RC_FILE}`, "gi"),
  // A registry variable set through the Env: drive or .NET: Set-Item Env:npm_config_registry, SetEnvironmentVariable('npm_config_registry'.
  new RegExp(String.raw`(?:(?<!\$)\benv:[\\/]?|SetEnvironmentVariable\(\s*["'])${INDEX_VARS}\b`, "gi")
];
var INDEX_CONFIG = [
  new RegExp(String.raw`\b${INDEX_VARS}\s*=`, "gi"),
  ...PERSISTENT_CONFIG,
  /--(?:userconfig|globalconfig)\b/g,
  /--@[^\s=:]+:registry\b/g
];
function indexConfigMarkers(command, patterns = INDEX_CONFIG) {
  return [...new Set(patterns.flatMap((re) => [...command.matchAll(re)].map((m) => m[0].replace(/\s*=$/, ""))))];
}
var REGISTRY_KEY = /^(?:--?)?(?:@[^:\s]+:)?(?:registry|npmRegistryServer|npmScopes|registries)\b/i;
function registrySet(segment) {
  const words = tokenize(stripPrefixes(segment));
  const manager = commandName(words[0] ?? "");
  const key = words.find((w) => REGISTRY_KEY.test(w));
  return /^(?:npm|pnpm|yarn)$/.test(manager) && words.includes("set") && key ? [`${manager} set ${key.split("=")[0]}`] : [];
}
var RAW_CONFIG_WORD = /(?<![a-z0-9]|[a-z0-9]-)(?:registry|registries|npmRegistryServer|npmScopes|(?:extra-)?index-url|trusted-host|find[-_]links|userconfig|globalconfig|UV_INDEX|UV_DEFAULT_INDEX|PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|PIP_CONFIG_FILE|UV_CONFIG_FILE|npm_config_registry)|\.npmrc|\.yarnrc|bunfig\.toml|pip\.ini|pip\.conf|uv\.toml|\.pypirc/gi;
var RAW_MANAGER = /\b(?:npm|pnpm|yarn|bun|pip\d*|uv|poetry|pdm|conda)\b/i;
var RAW_SET_MANAGER = /\b(?:npm|pnpm)\b/i;
function rawConfigMarkers(command) {
  const text = command.replace(/[\\'"`]/g, "");
  const writes = text.split(/[;&|\r\n]/).filter((seg) => (
    // Whole shell words only: eslint-config-prettier, set-value and lodash.set are package names, not config writes.
    RAW_MANAGER.test(seg) && /(?:^|\s)(?:config|c)(?=\s|$)/i.test(seg) || RAW_SET_MANAGER.test(seg) && /(?:^|\s)set(?=\s|$)/i.test(seg)
  ));
  return [.../* @__PURE__ */ new Set([...writes.map((seg) => seg.trim().slice(0, 80)), ...[...text.matchAll(RAW_CONFIG_WORD)].map((m) => m[0]), ...builtNameMarkers(command, text)])];
}
var EXPANSION = /[{$*?[`]/;
var BUILT_ENV_NAME = /(?<![A-Za-z0-9_])(?:npm_config_|PIP_|UV_|YARN_|BUN_CONFIG_)[A-Za-z0-9_]*[{$*?[`]/i;
function builtNameMarkers(command, stripped) {
  const views = [command.replace(/[\\'"]/g, ""), stripped];
  const found = [];
  for (const view of views) {
    for (const token of view.split(/[\s;&|<>()]+/)) {
      const base = token.split(/[\\/]/).pop() ?? "";
      if (base.startsWith(".") && EXPANSION.test(base)) found.push(token.slice(0, 80));
    }
    const env = view.match(BUILT_ENV_NAME);
    if (env) found.push(env[0]);
  }
  return found;
}
function persistentConfigMarkers(command, tool, depth = 0) {
  try {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(executableView(command, tool), tool));
    const own = segments.flatMap((seg) => [...indexConfigMarkers(stripQuotedStrings(seg, tool), PERSISTENT_CONFIG), ...registrySet(seg)]);
    if (depth >= 3) return own;
    const nested = [...substitutions, ...wrapperPayloadsFromSegments(segments)];
    const decoded = segments.flatMap((s) => encodedCommands(s).payloads);
    return [
      ...own,
      ...nested.flatMap((text) => persistentConfigMarkers(text, tool, depth + 1)),
      ...decoded.flatMap((text) => persistentConfigMarkers(text, "PowerShell", depth + 1))
    ];
  } catch {
    return [...indexConfigMarkers(command, PERSISTENT_CONFIG), ...registrySet(command)];
  }
}
function analyzeInstall(command) {
  const install = matchInstall(command);
  if (!install) return null;
  const { pattern } = install;
  const table = pattern.npmExec ? NPM_EXEC_FLAGS : FLAG_TABLES[pattern.flags];
  const out = { pattern, named: [], packages: [], unparsed: [], customIndex: [], ambiguous: [] };
  const add = (raw) => {
    const t = classifyToken(raw, pattern);
    if (t.pkg) {
      out.named.push({ raw, pkg: t.pkg });
      out.packages.push(t.pkg);
    }
    if (t.unparsed) out.unparsed.push(raw);
  };
  for (const m of command.matchAll(INDEX_ENV)) out.customIndex.push(m[0].trim());
  const headWords = tokenize(install.head);
  headWords.forEach((word2, i) => {
    const { name, inline } = splitFlag(word2, table);
    if (isIndexFlag(table, name)) out.customIndex.push(`${name} ${inline ?? headWords[i + 1] ?? ""}`.trim());
  });
  const words = tokenize(install.args);
  const runner = pattern.kind === "first" || pattern.kind === "create";
  let pkgFlagSeen = false;
  let unknownFlag;
  const execPackages = pattern.flags === "node" && pattern.kind === "first" ? packageFlagValues(pattern.npmExec ? [...headWords, ...words] : headWords, table, Boolean(pattern.preferLocal)) : [];
  if (execPackages.length > 0) {
    execPackages.forEach(add);
    pkgFlagSeen = true;
  }
  if (runner && (install.args.replace(/["']/g, "").match(RUNNER_WORD)?.length ?? 0) > MAX_NESTED) out.ambiguous.push("nested package runners");
  if (pattern.kind === "first" && pattern.ecosystem === "npm" && wrappedManager(command) === null && (hiddenInstall(install.args, "Bash") || hiddenInstall(install.args, "PowerShell"))) out.runnerInstall = true;
  for (let i = 0; i < words.length; i++) {
    const word2 = words[i];
    if (word2.startsWith("-")) {
      const { name, inline } = splitFlag(word2, table);
      const value = inline ?? (takesValue(table, name) && !(pattern.preferLocal && NPM_UNKNOWN_FLAGS.has(name)) ? words[++i] : void 0);
      unknownFlag = value === void 0 && !table.bare.has(name) ? word2 : void 0;
      if (isIndexFlag(table, name)) out.customIndex.push(`${name} ${value ?? ""}`.trim());
      else if (pattern.flags === "node" && (name === "-c" || name === "--call")) out.ambiguous.push(`${name} ${value ?? ""}`.trim());
      else if (table.pkg.has(name) && value !== void 0) {
        pkgFlagSeen = true;
        if (!execPackages.includes(value)) add(value);
      } else if (table.extra.has(name) && value !== void 0) add(value);
      else if (table.source.has(name) && value !== void 0 && isRemoteSource(value)) out.unparsed.push(value);
      else if (`${word2} ${value ?? ""}`.includes("://")) out.customIndex.push(`${word2} ${value ?? ""}`.trim());
      if (name === "--tag" && value !== void 0) out.tag = value;
      continue;
    }
    if (pattern.kind === "run") break;
    if (runner) {
      if (unknownFlag !== void 0) out.ambiguous.push(`${unknownFlag} ${word2}`);
      else if (!pkgFlagSeen) {
        const before = out.packages.length;
        add(pattern.kind === "create" ? createPackage(word2) : word2);
        const pkg = out.packages[before];
        if (pattern.preferLocal && pkg && !pkg.version && !out.tag && !pkg.name.startsWith("@") && word2 === pkg.name) out.localBin = pkg;
      }
      break;
    }
    add(word2);
  }
  return out;
}
function isRemoteSource(token) {
  return /:\/\/|^(?:git|hg|svn|bzr)\+|@|^(?:\\\\|\/\/)/i.test(token);
}
var NPM_NON_REGISTRY = /[:\\]|^[.~/]|\.(?:tgz|tar|tar.gz)$|^[^@][^/]*\//i;
var NPM_NAME = /^(?:@[\w.~-]+\/)?[\w.~-]+$/;
var ARCHIVE = /\.(?:whl|zip|tgz|tar|tar\.gz|tar\.bz2|tar\.xz)$/i;
function classifyToken(token, pattern) {
  const { ecosystem } = pattern;
  if (ecosystem === "npm") {
    const alias = token.match(/^(?:@[\w.~-]+\/)?[\w.~-]+@npm:(.+)$/i);
    if (alias) return /@npm:/i.test(alias[1]) ? { unparsed: true } : classifyToken(alias[1], pattern);
    if (pattern.localPaths && !/^[\\/]{2}|\.(?:tgz|tar|tar.gz)$/i.test(token) && /^(?:\.{1,2}(?:[\\/]|$)|[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(token)) return {};
    if (NPM_NON_REGISTRY.test(token)) return { unparsed: true };
    const pkg2 = parsePackageToken(token, ecosystem);
    const spec = pkg2?.version?.replace(/^~>?(?=[\sv=xX*\d])/, "");
    if (spec && NPM_NON_REGISTRY.test(spec)) return { unparsed: true };
    return pkg2 && NPM_NAME.test(pkg2.name) ? { pkg: pkg2 } : { unparsed: true };
  }
  if (ecosystem === "pypi") {
    const spec = pipSpec(token);
    const at = pattern.kind === "first" ? spec.match(/^([A-Za-z0-9_.-]+)@([^:/@]+)$/) : null;
    if (at) return { pkg: { name: at[1], version: at[2] === "latest" ? void 0 : at[2] } };
    if (isRemoteSource(spec) || ARCHIVE.test(spec)) return { unparsed: true };
    if (/^[.~/]|[\\/]/.test(spec)) return /[=<>!]/.test(spec) ? { unparsed: true } : {};
    const pkg2 = parsePackageToken(token, ecosystem);
    return pkg2 ? { pkg: pkg2 } : { unparsed: true };
  }
  if (pattern.remoteOnly && !token.includes("@")) return {};
  const pkg = parsePackageToken(token, ecosystem);
  return pkg ? { pkg } : { unparsed: true };
}
var BASH_OVERRIDE = /^[ \t]*(?:[A-Za-z_][A-Za-z0-9_]*=\S*[ \t]+)*SKIP_PACKAGE_GUARD=1(?=[ \t]|$)/;
var PS_OVERRIDE = /^\s*\$(?:env|Env|ENV):SKIP_PACKAGE_GUARD=1\s*(?:;|\r?\n)/;
function checkOverride(command) {
  return !overrideLockedRun && rawOverride(command);
}
var overrideLockedRun = false;
function rawOverride(command) {
  return BASH_OVERRIDE.test(command) || PS_OVERRIDE.test(command);
}
function checkMaliciousPackage(name, version, ecosystem) {
  if (ecosystem !== "pypi" && ecosystem !== "npm") {
    return { blocked: false };
  }
  const ecosystemKey = ecosystem;
  const list = loadBlocklist();
  if ("unavailable" in list) return { blocked: false, unavailable: list.unavailable };
  const records = list[ecosystemKey].get(normalizeName(name, ecosystemKey));
  if (!records) return { blocked: false };
  const pinned = canonicalVersion(version, ecosystemKey);
  const results = records.map((record) => checkRecord(record, name, pinned, ecosystemKey));
  const found = results.find((r) => r.blocked) ?? results.find((r) => r.unavailable) ?? results.find((r) => r.warning) ?? { blocked: false };
  const pins = [...new Set(results.flatMap((r) => r.pins ?? []))];
  const pinReason = [...new Set(results.flatMap((r) => r.pinReason ?? []))].join("; ") || void 0;
  return !found.blocked && pins.length ? { ...found, pins, pinReason } : found;
}
var RECORD_FAULT = "blocklist record for";
function checkRecord(entry, name, version, ecosystem) {
  const malformed = (why) => ({ blocked: false, unavailable: `${RECORD_FAULT} "${name}" is malformed: ${why}` });
  if (!isRegistry(entry)) return malformed("the record is not an object");
  const pins = Array.isArray(entry.blocked_versions) ? entry.blocked_versions.filter((v) => typeof v === "string") : [];
  const reason = typeof entry.reason === "string" && entry.reason ? entry.reason : void 0;
  if (entry.blocked_all === true) return { blocked: true, reason: reason ?? `Package "${name}" is entirely blocked` };
  if (version && pins.some((v) => canonicalVersion(v, ecosystem) === version)) {
    return { blocked: true, reason: reason ?? `Version ${version} of "${name}" is known malicious` };
  }
  const problem = recordProblem(entry);
  if (problem) return malformed(problem);
  if (!version && pins.length > 0) {
    return { blocked: false, warning: `Package "${name}" has known malicious versions: ${pins.join(", ")}. Ensure you are installing a safe version.`, pins, pinReason: reason };
  }
  return { blocked: false };
}
function normalizeName(name, ecosystem) {
  const lower = name.toLowerCase();
  return ecosystem === "pypi" ? lower.replace(/[-_.]+/g, "-") : lower;
}
var blocklistReader = null;
var blocklistCache = null;
function readBlocklistFile() {
  let first;
  for (const rel of ["./malicious-packages.json", "./shared/malicious-packages.json"]) {
    try {
      return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    } catch (err) {
      first ??= err;
    }
  }
  throw first;
}
var errorText = (err) => (err instanceof Error ? err.message : String(err)).slice(0, 200);
function isRegistry(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function recordProblem(entry) {
  const { blocked_all: all, blocked_versions: versions } = entry;
  if (all === void 0 && versions === void 0) return "it has neither blocked_all nor blocked_versions";
  if (all !== void 0 && typeof all !== "boolean") return "blocked_all is not a boolean";
  if (versions !== void 0 && (!Array.isArray(versions) || versions.some((v) => typeof v !== "string"))) {
    return "blocked_versions is not an array of strings";
  }
  return null;
}
function readOverlay() {
  const file = process.env.CCV3_BLOCKLIST_OVERLAY || join3(homedir3(), ".claude", "state", "blocklist", "overlay.json");
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (isRegistry(parsed)) return parsed;
    console.error("[package-install-guard] blocklist overlay ignored: it is not an object");
  } catch (err) {
    if (err.code !== "ENOENT") console.error(`[package-install-guard] blocklist overlay ignored: ${errorText(err)}`);
  }
  return null;
}
function overlayBlock(record, name) {
  const problem = isRegistry(record) ? recordProblem(record) : "the record is not an object";
  if (problem) console.error(`[package-install-guard] blocklist overlay record "${name}" is malformed: ${problem}`);
  if (!isRegistry(record)) return null;
  const all = record.blocked_all === true;
  const pins = Array.isArray(record.blocked_versions) ? record.blocked_versions.filter((v) => typeof v === "string") : [];
  return all || pins.length ? { blocked_all: all, blocked_versions: pins, reason: record.reason } : null;
}
function loadBlocklist() {
  if (blocklistCache) return blocklistCache;
  let text;
  try {
    text = (blocklistReader ?? readBlocklistFile)();
  } catch (err) {
    return blocklistCache = { unavailable: `blocklist unreadable: ${errorText(err)}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return blocklistCache = { unavailable: `blocklist parse error: ${errorText(err)}` };
  }
  if (!isRegistry(parsed) || !isRegistry(parsed.npm) || !isRegistry(parsed.pypi)) {
    return blocklistCache = { unavailable: "blocklist has the wrong shape (expected an object with npm and pypi)" };
  }
  const index = (registry, ecosystem) => {
    const byName = /* @__PURE__ */ new Map();
    for (const [key, record] of Object.entries(registry)) {
      const name = normalizeName(key, ecosystem);
      const same = byName.get(name);
      if (same) same.push(record);
      else byName.set(name, [record]);
    }
    return byName;
  };
  const lists = { npm: index(parsed.npm, "npm"), pypi: index(parsed.pypi, "pypi") };
  const overlay = readOverlay();
  for (const ecosystem of ["npm", "pypi"]) {
    const added = overlay?.[ecosystem];
    if (!isRegistry(added)) continue;
    for (const [key, record] of Object.entries(added)) {
      const block = overlayBlock(record, key);
      if (!block) continue;
      const name = normalizeName(key, ecosystem);
      lists[ecosystem].set(name, [...lists[ecosystem].get(name) ?? [], block]);
    }
  }
  return blocklistCache = lists;
}
function resetBlocklistForTest(reader) {
  blocklistReader = reader;
  blocklistCache = null;
}
var PEP440 = /^v?(\d+!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|a|beta|b|preview|pre|c|rc)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/;
var PRE_LETTER = { alpha: "a", a: "a", beta: "b", b: "b", preview: "rc", pre: "rc", c: "rc", rc: "rc" };
var noLeadingZeros = (n = "0") => n.replace(/^0+(?=\d)/, "");
function pep440Key(v) {
  const lower = v.trim().toLowerCase();
  const m = lower.match(PEP440);
  if (!m) return lower.replace(/^v/, "");
  const [, epoch, release, pre, preN, implicitPost, post, postN, dev, devN, local] = m;
  const segments = release.split(".").map((n) => noLeadingZeros(n));
  while (segments.length > 1 && segments[segments.length - 1] === "0") segments.pop();
  let key = segments.join(".");
  const epochNumber = noLeadingZeros(epoch?.slice(0, -1));
  if (epochNumber !== "0") key = `${epochNumber}!${key}`;
  if (pre) key += PRE_LETTER[pre] + noLeadingZeros(preN);
  if (implicitPost !== void 0 || post) key += `.post${noLeadingZeros(implicitPost ?? postN)}`;
  if (dev) key += `.dev${noLeadingZeros(devN)}`;
  if (local) key += local.replace(/[-_]/g, ".");
  return key;
}
var NPM_ONE_VERSION = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?)(?:\+[0-9A-Za-z.-]+)?$/;
function npmCleanVersion(version) {
  const m = version?.trim().match(/^[=v\s]*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return version;
  const pre = m[4]?.split(".").map((part) => /^\d+$/.test(part) ? String(Number(part)) : part).join(".");
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${pre ? `-${pre}` : ""}`;
}
function canonicalVersion(version, ecosystem) {
  if (!version) return void 0;
  if (ecosystem === "pypi") return pep440Key(version);
  const v = version.trim().replace(/^=/, "").replace(/^v/, "");
  return NPM_ONE_VERSION.exec(v)?.[1];
}
var EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
async function checkOsvAdvisory(name, version, ecosystem) {
  if (ecosystem !== "pypi" && ecosystem !== "npm") {
    return { blocked: false };
  }
  const osvEcosystem = ecosystem === "pypi" ? "PyPI" : "npm";
  try {
    const known = version !== void 0 && (ecosystem === "pypi" || EXACT_SEMVER.test(version));
    const vulns = await queryOsv(name, known ? version : void 0, osvEcosystem);
    if (vulns === null) return { blocked: false, timedOut: true };
    const scope = known ? "" : " The version to install is unknown (no exact version in the command), so this advisory may not apply to it.";
    const malware = vulns.find((v) => v.id?.startsWith("MAL-"));
    if (malware) {
      return {
        blocked: true,
        advisoryId: malware.id,
        warning: `OSV.dev reports malware: ${malware.id}. ${malware.summary || malware.details?.slice(0, 200) || "No details available"}.${scope}`
      };
    }
    const critical = vulns.find((v) => {
      const severity = v.database_specific?.severity || v.severity?.find((s) => s.type === "CVSS_V3")?.score;
      if (typeof severity === "string") return severity === "CRITICAL";
      if (typeof severity === "number") return severity >= 9;
      return false;
    });
    if (critical) {
      return {
        blocked: known,
        ask: !known,
        advisoryId: critical.id,
        warning: `OSV.dev reports CRITICAL vulnerability: ${critical.id}. ${critical.summary || "No summary"}.${scope}`
      };
    }
    const high = vulns.find((v) => {
      const severity = v.database_specific?.severity || v.severity?.find((s) => s.type === "CVSS_V3")?.score;
      if (typeof severity === "string") return severity === "HIGH";
      if (typeof severity === "number") return severity >= 7 && severity < 9;
      return false;
    });
    if (high) {
      return {
        blocked: false,
        advisoryId: high.id,
        warning: `OSV.dev reports HIGH severity vulnerability: ${high.id}. ${high.summary || "No summary"}.${scope}`
      };
    }
    return { blocked: false };
  } catch {
    return { blocked: false };
  }
}
function queryOsv(name, version, ecosystem) {
  return new Promise((resolve3) => {
    const body = {
      package: { name, ecosystem }
    };
    if (version) {
      body.version = version;
    }
    const postData = JSON.stringify(body);
    const timer = setTimeout(() => resolve3(null), 5e3);
    const req = https.request(
      {
        hostname: "api.osv.dev",
        path: "/v1/query",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(postData)
        },
        timeout: 5e3
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk.toString();
        });
        res.on("end", () => {
          clearTimeout(timer);
          try {
            const json = JSON.parse(data);
            resolve3(json.vulns || []);
          } catch {
            resolve3([]);
          }
        });
      }
    );
    req.on("error", () => {
      clearTimeout(timer);
      resolve3([]);
    });
    req.on("timeout", () => {
      req.destroy();
      clearTimeout(timer);
      resolve3(null);
    });
    req.write(postData);
    req.end();
  });
}
async function checkPackageAge(name, ecosystem, requestedVersion) {
  if (ecosystem !== "pypi" && ecosystem !== "npm") {
    return { ageHours: null, blocked: false };
  }
  try {
    const { date: publishDate, notFound, timedOut } = await fetchPublishDate(name, ecosystem, requestedVersion);
    if (timedOut) {
      return { ageHours: null, blocked: false, timedOut: true };
    }
    if (notFound) {
      return { ageHours: null, blocked: false, notFound: true };
    }
    if (!publishDate) {
      return { ageHours: null, blocked: false };
    }
    const ageMs = Date.now() - publishDate.getTime();
    const ageHours = ageMs / (1e3 * 60 * 60);
    if (ageHours < 24) {
      return {
        ageHours,
        blocked: true,
        warning: `Package "${name}" was published less than 24 hours ago (${Math.round(ageHours)}h). This is suspicious for supply-chain attacks.`
      };
    }
    if (ageHours < 168) {
      const ageDays = Math.round(ageHours / 24);
      return {
        ageHours,
        blocked: false,
        warning: `Package "${name}" was published ${ageDays} day(s) ago. Proceed with caution.`
      };
    }
    return { ageHours, blocked: false };
  } catch {
    return { ageHours: null, blocked: false, error: "Registry check failed (network)" };
  }
}
function publishDateFromRegistryJson(json, ecosystem, requestedVersion) {
  const doc = json;
  if (!doc) return null;
  if (ecosystem === "pypi") {
    const exact2 = requestedVersion && PEP440.test(requestedVersion.toLowerCase()) ? requestedVersion.replace(/^v/i, "") : void 0;
    const wanted = exact2 ? pep440Key(exact2) : void 0;
    const releaseKey = exact2 ? doc.releases?.[exact2] ? exact2 : Object.keys(doc.releases ?? {}).find((k) => pep440Key(k) === wanted) : void 0;
    const version2 = releaseKey ?? doc.info?.version;
    let newest = null;
    for (const file of doc.releases?.[version2] ?? []) {
      const d = file?.upload_time_iso_8601 ? new Date(file.upload_time_iso_8601) : null;
      if (d && !Number.isNaN(d.getTime()) && (!newest || d > newest)) newest = d;
    }
    return newest;
  }
  const pin = requestedVersion?.replace(/^=+/, "");
  const exact = pin && /^v?\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(pin) ? pin.replace(/^v/, "") : void 0;
  const tags = doc["dist-tags"] ?? {};
  const tagged = requestedVersion && Object.prototype.hasOwnProperty.call(tags, requestedVersion) ? tags[requestedVersion] : void 0;
  let version = exact && doc.time?.[exact] ? exact : tagged ?? tags.latest;
  if (!exact && tagged === void 0 && requestedVersion && /\d/.test(requestedVersion) && requestedVersion.includes("-")) {
    version = newestNpmVersion(doc.time) ?? version;
  }
  const timeEntry = doc.time?.[version];
  return timeEntry ? new Date(timeEntry) : null;
}
function newestNpmVersion(time) {
  let best;
  for (const [v, t] of Object.entries(time ?? {})) {
    if (v === "created" || v === "modified" || Number.isNaN(Date.parse(t))) continue;
    if (!best || Date.parse(t) > Date.parse(time[best])) best = v;
  }
  return best;
}
function fetchPublishDate(name, ecosystem, requestedVersion) {
  return new Promise((resolve3) => {
    const unknown = { date: null, notFound: false };
    const url = ecosystem === "pypi" ? `https://pypi.org/pypi/${encodeURIComponent(name)}/json` : `https://registry.npmjs.org/${encodeURIComponent(name)}`;
    const late = { ...unknown, timedOut: true };
    const timer = setTimeout(() => {
      resolve3(late);
    }, 5e3);
    const req = https.get(url, { timeout: 5e3 }, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk.toString();
      });
      res.on("end", () => {
        clearTimeout(timer);
        if (res.statusCode === 404) {
          resolve3({ date: null, notFound: true });
          return;
        }
        try {
          resolve3({ date: publishDateFromRegistryJson(JSON.parse(data), ecosystem, requestedVersion), notFound: false });
        } catch {
          resolve3(unknown);
        }
      });
    });
    req.on("error", () => {
      clearTimeout(timer);
      resolve3(unknown);
    });
    req.on("timeout", () => {
      req.destroy();
      clearTimeout(timer);
      resolve3(late);
    });
  });
}
function stripEnvPrefix(command) {
  return command.replace(/^(\s*[A-Za-z_][A-Za-z0-9_]*=[^\s]*\s+)*/, "");
}
function tokenize(command) {
  const tokens = [];
  let current = "";
  let inQuote = null;
  for (const ch of command) {
    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === " " || ch === "	") {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}
function parsePackageToken(token, ecosystem) {
  if (ecosystem === "pypi") {
    const match = pipSpec(token).match(/^([a-zA-Z0-9_.-]+)(?:\[.*?\])?(?:[=<>~!]+(.+))?$/);
    if (match) {
      return { name: match[1], version: match[2] || void 0 };
    }
  } else if (ecosystem === "npm") {
    if (token.startsWith("@")) {
      const lastAt = token.lastIndexOf("@");
      if (lastAt > 0) {
        const name = token.slice(0, lastAt);
        const version = token.slice(lastAt + 1);
        if (name.includes("/")) {
          return { name, version: version || void 0 };
        }
      }
      return { name: token, version: void 0 };
    } else {
      const atIdx = token.indexOf("@");
      if (atIdx > 0) {
        return { name: token.slice(0, atIdx), version: token.slice(atIdx + 1) || void 0 };
      }
      return { name: token, version: void 0 };
    }
  } else if (ecosystem === "go") {
    const atIdx = token.indexOf("@");
    if (atIdx > 0) {
      return { name: token.slice(0, atIdx), version: token.slice(atIdx + 1) };
    }
    return { name: token, version: void 0 };
  } else if (ecosystem === "composer") {
    const colonIdx = token.indexOf(":");
    if (colonIdx > 0) {
      return { name: token.slice(0, colonIdx), version: token.slice(colonIdx + 1) };
    }
    return { name: token, version: void 0 };
  } else {
    return { name: token, version: void 0 };
  }
  return null;
}
function outputAllowWithAdvisory(advisory) {
  const output = {
    hookSpecificOutput: {
      additionalContext: advisory
    }
  };
  console.log(JSON.stringify(output));
}
function outputAllowOk() {
  outputContinue();
}
function readStdin() {
  return readFileSync(0, "utf-8");
}
var OVERRIDE_HINT = "To override: prefix command with SKIP_PACKAGE_GUARD=1";
var OVERRIDE = OVERRIDE_HINT;
function asksFor(segment, install, cwd, tool) {
  if (!install) {
    if (encodedCommands(segment).bad) {
      return [`Encoded PowerShell command the guard cannot read: "${segment.slice(0, 200)}". It is not valid base64 of UTF-16 text, or it is empty, so no package check ran. Confirm it.`];
    }
    const rule = ecosystemRule(segment);
    if (rule?.source) return [`Non-registry source change: ${segment.slice(0, 200)}. It adds, changes, removes or disables a ${rule.ecosystem} package source that stays for later installs. No blocklist, OSV or age check will cover later installs from it.`];
    if (rule) return [`No blocklist, OSV or age check exists for ${rule.ecosystem} packages: ${segment.slice(0, 200)}.`];
    return [`Install command the guard cannot parse: "${segment.slice(0, 200)}". No package check ran. Run it as a plain install (no wrapper or leader) or confirm it.`];
  }
  const asks = [];
  const { pattern } = install;
  const commandWord = stripPrefixes(segment).split(/\s/)[0];
  if (tool !== "PowerShell" && commandWord.startsWith("$")) {
    asks.push(`The command word is an unquoted variable (${commandWord}). Bash splits its value into words, so it may run another program. Quote it ("$VAR") or confirm it.`);
  }
  if (pattern.kind === "lockfile" && cwd === null) {
    asks.push("Lockfile install in a folder the guard cannot vouch for (a cd, a folder option or an expansion in the command). Nothing pinned to check.");
  } else if (pattern.kind === "lockfile" && cwd !== null && !["package-lock.json", "npm-shrinkwrap.json"].some((f) => existsSync(join3(cwd, f)))) {
    asks.push(`Lockfile install with no package-lock.json in ${cwd}. Nothing pinned to check.`);
  }
  if (install.unparsed.length > 0) {
    asks.push(`Non-registry source: ${install.unparsed.join(", ")}. A URL, VCS, github:, user/repo, path or tarball install skips the blocklist, OSV and age checks.`);
  }
  if (install.customIndex.length > 0) {
    asks.push(`Custom package index: ${install.customIndex.join(", ")}. The checks read the public PyPI or npm registry, not this index.`);
  }
  if (install.runnerInstall) {
    asks.push("A package runner runs more text after its package, and that text holds an install the guard cannot read (npx tool npm install x). The package it installs is not checked. Run the install as its own command, or confirm.");
  }
  if (install.ambiguous.length > 0) {
    asks.push(`Runner flag the guard cannot read: ${install.ambiguous.join(", ")}. The flag may take the next word as its value, so the package that runs is not known.`);
  }
  if (pattern.ecosystem !== "pypi" && pattern.ecosystem !== "npm") {
    const names = install.packages.map((p) => p.name).join(", ") || segment.slice(0, 200);
    asks.push(`No blocklist, OSV or age check exists for ${pattern.ecosystem} packages: ${names}.`);
  }
  return asks;
}
var LOCAL_BIN_MAX_LEVELS = 10;
var RC_FILES = [".npmrc", ".yarnrc.yml", "bunfig.toml", "pip.conf", "pip.ini", "uv.toml"];
var HOME_RC_FILES = [".npmrc", ".yarnrc.yml", ".bunfig.toml", ".config/pip/pip.conf", ".pip/pip.conf", ".config/uv/uv.toml", "AppData/Roaming/pip/pip.ini"];
var RC_MAX_BYTES = 64 * 1024;
var RC_PUBLIC_HOSTS = /* @__PURE__ */ new Set(["npmjs.org", "registry.npmjs.org", "registry.yarnpkg.com", "pypi.org", "files.pythonhosted.org"]);
var RC_KEY = /^(?:@[^\s=:'"]+:)?(?:registry|npmRegistryServer|index[-_]url|extra[-_]index[-_]url|find[-_]links)$/i;
var RC_LINE = /^\s*["']?([^\s=:"']+(?::[^\s=:"']+)?)["']?\s*[=:]\s*(.*)$/;
var URL_IN_VALUE = /[a-z][a-z0-9+.-]*:\/\/[^\s"',}]+/i;
function readRcFile(path) {
  try {
    const st = statSync2(path);
    if (!st.isFile()) return null;
    const fd = openSync2(path, "r");
    try {
      const buf = Buffer.alloc(RC_MAX_BYTES);
      return { text: buf.toString("utf8", 0, readSync2(fd, buf, 0, RC_MAX_BYTES, 0)), truncated: st.size > RC_MAX_BYTES };
    } finally {
      closeSync2(fd);
    }
  } catch {
    return null;
  }
}
function rcValueHost(value) {
  const url = value.match(URL_IN_VALUE)?.[0] ?? value.trim().replace(/^["']|["']$/g, "");
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}
function rcFileSettings(file, text) {
  const keyOk = (key) => RC_KEY.test(key) || file.endsWith("uv.toml") && key.toLowerCase() === "url";
  const lines = text.split(/\r?\n/);
  const out = [];
  const judge = (key, value) => {
    const host = rcValueHost(value);
    if (host === null || !RC_PUBLIC_HOSTS.has(host)) out.push(`${file} (${key}=${host ?? value.trim().slice(0, 60)})`);
  };
  lines.forEach((line, i) => {
    if (/^\s*[#;]/.test(line)) return;
    const m = line.match(RC_LINE);
    if (!m || !keyOk(m[1])) return;
    if (m[2].trim() !== "") judge(m[1], m[2]);
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]) && !/^\s*[#;]/.test(lines[j]) && !/^\s+[\w.-]+\s*=/.test(lines[j]); j++) judge(m[1], lines[j]);
  });
  return out;
}
var RC_GATE_NAMES = /npm|pnpm|yarn|pip|poetry|pdm|conda|mamba|cargo|brew|composer|deno|dnx|dotnet|nuget|choco|cinst|winget|npx|bunx|uvx|python|(?:install|save|update)-/;
var RC_GATE_SHORT = /(?<![a-z0-9])(?:go|gem|uv|py|bun|cup)(?![a-z])/;
var RC_GATE_CONFIG = /registry|index-url|index_url|find-links|find_links|userconfig|globalconfig|npm_config|\.npmrc|\.yarnrc|bunfig|pip\.(?:ini|conf)|uv\.toml|iex|invoke-expression|start-process|saps/;
var RC_GATE_HIDDEN = /[$`{]/;
var RC_GATE_ENCODED = /[-/]e(?:c|n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?(?=[\s:=]|$)/;
function mayInstall(command) {
  if (RC_GATE_HIDDEN.test(command)) return true;
  const joined = command.toLowerCase().replace(/\\\r?\n/g, "");
  const plain = joined.replace(/[\\'"^]/g, "");
  const unquoted = joined.replace(/['"^]/g, "");
  return [plain, unquoted].some((text) => RC_GATE_NAMES.test(text) || RC_GATE_SHORT.test(text) || RC_GATE_CONFIG.test(text) || RC_GATE_ENCODED.test(text));
}
function rcFileMarkers(cwd) {
  const dirs = /* @__PURE__ */ new Set();
  let dir = resolve2(cwd);
  for (let level = 0; level < LOCAL_BIN_MAX_LEVELS; level++) {
    dirs.add(dir);
    const parent = dirname2(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const paths = /* @__PURE__ */ new Set();
  for (const d of dirs) for (const name of RC_FILES) paths.add(join3(d, name));
  try {
    const home = resolve2(process.env.CCV3_GUARD_RC_HOME || homedir3());
    for (const name of [...RC_FILES, ...HOME_RC_FILES]) paths.add(join3(home, name));
  } catch {
  }
  if (process.env.APPDATA) paths.add(join3(resolve2(process.env.APPDATA), "pip", "pip.ini"));
  const out = [];
  for (const path of paths) {
    const rc = readRcFile(path);
    if (rc === null) continue;
    out.push(...rcFileSettings(path, rc.text));
    if (rc.truncated) out.push(`${path} (larger than ${RC_MAX_BYTES} bytes, not fully read)`);
  }
  return [...new Set(out)];
}
function hasLocalBin(name, cwd) {
  let dir = resolve2(cwd);
  for (let level = 0; level < LOCAL_BIN_MAX_LEVELS; level++) {
    try {
      if (statSync2(join3(dir, "node_modules", ".bin", name)).isFile() && (level === 0 || statSync2(join3(dir, "node_modules", ".package-lock.json")).isFile())) return true;
    } catch {
    }
    const parent = dirname2(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  return false;
}
var BLOCKLIST_UNAVAILABLE = "The malicious-package blocklist could not be read";
function blocklistAsk(faults) {
  const remedy = faults.some((f) => f.startsWith(RECORD_FAULT)) ? "Confirm, or correct the named record in .claude/hooks/src/shared/malicious-packages.json, run npm run build in ~/continuous-claude/.claude/hooks (never in ~/.claude/hooks), then sync." : "Confirm, or restore dist/malicious-packages.json: run npm run build in ~/continuous-claude/.claude/hooks (never in ~/.claude/hooks), then sync.";
  return `${BLOCKLIST_UNAVAILABLE} (${faults.join("; ")}). The guard cannot tell whether this install is listed as malicious. ${remedy}`;
}
function localCheck(name, version, ecosystem, checks = {}) {
  try {
    const typo = (checks.typo ?? checkTyposquat)(name, ecosystem);
    if (typo.isTyposquat) {
      return { deny: `PACKAGE SECURITY: Suspected typosquat. "${name}" looks like "${typo.similarTo}". ${typo.reason}. Package: ${name}. ${OVERRIDE}` };
    }
    const mal = (checks.malicious ?? checkMaliciousPackage)(name, version, ecosystem);
    if (mal.blocked) {
      return { deny: `PACKAGE SECURITY: Known malicious package/version. ${mal.reason}. Package: ${name}${version ? "@" + version : ""}. ${OVERRIDE}` };
    }
    return { warning: mal.warning, unavailable: mal.unavailable, pins: mal.pins, pinReason: mal.pinReason };
  } catch (err) {
    return { unavailable: `local check failed for "${name}": ${errorText(err)}` };
  }
}
var NO_TYPOSQUAT = (() => ({ isTyposquat: false }));
function checkLocal(segment, cwd, tool) {
  const install = analyzeInstall(segment);
  const asks = asksFor(segment, install, cwd, tool);
  const advisories = [];
  const ecosystem = install?.pattern.ecosystem;
  if (ecosystem !== "pypi" && ecosystem !== "npm") return { asks, advisories };
  const trailingAt = /\S@(?=\s|$)/.test(segment);
  const binRuns = (p) => p === install.localBin && cwd !== null && !trailingAt && hasLocalBin(p.name, cwd);
  const packages = install.packages.filter((p) => !binRuns(p) || localBinDistrusted);
  const faults = [];
  const lookups = [];
  const unpinnedListed = [];
  for (const pkg of packages) {
    const raw = install.named.find((n) => n.pkg === pkg)?.raw ?? "";
    const exact = ecosystem !== "pypi" || EXACT_PIN.test(pipSpec(raw));
    const fromBin = binRuns(pkg);
    let local = localCheck(pkg.name, pkg.version, ecosystem, fromBin ? { typo: NO_TYPOSQUAT } : {});
    if (!local.deny && !exact) local = localCheck(pkg.name, void 0, ecosystem);
    if (local.deny) return { asks, advisories, deny: local.deny };
    if (local.warning) advisories.push(local.warning);
    if (ecosystem === "npm" && local.pins) unpinnedListed.push({ name: pkg.name, pins: local.pins, reason: local.pinReason });
    if (local.unavailable) faults.push(local.unavailable);
    if (fromBin) continue;
    lookups.push({
      name: pkg.name,
      ecosystem,
      // A range is named as typed: litellm@1.0 would read as a pin.
      shown: exact ? `${pkg.name}${pkg.version ? "@" + pkg.version : ""}` : pipSpec(raw),
      // npm: =1.2.5 and v1.2.5 are asked about as 1.2.5, or OSV answers for every version of the name.
      osvVersion: !exact ? void 0 : ecosystem === "npm" ? canonicalVersion(pkg.version, ecosystem) : pkg.version,
      // F15 repair: npm install --tag next x installs the next tag, so age that one.
      // npm installs 1.2.5 for 1.2.5+x and 01.2.5, so that is the release to age.
      ageVersion: (ecosystem === "npm" ? npmCleanVersion(pkg.version) : pkg.version) ?? install.tag
    });
  }
  if (unpinnedListed.length > 0) {
    const listed = unpinnedListed.map((p) => `${p.name} (${p.pins.join(", ")})${p.reason ? `: ${p.reason}` : ""}`).join("; ");
    const first = unpinnedListed[0].name;
    return { asks, advisories, deny: `PACKAGE SECURITY: Known malicious versions of ${listed}. A bare name, a tag or a range may install one. Check the package first. Pin an exact version that is not listed: install --save-exact ${first}@<version>. ${OVERRIDE}` };
  }
  const unpinned = unpinnedPipPackages(segment);
  if (unpinned.length > 0) {
    return { asks, advisories, deny: `PACKAGE SECURITY: Unpinned pip install. Every pip install needs an exact == pin. Unpinned: ${unpinned.join(", ")}. Pin each one, for example ${unpinned[0]}==<version>, with a version at least 7 days old on PyPI.` };
  }
  return { asks, advisories, faults, lookups };
}
async function runLookup(lookup, into, denied) {
  const osv = checkOsvAdvisory(lookup.name, lookup.osvVersion, lookup.ecosystem).then((r) => {
    if (r.blocked) {
      into.deny = `PACKAGE SECURITY: ${r.warning} Advisory: ${r.advisoryId}. Package: ${lookup.shown}. ${OVERRIDE}`;
      denied();
    } else if (r.ask) into.osvAsk = `${r.warning} Advisory: ${r.advisoryId}. Package: ${lookup.shown}. Pin an exact version to check it, or confirm.`;
    else if (r.warning) into.osvNote = `OSV ADVISORY: ${r.warning}`;
    return r.timedOut;
  });
  const age = checkPackageAge(lookup.name, lookup.ecosystem, lookup.ageVersion).then((r) => {
    if (r.blocked) {
      into.deny ??= `PACKAGE SECURITY: ${r.warning} Package: ${lookup.name}. ${OVERRIDE}`;
      denied();
    } else if (r.warning) into.ageNote = `PACKAGE ADVISORY: ${r.warning}`;
    if (r.notFound) into.ageAsk = `Package "${lookup.name}" was not found on the registry (404). Check the name or confirm.`;
    return r.timedOut;
  });
  const [osvLate, ageLate] = await Promise.all([osv, age]);
  into.unchecked = Boolean(osvLate || ageLate);
}
async function runLookups(lookups, budgetMs) {
  const results = lookups.map(() => ({ unchecked: true }));
  if (lookups.length === 0 || budgetMs <= 0) return results;
  let next = 0;
  let stopped = false;
  let denied;
  const firstDeny = new Promise((resolve3) => {
    denied = () => {
      stopped = true;
      resolve3();
    };
  });
  const worker = async () => {
    while (!stopped && next < lookups.length) {
      const i = next++;
      try {
        await runLookup(lookups[i], results[i], denied);
      } catch (err) {
        logGuardError("package-install-guard", err);
      }
    }
  };
  let timer;
  const deadline = new Promise((resolve3) => {
    timer = setTimeout(resolve3, budgetMs);
  });
  const workers = Array.from({ length: Math.min(LOOKUP_CONCURRENCY, lookups.length) }, worker);
  await Promise.race([Promise.all(workers), firstDeny, deadline]);
  stopped = true;
  clearTimeout(timer);
  return results;
}
async function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch (err) {
    logGuardError("package-install-guard", err);
    outputContinue();
    return;
  }
  const shell = readShellCommand(input);
  if (shell.kind === "not-shell") {
    outputContinue();
    return;
  }
  if (shell.kind === "unreadable") {
    const reason = `PACKAGE SECURITY: Unreadable command text. ${shell.tool} has no string field "${shell.field}", so the install check cannot run.`;
    logGuardDecision("package-install-guard", input, "deny", "unreadable command text", { command: shell.tool });
    outputDeny(reason);
    return;
  }
  const command = shell.text;
  if (!command) {
    outputContinue();
    return;
  }
  overrideLockedRun = overrideLocked(input);
  localBinDistrusted = process.env.CCV3_GUARD_REMOVAL_DISTRUST !== "0" && mayRemove(command);
  if (overrideLockedRun) OVERRIDE = OVERRIDE_IGNORED_NOTE;
  const payloadCwd = mayRunUnderCmd(shell.tool) ? null : typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const rcMarkers = payloadCwd === null || !mayInstall(command) ? [] : rcFileMarkers(payloadCwd);
  const plans = shell.dialects.flatMap((dialect) => installPlans(command, dialect, localBinCwd(stripFdRedirects(command, dialect), payloadCwd, dialect), 0, rcMarkers.length > 0 ? true : void 0));
  if (mayRunUnderCmd(shell.tool) && /['"]/.test(command)) {
    const flat = (s) => s.replace(/['"]/g, "").replace(/\s+/g, " ").trim();
    const key = (p) => `${flat(p.segment)}\0${p.cwd ?? ""}`;
    const known = new Set(plans.map(key));
    const unquoted = command.replace(/['"]/g, " ");
    for (const dialect of shell.dialects) {
      for (const plan of installPlans(unquoted, dialect, localBinCwd(stripFdRedirects(unquoted, dialect), payloadCwd, dialect), 0, rcMarkers.length > 0 ? true : void 0)) {
        if (!known.has(key(plan))) plans.push(plan);
      }
    }
  }
  const installs = plans.filter((p, i) => plans.findIndex((q) => q.segment === p.segment && q.cwd === p.cwd) === i);
  const wholeOverride = !overrideLockedRun && PS_OVERRIDE.test(command);
  if (overrideLockedRun && (PS_OVERRIDE.test(command) || rawOverride(command) || installs.some(({ segment }) => rawOverride(segment)))) {
    logGuardDecision("package-install-guard", input, "warn", "override-ignored: SKIP_PACKAGE_GUARD", { command });
  }
  const checked = installs.filter(({ segment }) => !wholeOverride && !checkOverride(segment));
  if (checked.length < installs.length) {
    logGuardDecision("package-install-guard", input, "override", "SKIP_PACKAGE_GUARD", { command });
  }
  if (checked.length === 0) {
    const persistent = !wholeOverride && !checkOverride(command) ? [...new Set(shell.dialects.flatMap((dialect) => persistentConfigMarkers(command, dialect)))] : [];
    if (persistent.length === 0) {
      outputContinue();
      return;
    }
    const decision = isUnattended(input) ? "deny" : "ask";
    logGuardDecision("package-install-guard", input, decision, "persistent registry config", { command });
    outputDeny(`PACKAGE SECURITY: Registry or index change that persists for later installs: ${persistent.join(", ")}. The checks read the public PyPI or npm registry, not this one. ${OVERRIDE}`, decision);
    return;
  }
  const advisories = [];
  const asks = [];
  const faults = /* @__PURE__ */ new Set();
  const lookups = /* @__PURE__ */ new Map();
  const deny = (reason) => {
    logGuardDecision("package-install-guard", input, "deny", reason.replace(/^PACKAGE SECURITY:\s*/, "").split(/\.\s/)[0], { command });
    outputDeny(reason);
  };
  for (const { segment, cwd, tool } of checked) {
    const result = checkLocal(segment, cwd, tool);
    if (result.deny) return deny(result.deny);
    asks.push(...result.asks);
    result.faults?.forEach((f) => faults.add(f));
    advisories.push(...result.advisories);
    result.lookups?.forEach((l) => lookups.set(JSON.stringify([l.ecosystem, l.name, l.osvVersion, l.ageVersion]), l));
  }
  const wanted = [...lookups.values()];
  const results = await runLookups(wanted, DEADLINE_MS - process.uptime() * 1e3);
  const networkDeny = results.find((r) => r.deny)?.deny;
  if (networkDeny) return deny(networkDeny);
  for (const result of results) {
    for (const ask of [result.osvAsk, result.ageAsk]) if (ask) asks.push(ask);
    for (const note of [result.osvNote, result.ageNote]) if (note) advisories.push(note);
  }
  const unchecked = [...new Set(wanted.filter((_, i) => results[i].unchecked).map((l) => l.shown))];
  if (unchecked.length > 0) {
    asks.push(`${NOT_CHECKED}: ${unchecked.join(", ")}. The OSV or registry lookup did not answer in time (the guard answers within ${DEADLINE_MS / 1e3} seconds). Confirm, or install fewer packages in one command.`);
  }
  if (faults.size > 0) asks.push(blocklistAsk([...faults]));
  const scanText = [command, ...shell.dialects.flatMap((dialect) => decodedTexts(command, dialect))].join("\n");
  const config = [.../* @__PURE__ */ new Set([...indexConfigMarkers(scanText), ...shell.dialects.flatMap((dialect) => persistentConfigMarkers(command, dialect)), ...rawConfigMarkers(scanText)])];
  if (config.length > 0 && !asks.some((a) => a.startsWith("Custom package index"))) {
    asks.push(`Custom package index or config in the command: ${config.join(", ")}. The checks read the public PyPI or npm registry, not this index.`);
  }
  if (rcMarkers.length > 0) {
    asks.push(`Registry or index set in an rc file on disk: ${rcMarkers.join(", ")}. The checks read the public PyPI or npm registry, not this one.`);
  }
  if (asks.length > 0) {
    const cannotCheck = asks.some((a) => a.startsWith(BLOCKLIST_UNAVAILABLE) || a.startsWith(NOT_CHECKED));
    const decision = isUnattended(input) || cannotCheck && overrideLockedRun ? "deny" : "ask";
    logGuardDecision("package-install-guard", input, decision, asks[0].split(/\.\s/)[0], { command });
    outputDeny(`PACKAGE SECURITY: ${asks.join(" ")} ${OVERRIDE}`, decision);
    return;
  }
  if (advisories.length > 0) {
    outputAllowWithAdvisory(advisories.join("\n"));
  } else {
    outputAllowOk();
  }
}
if (!process.env.VITEST && /(^|[\\/])package-install-guard\.(mjs|js|ts)$/.test(process.argv[1] || "")) {
  main().catch((err) => {
    logGuardError("package-install-guard", err);
    outputContinue();
  }).finally(() => process.stdout.write("", () => process.exit(0)));
}
export {
  DEADLINE_MS,
  checkMaliciousPackage,
  checkOsvAdvisory,
  checkOverride,
  checkPackageAge,
  extractPackageNames,
  installPlans,
  installSegments,
  isPackageInstallCommand,
  localCheck,
  mayInstall,
  parseEcosystem,
  publishDateFromRegistryJson,
  resetBlocklistForTest,
  stripFdRedirects,
  unpinnedPipPackages
};
