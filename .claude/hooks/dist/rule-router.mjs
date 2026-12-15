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
function underLiveDist(script2, home) {
  if (!script2) return false;
  try {
    return caseKey(realPath(script2)).startsWith(caseKey(realPath(join2(home, ".claude", "hooks", "dist"))) + sep);
  } catch {
    return false;
  }
}
function traceSource(env, script2 = process.argv[1], home = homedir2()) {
  const g = guardSource(env);
  if (g !== "live") return g;
  if (env.CCV3_HOOK_TRACE_DIR) return "probe";
  return underLiveDist(script2, home) ? "live" : "probe";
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

// src/rule-router.ts
import { readFileSync, readdirSync, appendFileSync as appendFileSync2, mkdirSync as mkdirSync2, openSync as openSync2, closeSync as closeSync2, unlinkSync, writeFileSync, rmSync } from "fs";
import { homedir as homedir3, tmpdir } from "os";
import { join as join3, dirname as dirname2 } from "path";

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
var abbrev = (word, min) => word.slice(0, min) + [...word.slice(min)].reduceRight((rest, c) => `(?:${c}${rest})?`, "");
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
function extractShellWrapperPayloads(command) {
  try {
    return wrapperPayloadsFromSegments(parseExecutable(command).segments);
  } catch {
    return [];
  }
}
var WRAPPER_VAL = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'-]\S*)`;
var WRAPPER_OPT = String.raw`-[A-Za-z]\S*(?:\s+(?!push\b)${WRAPPER_VAL})?`;
var WRAPPER_FORCE_PUSH = new RegExp(
  String.raw`git-(?:safe|for)\.ps1["']?(?:\s+${WRAPPER_OPT})*\s+["']?push\b[^\n;&|]*?\s["']?(?:--(?:force|mirror|all|delete|prune)|-[A-Za-z]*[fd][A-Za-z]*(?=[\s"']|$)|[+:]\S)`,
  "i"
);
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

// src/shared/guard-deadline.ts
import { writeSync } from "fs";
import { Script } from "vm";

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

// src/shared/guard-deadline.ts
var GUARD_DEADLINE_MS = {
  "destructive-command-guard": 45e3,
  "pre-pr-gate": 12e3,
  "file-claims": 7e3,
  "commit-preflight": 3500,
  "dc-config-guard": 3500,
  "explore-to-scout": 3500,
  "no-haiku-enforcer": 3500,
  "plan-mode-approval-gate": 3500,
  "rule-router": 3500,
  "scan-scope-guard": 3500
};
function leftMs(guard) {
  return Math.max(0, Math.floor(GUARD_DEADLINE_MS[guard] - process.uptime() * 1e3));
}
function lateReason(guard, decision = "deny") {
  const lead = decision === "deny" ? "BLOCKED" : "CHECK NOT FINISHED";
  return `${lead} (${guard}): the check did not finish inside its time limit of ${GUARD_DEADLINE_MS[guard] / 1e3} s, so this call is not cleared. A busy machine can cause it. Run it again.`;
}
function answerLate(guard, input, decision) {
  const chosen = decision ?? (overrideLocked(input ?? {}) ? "deny" : "ask");
  writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: chosen, permissionDecisionReason: lateReason(guard, chosen) } })}
`);
  logGuardDecision(guard, { session_id: input?.session_id, tool_name: input?.tool_name, tool: input?.tool, agent_id: input?.agent_id }, chosen, "time limit");
  process.exit(0);
}
var SLOT = "__ccv3GuardRun";
var script;
function checkInTime(ms, work) {
  const slots = globalThis;
  const before = slots[SLOT];
  let out = null;
  slots[SLOT] = () => {
    out = { value: work() };
  };
  script ??= new Script(`globalThis.${SLOT}()`);
  try {
    script.runInThisContext({ timeout: Math.max(1, Math.floor(ms)) });
  } catch (err) {
    if (err?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw err;
  } finally {
    slots[SLOT] = before;
  }
  return out;
}
function decideInTime(guard, work, late) {
  const ms = leftMs(guard);
  if (ms < 1) return late();
  const real = console.log;
  const held = [];
  console.log = (...args) => {
    held.push(args);
  };
  let done = null;
  try {
    done = checkInTime(ms, work);
  } finally {
    console.log = real;
    for (const args of held) real(...args);
  }
  if (!done && held.length === 0) late();
}

// src/rule-router.ts
var REARM_SOURCES = /* @__PURE__ */ new Set(["compact", "clear"]);
var COMMAND_TOOLS = /* @__PURE__ */ new Set(["Bash", "PowerShell"]);
var AGENT_TOOLS = /* @__PURE__ */ new Set(["Task", "Agent"]);
function rulesDir() {
  return process.env.CLAUDE_RULES_ONDEMAND_DIR || join3(homedir3(), ".claude", "rules-ondemand");
}
function splitUnquoted(command, tool) {
  const escape = tool === "PowerShell" ? "`" : "\\";
  const out = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      cur += c;
      if (c === escape && quote === '"' && i + 1 < command.length) cur += command[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === escape && i + 1 < command.length) {
      cur += c + command[++i];
      continue;
    }
    if (c === "#" && (cur === "" || /\s$/.test(cur))) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
      continue;
    }
    if (c === ";" || c === "|" || c === "&" || c === "\n") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}
function stripLeaders(segment) {
  let s = segment.trim();
  let prev;
  do {
    prev = s;
    s = s.replace(/^&\s*/, "").replace(/^cmd(\.exe)?\s+\/[cC]\s+/, "").replace(/^env(\s+-u\s+\S+|\s+-i)*\s+/, "").replace(/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, "").replace(/^(sudo|time|npx(\s+-y)?)\s+/, "").trim();
  } while (s !== prev);
  return s;
}
function quotedSegments(command, tool, depth = 0) {
  const top = splitUnquoted(command, tool).map(stripLeaders).filter(Boolean);
  if (depth >= 3) return top;
  let nested = [];
  try {
    nested = [...parseExecutable(command).substitutions, ...extractShellWrapperPayloads(command)];
  } catch {
  }
  return [...top, ...nested.flatMap((n) => quotedSegments(n, tool, depth + 1))];
}
function commandSegments(command, tool) {
  return quotedSegments(command, tool).map((s) => stripLeaders(stripQuotedStrings(s, tool))).filter(Boolean);
}
var test = (patterns, value) => !!patterns && patterns.some((p) => new RegExp(p).test(value));
var LANE_SEGMENT = /^node(?:\.exe)?(?:\s+-[\w-]+(?:=\S+)?)*\s+(?:"[^"]*[\\/]lane\.mjs"|'[^']*[\\/]lane\.mjs'|(?:[^\s"']*[\\/])?lane\.mjs)(?:\s|$)/;
var isLaneSegment = (segment) => LANE_SEGMENT.test(segment);
function segmentHit(r, seg) {
  if (r.laneSegment === "skip" && r.subagent !== "block" && isLaneSegment(seg)) return false;
  return test(r.segment, seg);
}
function matchRules(input, manifest) {
  const tool = input.tool_name || "";
  const ti = input.tool_input || {};
  return manifest.rules.filter((r) => {
    if (COMMAND_TOOLS.has(tool)) {
      const command = typeof ti.command === "string" ? ti.command : "";
      if (!command) return false;
      return commandSegments(command, tool).some((seg) => test(r.command, seg)) || quotedSegments(command, tool).some((seg) => segmentHit(r, seg));
    }
    if (AGENT_TOOLS.has(tool)) return test(r.agent, String(ti.subagent_type || ""));
    if (tool === "Skill") return test(r.skill, String(ti.skill || ""));
    return test(r.tools, tool);
  });
}
function stateDir(input) {
  const key = `${input.session_id || "no-session"}-${input.agent_id || process.env.CLAUDE_AGENT_ID || "main"}`;
  return join3(process.env.CLAUDE_RULE_ROUTER_STATE_DIR || tmpdir(), `rule-router-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`);
}
function blockedDir(input) {
  const key = (input.session_id || "no-session").replace(/[^A-Za-z0-9_-]/g, "_");
  return join3(process.env.CLAUDE_RULE_ROUTER_STATE_DIR || tmpdir(), `rule-router-blocked-${key}`);
}
var POINTER_FLOOR_BYTES = 2e3;
var INJECT_CAP_BYTES = 9e3;
function ledgerDir(input) {
  if (!input.session_id) return null;
  return join3(process.env.CLAUDE_RULE_ROUTER_STATE_DIR || tmpdir(), `rule-router-shown-${input.session_id.replace(/[^A-Za-z0-9_-]/g, "_")}`);
}
function ledgerHas(input, id) {
  const dir = ledgerDir(input);
  if (!dir) return false;
  try {
    const e = JSON.parse(readFileSync(join3(dir, `${id}.json`), "utf8"));
    return e.v === 1 && e.id === id;
  } catch {
    return false;
  }
}
function ledgerWrite(input, id) {
  const dir = ledgerDir(input);
  if (!dir) return;
  try {
    mkdirSync2(dir, { recursive: true });
    writeFileSync(join3(dir, `${id}.json`), JSON.stringify({ v: 1, id, at: (/* @__PURE__ */ new Date()).toISOString() }));
  } catch {
  }
}
function ledgerDrop(input) {
  const dir = ledgerDir(input);
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
  }
}
function ruleBytes(entry, dir) {
  return entry.files.reduce((n, f) => n + Buffer.byteLength(readFileSync(join3(dir, f), "utf8").trim()), 0);
}
function pointerLine(entry, dir) {
  const paths = entry.files.map((f) => join3(dir, f).replace(/\\/g, "/")).join(", ");
  return `[rule-router] ${entry.id}: ${paths} -- Read this file before you act in its area.`;
}
function pointerIds(input, toShow, dir) {
  const ids = /* @__PURE__ */ new Set();
  if (isSubagent(input)) return ids;
  for (const r of toShow) {
    if (r.mode !== "inject" || r.subagent === "block" || !ledgerHas(input, r.id)) continue;
    try {
      if (ruleBytes(r, dir) >= POINTER_FLOOR_BYTES) ids.add(r.id);
    } catch {
    }
  }
  return ids;
}
function isSubagent(input) {
  return !!(input.agent_id || process.env.CLAUDE_AGENT_ID);
}
var claimed = [];
function releaseClaims() {
  for (const path of claimed.splice(0)) {
    try {
      unlinkSync(path);
    } catch {
    }
  }
}
function claim(dir, id) {
  const path = join3(dir, id);
  try {
    mkdirSync2(dir, { recursive: true });
    claimed.push(path);
    closeSync2(openSync2(path, "wx"));
    return true;
  } catch {
    if (claimed[claimed.length - 1] === path) claimed.pop();
    return false;
  }
}
function ruleText(entry, dir) {
  return entry.files.map((f) => `----- ~/.claude/rules-ondemand/${f} -----
${readFileSync(join3(dir, f), "utf8").trim()}`).join("\n\n");
}
function falseFireFooter(ids) {
  const script2 = join3(process.env.CCV3_REPO || join3(homedir3(), "continuous-claude"), "scripts", "rules", "rule-router-false-fires.mjs").replace(/\\/g, "/");
  return `

----- If a rule above is NOT about this call -----
Record the false fire, then carry on: \`node ${script2} add --rule <${ids.join("|")}> --what "<first words of the call>" --note "<why it does not apply>" --source agent\``;
}
function decide(matched, seen, dir, pointers = /* @__PURE__ */ new Set()) {
  const unseen = matched.filter((r) => !seen.includes(r.id));
  if (unseen.length === 0) return { kind: "none", ids: [], text: "" };
  const lines = unseen.filter((r) => pointers.has(r.id)).map((r) => pointerLine(r, dir));
  const fresh = unseen.filter((r) => !pointers.has(r.id));
  if (fresh.length === 0) return { kind: "inject", ids: unseen.map((r) => r.id), text: lines.join("\n") };
  const ids = fresh.map((r) => r.id);
  const body = [...lines, ...fresh.map((r) => ruleText(r, dir))].join("\n\n") + falseFireFooter(ids);
  if (fresh.some((r) => r.mode === "deny-first")) {
    return {
      kind: "deny",
      ids,
      text: `[rule-router] Read the rule below before this call runs (${ids.join(", ")}). It blocks once per session per rule. If the call still fits the rule, re-issue it unchanged; otherwise change course (for a confirm-first action, ask Dave first).

${body}`
    };
  }
  const header = `[rule-router] On-demand rule for this call (${ids.join(", ")}):

`;
  if (fresh.length < 2 || Buffer.byteLength(header + body) <= INJECT_CAP_BYTES) return { kind: "inject", ids, text: header + body };
  const capped = [...lines, ruleText(fresh[0], dir), ...fresh.slice(1).map((r) => pointerLine(r, dir))].join("\n\n") + falseFireFooter(ids);
  return { kind: "inject", ids, text: header + capped };
}
function triggerWords(input, fired) {
  const tool = input.tool_name || "";
  const ti = input.tool_input || {};
  if (!COMMAND_TOOLS.has(tool)) return String(ti.subagent_type ?? ti.skill ?? tool).slice(0, 60);
  const segs = quotedSegments(String(ti.command ?? ""), tool);
  const plain = (seg2) => stripLeaders(stripQuotedStrings(seg2, tool));
  const hit = segs.find((seg2) => fired.some((r) => test(r.command, plain(seg2)) || segmentHit(r, seg2)));
  const seg = hit ?? segs[0] ?? "";
  const [cmd = "", arg] = plain(seg).split(/\s+/);
  const words = arg === void 0 ? cmd : `${cmd} ${/^[-\w.]+$/.test(arg) ? arg : "<arg>"}`;
  const script2 = /(?:^|[\s"'\\/])([\w.-]+\.(?:ps1|mjs|cjs|js|py|sh|bat))(?=["'\s]|$)/i.exec(seg)?.[1];
  return script2 && !words.includes(script2) ? `${words} ${script2}` : words;
}
function logFire(input, d, fired, extra = {}) {
  try {
    const path = process.env.CLAUDE_RULE_ROUTER_LOG || join3(homedir3(), ".claude", "logs", "rule-router.jsonl");
    mkdirSync2(dirname2(path), { recursive: true });
    const what = d.kind === "rearm" ? `SessionStart ${input.source}` : triggerWords(input, fired);
    appendFileSync2(path, JSON.stringify({
      // The same session and agent identity the claim markers use, so the audit's dedupe key matches.
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      session: input.session_id || "no-session",
      agent: input.agent_id || process.env.CLAUDE_AGENT_ID || "main",
      tool: input.tool_name,
      rules: d.ids,
      kind: d.kind,
      what,
      ...extra
    }) + "\n");
  } catch {
  }
}
var epochFile = (input) => join3(blockedDir(input), "rearm-epoch");
function epochRead(input) {
  try {
    return Number.parseInt(readFileSync(epochFile(input), "utf8"), 10) || 0;
  } catch {
    return 0;
  }
}
function epochBump(input) {
  try {
    mkdirSync2(blockedDir(input), { recursive: true });
    writeFileSync(epochFile(input), String(epochRead(input) + 1));
  } catch {
  }
}
function mainBlockCause(input, ruleId) {
  try {
    const marker = join3(blockedDir(input), `main-${ruleId.replace(/[^A-Za-z0-9_-]/g, "_")}`);
    const now = epochRead(input);
    if (claim(blockedDir(input), `main-${ruleId.replace(/[^A-Za-z0-9_-]/g, "_")}`)) {
      writeFileSync(marker, String(now));
      return "first-block";
    }
    const then = Number.parseInt(readFileSync(marker, "utf8"), 10) || 0;
    if (now > then) {
      writeFileSync(marker, String(now));
      return "after-rearm";
    }
    return void 0;
  } catch {
    return void 0;
  }
}
function ruleLoadOf(input, shown) {
  const blocking = shown.filter((r) => r.mode === "deny-first");
  if (blocking.length === 0) return void 0;
  const causes = blocking.map((r) => isSubagent(input) ? "subagent" : mainBlockCause(input, r.id));
  if (causes.some((c) => c === void 0)) return void 0;
  return [...new Set(causes)].sort().join(",");
}
function rearm(input) {
  const dir = stateDir({ session_id: input.session_id });
  let ids;
  try {
    ids = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const id of ids) {
    try {
      unlinkSync(join3(dir, id));
      removed++;
    } catch {
    }
  }
  return removed;
}
function onSessionStart(input) {
  if (REARM_SOURCES.has(input.source || "")) {
    if (input.source === "clear") ledgerDrop(input);
    const removed = rearm(input);
    if (input.session_id) epochBump(input);
    logFire(input, { kind: "rearm", ids: [], text: "" }, [], { source: input.source, removed });
  }
  console.log("{}");
}
function run(raw) {
  let input;
  try {
    input = JSON.parse(raw);
  } catch (err) {
    logGuardError("rule-router", err);
    outputContinue();
    return;
  }
  if (input.hook_event_name === "SessionStart") {
    onSessionStart(input);
    return;
  }
  const dir = rulesDir();
  const manifest = JSON.parse(readFileSync(join3(dir, "manifest.json"), "utf8"));
  const matched = matchRules(input, manifest);
  if (matched.length === 0) {
    outputContinue();
    return;
  }
  const state = stateDir(input);
  const won = matched.filter((r) => claim(state, r.id));
  const sessionClaims = [];
  const downgraded = [];
  const toShow = won.map((r) => {
    if (r.mode !== "deny-first") return r;
    if (claim(blockedDir(input), r.id)) {
      sessionClaims.push(r.id);
      return r;
    }
    if (!isSubagent(input) || r.subagent === "block") return r;
    downgraded.push(r.id);
    return { ...r, mode: "inject" };
  });
  let d;
  let pointed = /* @__PURE__ */ new Set();
  try {
    pointed = pointerIds(input, toShow, dir);
    d = decide(toShow, [], dir, pointed);
  } catch (err) {
    for (const r of won) {
      try {
        unlinkSync(join3(state, r.id));
      } catch {
      }
    }
    for (const id of sessionClaims) {
      try {
        unlinkSync(join3(blockedDir(input), id));
      } catch {
      }
    }
    throw err;
  }
  if (d.kind === "none") {
    outputContinue();
    return;
  }
  if (!isSubagent(input)) {
    for (const r of toShow) if (r.mode === "inject" && !pointed.has(r.id)) ledgerWrite(input, r.id);
  }
  const ruleLoad = d.kind === "deny" ? ruleLoadOf(input, toShow) : void 0;
  logFire(input, d, won, {
    ...ruleLoad ? { ruleLoad } : {},
    ...downgraded.length ? { downgraded } : {},
    ...pointed.size ? { pointed: [...pointed] } : {},
    bytes: d.text.length
  });
  if (d.kind === "deny") {
    logGuardDecision("rule-router", input, "deny", `rule-block: ${d.ids.join(",")}`);
    outputDeny(d.text, "deny");
  } else {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: d.text } }));
  }
}
function lateInput(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function main() {
  try {
    const raw = readFileSync(0, "utf8");
    const input = lateInput(raw);
    if (input?.hook_event_name === "SessionStart") {
      run(raw);
      return;
    }
    decideInTime("rule-router", () => run(raw), () => {
      releaseClaims();
      answerLate("rule-router", input);
    });
  } catch (err) {
    logGuardError("rule-router", err);
    outputContinue();
  }
}
if ((process.argv[1] || "").includes("rule-router")) {
  main();
}
export {
  INJECT_CAP_BYTES,
  POINTER_FLOOR_BYTES,
  commandSegments,
  decide,
  isLaneSegment,
  matchRules,
  quotedSegments,
  rearm,
  rulesDir,
  run,
  splitUnquoted,
  triggerWords
};
