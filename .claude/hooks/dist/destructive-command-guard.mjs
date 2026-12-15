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
      const emit2 = s.emit;
      s.emit = function(ev, chunk) {
        if (ev === "data") {
          try {
            stdinText = keep(stdinText, chunk, STDIN_KEEP);
          } catch {
          }
        }
        return emit2.apply(this, arguments);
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

// src/shared/eas-command.ts
var EAS_PATTERN = "EAS or Expo cloud command (spends, publishes or changes the account)";
var GUARD_WORD = /eas|expo|testflight/i;
var EAS_READ = /^(?:(?!env:|secret:)[a-z][a-z-]*(?::[a-z-]+)*:(?:list|view)|whoami|config|diagnostics|help|--help|-h|--version|-v)$/i;
var ALWAYS_ASK = /* @__PURE__ */ new Set(["testflight", "submit-expo-feedback", "@expo/agent-cli"]);
var KEYWORDS = /* @__PURE__ */ new Set([
  "!",
  "&",
  ".",
  "%",
  "then",
  "do",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "try",
  "finally",
  "time",
  "nohup",
  "call",
  "builtin",
  "cross-env",
  "corepack",
  "foreach-object",
  "where-object"
]);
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
var RUNNERS = /* @__PURE__ */ new Set(["npx", "pnpx", "bunx", "bun", "pnpm", "yarn", "npm"]);
var RUNNER_VALUES = /* @__PURE__ */ new Set([
  "-p",
  "--package",
  "-w",
  "--workspace",
  "-C",
  "--dir",
  "--cwd",
  "--prefix",
  "--registry",
  "--filter",
  "-F",
  "--userconfig",
  "--cache",
  "--loglevel"
]);
var RUNNER_SUBCOMMANDS = /* @__PURE__ */ new Set(["exec", "x", "dlx", "run", "run-script"]);
var WRAPPERS = { doppler: "run", op: "run", dotenvx: "run", infisical: "run", mise: "exec" };
var MAX_LEAD_INS = 64;
var CALL_FLAGS = /* @__PURE__ */ new Set(["-c", "--call"]);
var SPLIT_FLAGS = /* @__PURE__ */ new Set(["-S", "--split-string"]);
var NESTED_CALL = /(?:^|\s)(?:-c|--call|-S|--split-string)(?:[\s=]|$)/;
function commandsOf(segment, tool) {
  const commands = [[]];
  let word = "";
  let hasWord = false;
  let dropNext = false;
  const endWord = () => {
    if (!hasWord) return;
    if (dropNext) dropNext = false;
    else commands[commands.length - 1].push(word);
    word = "";
    hasWord = false;
  };
  const bash = tool !== "PowerShell";
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (c === '"' || c === "'") {
      hasWord = true;
      for (i += 1; i < segment.length && segment[i] !== c; i += 1) {
        if (bash && c === '"' && segment[i] === "\\" && '"\\$`'.includes(segment[i + 1] ?? "x")) i += 1;
        word += segment[i];
      }
    } else if (bash && c === "\\" && ` "'#(){}<>\\;&|`.includes(segment[i + 1] ?? "x")) {
      word += segment[i + 1];
      hasWord = true;
      i += 1;
    } else if (/\s/.test(c)) {
      endWord();
    } else if (c === "#" && !hasWord) {
      while (i + 1 < segment.length && segment[i + 1] !== "\n") i += 1;
    } else if (c === "(" || c === ")" || c === "{" || c === "}") {
      endWord();
      dropNext = false;
      if (commands[commands.length - 1].length) commands.push([]);
    } else if (c === "<" || c === ">") {
      if (/^\d+$/.test(word)) {
        word = "";
        hasWord = false;
      }
      endWord();
      dropNext = true;
    } else {
      word += c;
      hasWord = true;
    }
  }
  endWord();
  return commands;
}
function baseName(word) {
  const lower = word.toLowerCase();
  const scoped = /^(@[a-z0-9-]+\/[a-z0-9-]+)(?:@|$)/.exec(lower);
  if (scoped) return scoped[1];
  const last = lower.slice(Math.max(lower.lastIndexOf("/"), lower.lastIndexOf("\\")) + 1);
  const at = last.indexOf("@", 1);
  return (at > 0 ? last.slice(0, at) : last).replace(/\.(?:cmd|exe|ps1|bat)$/, "");
}
function skipFlags(words, from, values, commandFlags = /* @__PURE__ */ new Set()) {
  const strings = [];
  let i = from;
  while (i < words.length && words[i].startsWith("-")) {
    const flag = words[i];
    if (flag === "--") return { next: i + 1, strings };
    const eq = flag.indexOf("=");
    const name = eq > 0 ? flag.slice(0, eq) : flag;
    if (commandFlags.has(name)) {
      strings.push(eq > 0 ? flag.slice(eq + 1) : words[i + 1] ?? "");
      i += eq > 0 ? 1 : 2;
    } else {
      i += values.has(flag) ? 2 : 1;
    }
  }
  return { next: i, strings };
}
function opensTunnel(args) {
  return args.some((arg, i) => {
    if (arg === "--tunnel" || /^(?:--host|-m)=tunnel$/.test(arg)) return true;
    return /^(?:--host|-m)=?$/.test(arg) && args[i + 1] === "tunnel";
  });
}
function programHit(name, args) {
  if (ALWAYS_ASK.has(name)) return true;
  if (name === "eas" || name === "eas-cli") {
    const verb2 = args[args[0] === "--" ? 1 : 0];
    return verb2 !== void 0 && !verb2.startsWith("=") && !EAS_READ.test(verb2);
  }
  if (name !== "expo" && name !== "expo-cli" && name !== "@expo/cli") return false;
  const verb = args.find((a) => !a.startsWith("-"))?.toLowerCase();
  if (verb === "login" || verb === "register" || verb === "logout") return true;
  return verb === "start" && opensTunnel(args);
}
function cutAssignments(word) {
  const prefix = /\$[\w:]+=/y;
  let at = 0;
  let count = 0;
  while (count <= MAX_LEAD_INS && prefix.test(word)) {
    at = prefix.lastIndex;
    count += 1;
  }
  return { rest: word.slice(at), count };
}
function walkRunner(words, from, name) {
  let step = skipFlags(words, from, RUNNER_VALUES, CALL_FLAGS);
  const strings = [...step.strings];
  const wordAt = () => words[step.next]?.toLowerCase() ?? "";
  const pass = (count) => {
    step = skipFlags(words, step.next + count, RUNNER_VALUES, CALL_FLAGS);
    strings.push(...step.strings);
  };
  let sub = false;
  if (wordAt() === "workspace") {
    pass(2);
    sub = true;
  }
  if (RUNNER_SUBCOMMANDS.has(wordAt())) {
    pass(1);
    sub = true;
  }
  return { next: step.next, strings, runs: sub || name !== "npm" };
}
function afterWrapper(words, from, sub) {
  const dashes = words.indexOf("--", from);
  return dashes > 0 && words.slice(from, dashes).includes(sub) ? dashes + 1 : -1;
}
function commandHit(words, tool, split, depth) {
  const nested = (strings) => {
    if (depth >= 3) return strings.length > 0;
    if (tool === "PowerShell" && strings.some((s) => NESTED_CALL.test(s))) return true;
    return strings.some((s) => split(s).some((seg) => segmentHit(seg, tool, split, depth + 1)));
  };
  let i = 0;
  let leadIns = 0;
  while (i < words.length) {
    if (leadIns > MAX_LEAD_INS) return true;
    leadIns += 1;
    const word = words[i];
    if (/^[A-Za-z_]\w*=/.test(word)) {
      i += 1;
      continue;
    }
    if (word.startsWith("$") && words[i + 1] === "=") {
      i += 2;
      continue;
    }
    const { rest, count } = cutAssignments(word);
    if (count) {
      leadIns += count - 1;
      if (!rest) i += 1;
      else {
        words = [rest, ...words.slice(i + 1)];
        i = 0;
      }
      continue;
    }
    const name = baseName(word);
    if (KEYWORDS.has(name) || /^\[\w+\]$/.test(name)) {
      i = skipFlags(words, i + 1, /* @__PURE__ */ new Set()).next;
    } else if (Object.hasOwn(LAUNCHERS, name)) {
      const { values, args = 0 } = LAUNCHERS[name];
      const skipped = skipFlags(words, i + 1, values, name === "env" ? SPLIT_FLAGS : void 0);
      if (nested(skipped.strings)) return true;
      i = skipped.next + args;
    } else if (RUNNERS.has(name)) {
      const runner = walkRunner(words, i + 1, name);
      if (nested(runner.strings)) return true;
      if (!runner.runs) return false;
      i = runner.next;
    } else {
      const wrapped = Object.hasOwn(WRAPPERS, name) ? afterWrapper(words, i + 1, WRAPPERS[name]) : -1;
      if (wrapped < 0) return programHit(name, words.slice(i + 1));
      i = wrapped;
    }
  }
  return false;
}
function segmentHit(segment, tool, split, depth) {
  if (!GUARD_WORD.test(segment)) return false;
  return commandsOf(segment, tool).some((words) => commandHit(words, tool, split, depth));
}
var PROGRAM_WORD = /(?:(?<![\w.@-])(?:eas|eas-cli|expo|expo-cli)|@expo\/cli)(?:\.cmd|\.exe|\.ps1|\.bat)?(?![\w.-])/i;
var ALONE_WORD = /(?<![\w.-])(?:testflight|submit-expo-feedback)(?:\.cmd|\.exe|\.ps1|\.bat)?(?![\w.-])|@expo\/agent-cli/i;
var OUTWARD_WORDS = /* @__PURE__ */ new Set([
  "build",
  "submit",
  "update",
  "deploy",
  "credentials",
  "workflow",
  "init",
  "login",
  "register",
  "logout",
  "tunnel",
  "publish",
  "channel",
  "branch",
  "device",
  "env",
  "secret",
  "webhook",
  "project",
  "metadata",
  "upload",
  "open",
  "fingerprint"
]);
function isOutwardWord(token) {
  const parts = token.toLowerCase().replace(/^-+/, "").split(":");
  if (parts.length === 1) return OUTWARD_WORDS.has(parts[0]);
  if (parts[0].length < 2) return false;
  const verb = parts[parts.length - 1];
  return parts[0] === "env" || parts[0] === "secret" || verb !== "list" && verb !== "view";
}
function textNamesCall(text) {
  if (ALONE_WORD.test(text)) return true;
  if (!PROGRAM_WORD.test(text)) return false;
  return (text.match(/[\w-]+(?::[\w-]+)*/g) ?? []).some(isOutwardWord);
}
function namesOutwardEas(command) {
  try {
    const spliced = command.replace(/[\\`]\r?\n/g, "").replace(/["'\\`]/g, "");
    return textNamesCall(command) || textNamesCall(spliced);
  } catch {
    return true;
  }
}
function isOutwardEasCommand(segment, tool, split) {
  try {
    return segmentHit(segment, tool, split, 0);
  } catch {
    return true;
  }
}

// src/shared/doc-heredoc.ts
var PATH = String.raw`(?<path>[\w./\\:~-]+\.(?:md|txt))`;
var DELIM = String.raw`(?<dash>-?)(?<q>['"])(?<d>[A-Za-z_]\w*)\k<q>`;
var HEAD_FILE_FIRST = new RegExp(String.raw`^[ \t]*cat[ \t]+>>?[ \t]*${PATH}[ \t]*<<${DELIM}[ \t]*$`);
var HEAD_MARKER_FIRST = new RegExp(String.raw`^[ \t]*cat[ \t]*<<${DELIM}[ \t]*>>?[ \t]*${PATH}[ \t]*$`);
var ODD_BREAK = /[\r\0\v\f\x85\u2028\u2029]/;
function blankDocHeredocBody(command) {
  if (!command.includes("<<") || ODD_BREAK.test(command)) return command;
  const lines = command.split("\n");
  const head = HEAD_FILE_FIRST.exec(lines[0]) ?? HEAD_MARKER_FIRST.exec(lines[0]);
  if (!head || !head.groups) return command;
  const { dash, d } = head.groups;
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    const line = dash ? lines[i].replace(/^\t+/, "") : lines[i];
    if (line === d) {
      close = i;
      break;
    }
  }
  if (close < 1) return command;
  if (lines.slice(close + 1).some((l) => l.trim() !== "")) return command;
  return lines.map((l, i) => i >= 1 && i < close ? " ".repeat(l.length) : l).join("\n");
}

// src/shared/destructive-classifier.ts
import { Script } from "node:vm";
import { readFileSync, statSync as statSync2 } from "node:fs";
import { homedir as homedir3 } from "node:os";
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
var POWERSHELL_PATTERNS = [
  { name: "PowerShell recursive delete (Remove-Item -Recurse)", re: /(?:^|[;|&({]|\s)(?:Remove-Item|ri|rm|rmdir|rd|del|erase)\b[^;|&\n]*\s-(?:r|rec|recurse)\w*\b/i },
  { name: "PowerShell recursive delete ([IO.Directory]::Delete $true)", re: /\[(?:System\.)?IO\.Directory\]::Delete\([^)]*,\s*\$true\s*\)/i },
  // F06. A second argument that is not literally $false ($r, 1, (1 -eq 1)) can be true.
  { name: "PowerShell [IO.Directory]::Delete with a recurse argument", re: /\[(?:System\.)?IO\.Directory\]::Delete\((?:[^(),;\n]|\([^()\n]*\))*,\s*(?!\$false\s*\))[^\s)]/i },
  // F06. A splat (`Remove-Item @p`) hides -Recurse inside a hashtable; the guard cannot see it.
  { name: "PowerShell splatted delete (Remove-Item @args)", re: /(?<![\w-])(?:Remove-Item|ri|rm|rmdir|rd|del|erase)\b[^;|&\n]*\s@\w/i },
  // F06. A pipe into a delete removes every item the left side yields (parity with `xargs rm`).
  { name: "PowerShell pipe into delete (| Remove-Item)", re: /\|\s*(?:Remove-Item|ri|rm|rmdir|rd|del|erase)\b/i }
];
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
var IEX_WORD_AT = /(?<![\w.$-])(?:iex|Invoke-Expression)(?![\w-])/i;
var IEX_PIPE_FED_START = /^(?:-|@\w|[)}\]]|[0-9*]*[<>])/;
function iexPayloads(segments, tool) {
  if (tool !== "PowerShell") return [];
  const out = [];
  let lastPipeFed = -1;
  segments.forEach((segment, i) => {
    if (!/iex|Invoke-Expression/i.test(segment)) return;
    const masked = segment.replace(PS_QUOTED, (m) => ESCAPE_CHARS.includes(m[0]) ? m : " ".repeat(m.length));
    const found = IEX_WORD_AT.exec(masked);
    if (!found) return;
    const tail = segment.slice(found.index + found[0].length);
    if (tail.trim()) out.push(dropQuotes(tail));
    const kept = stripRedirects(tail, tool);
    let end = kept.length;
    while (end > 0 && " 	\r\n)};".includes(kept[end - 1])) end -= 1;
    const rest = kept.slice(0, end).trimStart();
    if (rest === "" || IEX_PIPE_FED_START.test(rest)) lastPipeFed = i;
  });
  if (lastPipeFed > 0) out.push(segments.slice(0, lastPipeFed).map(dropQuotes).join(" ; "));
  return out;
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
function normalizeGitGlobalOptions(scan) {
  return scan.replace(
    /\bgit((?:\s+(?:-C\s+\S+|-c\s+\S+|--git-dir(?:=\S+|\s+\S+)|--work-tree(?:=\S+|\s+\S+)|--namespace(?:=\S+|\s+\S+)|--no-pager|--no-replace-objects|--bare|-P))+)(?=\s)/gi,
    "git"
  );
}
function normalizeGitWrappers(scan) {
  return scan.replace(
    /(?<![^\s"'`;&|(])(?:\bpwsh(?:\.exe)?(?:\s+(?:-NoProfile|-NonInteractive|-NoLogo|-ExecutionPolicy\s+\S+))*\s+-File\s+|&\s*)?(?:[^\s"'`;&|()]*[\\/])?git-(?:safe|for)\.ps1(?:\s+(?:-C\s+\S+|-UseGitSafe|-Path\s+\S+|-Remote\s+\S+|-WhichAccount\s+\S+))*(?=\s)/gi,
    "git"
  );
}
var WRAPPER_VAL = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'-]\S*)`;
var WRAPPER_OPT = String.raw`-[A-Za-z]\S*(?:\s+(?!push\b)${WRAPPER_VAL})?`;
var WRAPPER_FORCE_PUSH = new RegExp(
  String.raw`git-(?:safe|for)\.ps1["']?(?:\s+${WRAPPER_OPT})*\s+["']?push\b[^\n;&|]*?\s["']?(?:--(?:force|mirror|all|delete|prune)|-[A-Za-z]*[fd][A-Za-z]*(?=[\s"']|$)|[+:]\S)`,
  "i"
);
function wrapperForcePush(command) {
  return WRAPPER_FORCE_PUSH.test(command);
}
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
function heredocTag(text, from) {
  let i = from;
  while (text[i] === " " || text[i] === "	") i += 1;
  let tag = "";
  let quoted = false;
  while (i < text.length && !/[\s;&|<>()]/.test(text[i])) {
    const c = text[i];
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      if (close < 0) break;
      tag += text.slice(i + 1, close);
      quoted = true;
      i = close + 1;
    } else if (c === "\\") {
      tag += text[i + 1] ?? "";
      quoted = true;
      i += 2;
    } else {
      tag += c;
      i += 1;
    }
  }
  return { tag, quoted, end: i };
}
function closeOnLine(line, at) {
  const quote = line[at];
  for (let i = at + 1; i < line.length; i += 1) {
    if (line[i] === "\\" && quote !== "'") i += 1;
    else if (line[i] === quote) return i;
  }
  return -1;
}
function blankUnpaired(line) {
  const out = line.split("");
  const none = /* @__PURE__ */ new Set();
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === "\\") {
      if (i + 1 >= line.length || /["'`]/.test(line[i + 1])) out[i] = " ";
      if (/["'`]/.test(line[i + 1] ?? "")) out[i + 1] = " ";
      i += 1;
    } else if (c === '"' || c === "'" || c === "`") {
      const close = none.has(c) ? -1 : closeOnLine(line, i);
      if (close < 0) {
        none.add(c);
        out[i] = " ";
      } else i = close;
    }
  }
  return out.join("");
}
function neutralizeHeredocBodies(command) {
  if (!/<<(?!<)/.test(command)) return command;
  const pending = [];
  const edits = [];
  const stack = [];
  let quote = "";
  let depth = 0;
  let i = 0;
  const n = command.length;
  const lineEnd = (from) => {
    const at2 = command.indexOf("\n", from);
    return at2 < 0 ? n : at2;
  };
  const readBodies = () => {
    while (pending.length && i < n) {
      const { tag, dash, quoted } = pending[0];
      let logical = "";
      let more = true;
      while (more && i < n) {
        const end = lineEnd(i);
        const line = command.slice(i, end);
        more = !quoted && /(?:^|[^\\])(?:\\\\)*\\$/.test(line);
        logical += more ? line.slice(0, -1) : line;
        const blank = blankUnpaired(line);
        if (blank !== line) edits.push({ from: i, to: end, text: blank });
        i = end + 1;
      }
      if ((dash ? logical.replace(/^\t+/, "") : logical) === tag) {
        while (edits.length && edits[edits.length - 1].from >= command.lastIndexOf("\n", i - 2) + 1) edits.pop();
        pending.shift();
      }
    }
  };
  while (i < n) {
    const c = command[i];
    if (c === "\\" && quote !== "'") {
      i += 2;
      continue;
    }
    if (quote === "'" || quote === "$'") {
      if (c === "'") quote = "";
      i += 1;
      continue;
    }
    if (c === "$" && command[i + 1] === "(") {
      stack.push({ quote, depth });
      quote = "";
      depth = 0;
      i += 2;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = "";
      i += 1;
      continue;
    }
    if (c === "'") {
      quote = command[i - 1] === "$" ? "$'" : "'";
      i += 1;
      continue;
    }
    if (c === '"') {
      quote = '"';
      i += 1;
      continue;
    }
    if (c === "(") depth += 1;
    else if (c === ")") {
      if (depth > 0) depth -= 1;
      else if (stack.length) ({ quote, depth } = stack.pop());
    } else if (c === "#" && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) {
      i = lineEnd(i);
      continue;
    } else if (c === "<" && command[i + 1] === "<") {
      if (command[i + 2] === "<") {
        i += 3;
        continue;
      }
      const dash = command[i + 2] === "-";
      const { tag, quoted, end } = heredocTag(command, i + (dash ? 3 : 2));
      if (tag || quoted) pending.push({ tag, dash, quoted });
      i = Math.max(end, i + 2);
      continue;
    }
    i += 1;
    if (c === "\n" && pending.length) readBodies();
  }
  if (!edits.length) return command;
  let out = "";
  let at = 0;
  for (const e of edits) {
    out += command.slice(at, e.from) + e.text;
    at = e.to;
  }
  return out + command.slice(at);
}
var HEREDOC_SIZE_BAR = 2e4;
var BIG_HEREDOC_PATTERN = "large command with a heredoc";
var wholeCommandOverBar = false;
var wholeCommandStart = 0;
var lineDeadline = 0;
var splitCommand = (command) => parseExecutable(command).segments;
var EAS_WORD = /(?<![-\w.])(?:eas|eas-cli|expo|expo-cli|testflight|submit-expo-feedback)(?:\.cmd|\.exe|\.ps1|\.bat)?(?![-\w.])/i;
function normalizeEscapes(s, tool) {
  if (tool !== "PowerShell") return s.replace(/\\\r?\n/g, "");
  return s.replace(/`\r?\n/g, " ").replace(/`([A-Za-z0-9])/g, "$1").replace(/`./g, "").replace(/\\(\r?\n)/g, "\\ $1");
}
function spaceJoined(s, tool) {
  return tool === "PowerShell" ? normalizeEscapes(s, tool) : s.replace(/\\\r?\n/g, " ");
}
var SPLIT_SAFE = /^[\w.\-/=:@+,%~^]*$/;
var SPLIT_BREAK = /[\s;&|()<>]/;
var HEREDOC_MARK = /<<-?$/;
var CURLY_SINGLE = /[\u2018\u2019\u201a\u201b]/g;
var CURLY_DOUBLE = /[\u201c\u201d\u201e\u201f]/g;
var ANSI_C_SIMPLE = { a: "\x07", b: "\b", e: "\x1B", E: "\x1B", f: "\f", n: "\n", r: "\r", t: "	", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
var PS_ESCAPES = { "0": "\0", a: "\x07", b: "\b", e: "\x1B", f: "\f", n: "\n", r: "\r", t: "	", v: "\v" };
var NESTING_LIMIT = 32;
var OPEN_LIMIT = 64;
var OPEN = { end: -1, exact: null, lenient: null };
var plain = (value) => value !== null && SPLIT_SAFE.test(value) ? value : null;
var bare = (body) => body.replace(/['"\\`]/g, "");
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
function decodePsDouble(body) {
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c === "$") return null;
    if (c !== "`") {
      out += c;
      continue;
    }
    const n = body[i + 1];
    if (n === void 0) return null;
    if (n === "u" && body[i + 2] === "{") {
      const close = body.indexOf("}", i + 3);
      const hex = close < 0 ? "" : body.slice(i + 3, close);
      if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) return null;
      const code = parseInt(hex, 16);
      if (code === 0 || code > 1114111) return null;
      out += String.fromCodePoint(code);
      i = close;
      continue;
    }
    out += PS_ESCAPES[n] ?? n;
    i += 1;
  }
  return out;
}
function endOfParen(text, from, esc, depth) {
  let level = 1;
  let k = from;
  while (k < text.length && level > 0) {
    const c = text[k];
    if (c === "'") {
      const e = text.indexOf("'", k + 1);
      k = e < 0 ? text.length : e + 1;
      continue;
    }
    if (c === '"') {
      const e = endOfDouble(text, k, esc, depth + 1);
      k = e < 0 ? text.length : e + 1;
      continue;
    }
    if (c === esc) {
      k += 2;
      continue;
    }
    if (c === "#" && (k === from || /\s/.test(text[k - 1]))) {
      const e = text.indexOf("\n", k);
      k = e < 0 ? text.length : e;
      continue;
    }
    if (esc === "\\" && c === "$" && text[k + 1] === "'") {
      k += 2;
      while (k < text.length && text[k] !== "'") k += text[k] === "\\" ? 2 : 1;
      k += 1;
      continue;
    }
    if (esc === "\\" && c === "`") {
      const e = text.indexOf("`", k + 1);
      k = e < 0 ? text.length : e + 1;
      continue;
    }
    if (c === "(") level += 1;
    else if (c === ")") level -= 1;
    k += 1;
  }
  return k;
}
function endOfDouble(text, open, esc, depth) {
  if (depth > NESTING_LIMIT) return -1;
  let k = open + 1;
  while (k < text.length) {
    const c = text[k];
    if (c === '"') return k;
    if (c === esc) {
      k += 2;
      continue;
    }
    if (c === "$" && text[k + 1] === "(") {
      k = endOfParen(text, k + 2, esc, depth);
      continue;
    }
    if (c === "`" && esc === "\\") {
      const e = text.indexOf("`", k + 1);
      if (e < 0) return -1;
      k = e + 1;
      continue;
    }
    k += 1;
  }
  return -1;
}
function readSingle(text, i) {
  const close = text.indexOf("'", i + 1);
  if (close < 0) return OPEN;
  const body = text.slice(i + 1, close);
  return { end: close + 1, exact: plain(body), lenient: plain(bare(body)) };
}
function readDouble(text, open, bash) {
  const close = endOfDouble(text, open, bash ? "\\" : "`", 0);
  if (close < 0) return OPEN;
  const body = text.slice(open + 1, close);
  return { end: close + 1, exact: plain(bash ? body : decodePsDouble(body)), lenient: plain(bare(body)) };
}
function readAnsiC(text, i) {
  let k = i + 2;
  while (k < text.length && text[k] !== "'") k += text[k] === "\\" ? 2 : 1;
  if (k >= text.length) return OPEN;
  const body = text.slice(i + 2, k);
  return { end: k + 1, exact: plain(decodeAnsiC(body)), lenient: plain(bare(decodeAnsiC(body) ?? body)) };
}
function readHereString(text, i) {
  const quote = text[i + 1];
  if (text[i] !== "@" || quote !== "'" && quote !== '"') return null;
  let nl = i + 2;
  while (text[nl] === " " || text[nl] === "	") nl += 1;
  if (text[nl] === "\r") nl += 1;
  if (text[nl] !== "\n") return null;
  const close = text.indexOf(`
${quote}@`, nl);
  if (close < 0) return OPEN;
  const body = text.slice(nl + 1, close).replace(/\r$/, "");
  return { end: close + 3, exact: plain(quote === '"' && body.includes("$") ? null : body), lenient: plain(bare(body)) };
}
function readEscape(text, i) {
  const next = i + 1 < text.length ? text[i + 1] : null;
  return { end: i + 2, exact: next === null ? null : plain(next), lenient: next === null ? null : plain(/['"\\]/.test(next) ? "" : next) };
}
function followsHeredocMark(text, start) {
  let j = start;
  while (j > 0 && (text[j - 1] === " " || text[j - 1] === "	")) j -= 1;
  return HEREDOC_MARK.test(text.slice(Math.max(0, j - 3), j));
}
function readPiece(text, i, first, bash) {
  const c = text[i];
  if (c === "'") return readSingle(text, i);
  if (c === '"') return readDouble(text, i, bash);
  if (bash && c === "$" && text[i + 1] === '"') return readDouble(text, i + 1, bash);
  if (bash && c === "$" && text[i + 1] === "'") return readAnsiC(text, i);
  if (!bash && c === "@" && (first || "=:,".includes(text[i - 1]))) {
    const here = readHereString(text, i);
    if (here) return here;
  }
  if (bash && c === "\\") return readEscape(text, i);
  return null;
}
function joinSplitWords(input, tool, mode = {}) {
  if (typeof input !== "string") return input;
  const bash = tool !== "PowerShell";
  const text = bash ? input : input.replace(CURLY_SINGLE, "'").replace(CURLY_DOUBLE, '"');
  if (!/['"\\]/.test(text)) return text;
  const out = [];
  const n = text.length;
  let i = 0;
  let opens = 0;
  while (i < n) {
    if (SPLIT_BREAK.test(text[i])) {
      out.push(text[i]);
      i += 1;
      continue;
    }
    const start = i;
    let exact = followsHeredocMark(text, start) ? null : "";
    let lenient = exact;
    let touched = false;
    let apartAfter = false;
    while (i < n && !SPLIT_BREAK.test(text[i])) {
      const at = i;
      const piece = readPiece(text, at, at === start, bash);
      if (piece === null) {
        const ch = plain(text[at]);
        exact = exact === null || ch === null ? null : exact + ch;
        lenient = lenient === null || ch === null ? null : lenient + ch;
        i += 1;
        continue;
      }
      touched = true;
      if (piece.end < 0) {
        exact = null;
        lenient = null;
        opens += 1;
        if (opens > OPEN_LIMIT) {
          i = n;
          break;
        }
        i = at + 1;
        continue;
      }
      exact = exact === null || piece.exact === null ? null : exact + piece.exact;
      lenient = lenient === null || piece.lenient === null ? null : lenient + piece.lenient;
      i = piece.end;
      const leadingQuote = at === start && (text[at] === "'" || text[at] === '"');
      if (mode.apart && !bash && leadingQuote && i < n && !SPLIT_BREAK.test(text[i])) {
        apartAfter = true;
        break;
      }
    }
    const value = exact ?? lenient;
    out.push(!touched || value === null ? text.slice(start, Math.min(i, n)) : value);
    if (apartAfter) out.push(" ");
  }
  return out.join("");
}
function keepEscapedDash(text) {
  return text.replace(/`\r?\n/g, " ").replace(/`([\w.\-])/g, "$1").replace(/`./g, "");
}
function splitViews(command, joined, tool) {
  const ps = tool === "PowerShell";
  const texts = ps ? [command, joined, keepEscapedDash(command)] : [command, joined];
  const modes = ps ? [{}, { apart: true }] : [{}];
  const views = texts.flatMap((text) => modes.map((mode) => joinSplitWords(text, tool, mode)));
  return [.../* @__PURE__ */ new Set([...views, ...programAndDashViews(views, ps)])];
}
var EXE_WORD = /(?<=^|[\s;&|(){}`'"\\/])(git|docker|rm|dd|truncate)\.exe(?=[\s;&|<>(){}`'"]|$)/gi;
var DASH_LOOKALIKE_PARAM = /(?<=[\s(;|&{,])[–—―](?=[A-Za-z])/g;
function programAndDashViews(views, ps) {
  const out = [];
  for (const view of views) {
    const dashed = ps ? view.replace(DASH_LOOKALIKE_PARAM, "-") : view;
    for (const text of dashed === view ? [view] : [view, dashed]) {
      const bare2 = /\.exe/i.test(text) ? text.replace(EXE_WORD, (_, word) => word.toLowerCase()) : text;
      if (bare2 !== view) out.push(bare2);
      if (text !== view) out.push(text);
    }
  }
  return out;
}
var SEGMENT_HINT = new RegExp(["fabric", "capacit", "dataAccessRoles", ...BACKSTOP.map((p) => p.need)].filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
function matchSegmentRow(part) {
  const lower = part.toLowerCase();
  for (const p of BACKSTOP) {
    if (p.need && !lower.includes(p.need)) continue;
    const found = p.find.exec(part);
    if (found && p.whole.test(part.slice(found.index))) return p.name;
  }
  return null;
}
function segmentViews(line, tool) {
  const bases = [line, line.replace(/["']/g, ""), line.replace(/["'\\]/g, ""), line.replace(/`/g, ""), line.replace(/["'`]/g, "")];
  return new Set(bases.flatMap((base) => [base, stripRedirects(base, tool)]).flatMap((view) => [view, view.replace(/[)}]/g, " "), view.replace(/[;&|]/g, " ")]));
}
function namesSegmentCall(command, tool) {
  const text = tool === "PowerShell" ? command : blankDocHeredocBody(command);
  const bashJoined = tool === "PowerShell" ? [] : text.replace(/\\\r?\n/g, "").split("\n");
  const lines = /* @__PURE__ */ new Set([...text.split("\n"), ...text.replace(/[\\`]\r?\n/g, " ").split("\n"), ...bashJoined]);
  for (const line of lines) {
    if (!SEGMENT_HINT.test(line.replace(/["'\\`]/g, ""))) continue;
    for (const view of segmentViews(line, tool)) {
      for (const part of /* @__PURE__ */ new Set([view, ...view.split(/;|&&|\|\||\|/), ...view.split(/[;&|]/)])) {
        const hit = matchSegmentRow(part);
        if (hit) return hit;
      }
    }
  }
  return null;
}
var DB_CLI = /(?<![\w.-])(?:Invoke-)?(?:psql|mysql|mariadb|sqlite3|sqlcmd|neonctl)(?:\.exe)?(?![\w-])/i;
var DB_ANY = /psql|mysql|mariadb|sqlite3|sqlcmd|neonctl|dropdb/i;
var DB_ADMIN_DROP = /(?<![\w.-])(?:dropdb(?:\.exe)?(?![\w-])|(?:mysqladmin|mariadb-admin)(?:\.exe)?(?![\w-])[^\n;&|]{0,200}\s["']?drop\b)/i;
var DB_CD_WORD = /(?<![\w.-])(?:cd|pushd|chdir|sl|Set-Location|Push-Location)(?=[\s;&|)]|$|\.\.)|\benv\b[^;&|\n]{0,80}\s-C|--chdir/i;
var DB_DROP = /\b(?:DROP\s+(?:TABLES?|DATABASE|SCHEMA)\b|TRUNCATE(?:\s+(?!-)[\w"`[]|(?=["`[])))/i;
function stripBlockComments(sql, mode) {
  let out = "";
  let at = 0;
  for (; ; ) {
    const open = sql.indexOf("/*", at);
    if (open < 0) return out + sql.slice(at);
    out += sql.slice(at, open);
    const keep2 = mode === "bang" && sql[open + 2] === "!";
    let depth = 1;
    let i = open + 2;
    for (; i < sql.length; i += 1) {
      if (mode === "nested" && sql[i] === "/" && sql[i + 1] === "*") {
        depth += 1;
        i += 1;
      } else if (sql[i] === "*" && sql[i + 1] === "/") {
        depth -= 1;
        i += 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) return out + " " + sql.slice(open + 2);
    out += keep2 ? " " + sql.slice(open + 3, i - 1) + " " : " ";
    at = i + 1;
  }
}
function hasDbDrop(sql) {
  if (DB_DROP.test(sql)) return true;
  if (!sql.includes("/*")) return false;
  return ["plain", "nested", "bang"].some((mode) => DB_DROP.test(stripBlockComments(sql, mode)));
}
var DB_DROP_PATTERN = "DB drop inside a DB CLI call (DROP TABLE, DROP DATABASE, DROP SCHEMA, TRUNCATE)";
var DB_FILE_PATTERN = "DB CLI call that reads a SQL file with a drop, or a file the guard cannot read";
var DB_FILE_MAX = 1048576;
var DB_FILE_FLAGS = {
  // getopt: `-f x`, `-fx`, `-1f x` and `-Xf x` all read a file. `-F` (field separator) stays out: the match is case-sensitive.
  // A quoted flag (`"-f" x`) and a long-option prefix (`--fil=x`) read a file too.
  // Only the psql short options that take no argument may stand before the f: `-Ufrank` is user "frank", not a file flag.
  psql: /\s["']?(?:-[aAbeEHnqsStxXwWlz01]*f|--fil(?:e)?)["']?(?:=|\s*)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g,
  // A sqlcmd list may quote each name: `-i "a.sql","b.sql"`.
  sqlcmd: /\s["']?(?:-[Ii]nput[Ff]ile|--input-file|-i)["']?(?:=|\s*)("[^"]*"(?:,"[^"]*")*|'[^']*'(?:,'[^']*')*|[^\s;&|<>]+)/g,
  sqlite3: /\s["']?-init["']?(?:=|\s+)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g,
  // PowerShell parameters ignore case and take any unique prefix: -InputFile, -INPUTFILE, -Inp.
  "invoke-sqlcmd": /\s["']?-inp(?:u(?:t(?:f(?:i(?:l(?:e)?)?)?)?)?)?["']?(?:=|\s*)("[^"]*"|'[^']*'|[^\s;&|<>]+)/gi
};
var DB_CLI_ALL = new RegExp(DB_CLI.source, "gi");
var DB_FILE_REDIRECT = /(?<!<)<>?(?![<(&])\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g;
var DB_FILES_MAX = 8;
function dbFileAsks(arg, afterCd, budget) {
  const name = arg.replace(/^["']|["']$/g, "").trim();
  if (name === "-") return false;
  if (name === "") return true;
  if (/[$%`*?]/.test(name)) return true;
  if (afterCd && !/^(?:[a-zA-Z]:|[\\/]|~)/.test(name)) return true;
  if (/^[\\/]{2}/.test(name)) return true;
  if (process.platform === "win32" && /^\/(?![a-zA-Z]\/)/.test(name)) return true;
  try {
    let file = name.replace(/^~(?=[\\/])/, homedir3());
    if (process.platform === "win32") file = file.replace(/^\/([a-zA-Z])\//, "$1:/");
    if (budget.names.has(file)) return false;
    budget.names.add(file);
    if (budget.names.size > DB_FILES_MAX) return true;
    const info = statSync2(file);
    budget.bytes += info.size;
    if (!info.isFile() || info.size > DB_FILE_MAX || budget.bytes > 2 * DB_FILE_MAX) return true;
    const bytes = readFileSync(file);
    if (bytes.includes(0)) return true;
    return hasDbDrop(bytes.toString("utf8"));
  } catch {
    return true;
  }
}
function blankQuoted(text, ps, state) {
  const esc = ps ? "`" : "\\";
  let out = "";
  let open = "";
  let ansi = false;
  const done = () => {
    if (state) state.unbalanced = open !== "";
    return out;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (!open) {
      if (c === esc && i + 1 < text.length) {
        out += c + text[i + 1];
        i += 1;
      } else {
        if (c === '"' || c === "'") {
          open = c;
          ansi = !ps && c === "'" && text[i - 1] === "$";
        }
        out += c;
      }
    } else if (c === open) {
      open = "";
      ansi = false;
      out += c;
    } else if (c === esc && (open === '"' || ansi) && i + 1 < text.length) {
      out += "  ";
      i += 1;
    } else {
      out += " ";
    }
  }
  return done();
}
function dbFileScan(view, orig, redirects, budget, linesOnly = false) {
  const bounds = [];
  let from = 0;
  for (const cut of view.matchAll(linesOnly ? /\r?\n/g : /\r?\n|;|&&|\|\||\|/g)) {
    bounds.push([from, cut.index]);
    from = cut.index + cut[0].length;
  }
  bounds.push([from, view.length]);
  const firstCd = view.search(DB_CD_WORD);
  const hit = (m, at, afterCd, isRedirect, sqlcmd) => {
    const stop = at + (m.index ?? 0) + m[0].length;
    const arg = orig.slice(stop - m[1].length, stop);
    if (isRedirect && redirects === "path" && (m[0].startsWith("<>") || !/[\\/~$]|\.sql(?!\w)/i.test(arg))) return false;
    return (sqlcmd && !isRedirect ? arg.split(",") : [arg]).some((f) => dbFileAsks(f, afterCd, budget));
  };
  for (const [a, b] of bounds) {
    const seg = view.slice(a, b);
    const words = [...seg.matchAll(DB_CLI_ALL)];
    if (words.length === 0) continue;
    const afterCd = firstCd >= 0 && firstCd < a + (words[0].index ?? 0);
    for (const m of seg.matchAll(DB_FILE_REDIRECT)) if (hit(m, a, afterCd, true, false)) return true;
    const seen = /* @__PURE__ */ new Set();
    for (const word of words) {
      const program = word[0].toLowerCase().replace(/\.exe$/, "");
      const re = DB_FILE_FLAGS[program];
      if (!re || seen.has(program)) continue;
      seen.add(program);
      const start = a + (word.index ?? 0);
      for (const m of view.slice(start, b).matchAll(re)) if (hit(m, start, afterCd, false, program.endsWith("sqlcmd"))) return true;
    }
  }
  return false;
}
function namesDbDrop(command, tool) {
  if (typeof command !== "string" || !DB_ANY.test(command)) return null;
  const text = tool === "PowerShell" ? command : blankDocHeredocBody(command);
  const joinContinuations = (s) => s.replace(/[\\`]\r?\n/g, " ");
  const joined = joinContinuations(text);
  if (DB_ADMIN_DROP.test(text) || DB_ADMIN_DROP.test(joined)) return DB_DROP_PATTERN;
  if (!DB_CLI.test(text)) return null;
  if (hasDbDrop(text) || hasDbDrop(joined)) return DB_DROP_PATTERN;
  const budget = { names: /* @__PURE__ */ new Set(), bytes: 0 };
  const ps = tool === "PowerShell";
  for (const t of /* @__PURE__ */ new Set([joinContinuations(uncommented(text, tool)), joined])) {
    const state = { unbalanced: false };
    const view = blankQuoted(t, ps, state);
    if (dbFileScan(view, t, "all", budget) || dbFileScan(t, t, "path", budget)) return DB_FILE_PATTERN;
    if (state.unbalanced && dbFileScan(t, t, "all", budget, true)) return DB_FILE_PATTERN;
  }
  return null;
}
var PS_HERE_OPENER = /@['"](?:[^\S\r\n]|\u0085)*\r?\n/y;
function uncommented(text, tool = "Bash") {
  const ps = tool === "PowerShell";
  const escape = ps ? "`" : "\\";
  let out = "";
  let open = "";
  let tokenEnd = -2;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (!open && ps) {
      if (c === "<" && text[i + 1] === "#") {
        const end = text.indexOf("#>", i + 2);
        i = end < 0 ? text.length : end + 1;
        out += " ";
        continue;
      }
      PS_HERE_OPENER.lastIndex = i;
      if (c === "@" && PS_HERE_OPENER.test(text)) {
        const quote = text[i + 1];
        const close = text.indexOf(`
${quote}@`, i + 2);
        i = close < 0 ? text.length : close + 2;
        out += `${quote}${quote}`;
        continue;
      }
    }
    if (!open && c === "#" && (i === 0 || /[\s;&|()]/.test(text[i - 1]) || ps && tokenEnd === i - 1)) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
      continue;
    }
    out += c;
    if (c === escape && open !== "'") out += text[++i] ?? "";
    else if (c === open) {
      open = "";
      tokenEnd = i;
    } else if (!open && (c === '"' || c === "'")) open = c;
    else if (!open && (c === "}" || c === "]")) tokenEnd = i;
  }
  return out;
}
function classifySegments(view, tool, parse = parseExecutable) {
  try {
    for (const seg of parse(normalizeEscapes(view, tool)).segments) {
      const lower = seg.toLowerCase();
      for (const p of SEGMENT_PATTERNS) if ((!p.need || lower.includes(p.need)) && p.re.test(seg)) return p.name;
    }
    const text = normalizeEscapes(view, tool);
    const evened = (run, at, all) => /["']/.test(all[at + run.length] ?? "") ? run + run : run;
    const typed = tool === "PowerShell" ? text.replace(/\\+/g, evened) : text;
    for (const read of /* @__PURE__ */ new Set([typed, uncommented(typed, tool)])) {
      for (const seg of parse(read).segments) if (isOutwardEasCommand(seg, tool, splitCommand)) return EAS_PATTERN;
    }
  } catch (err) {
    if (EAS_WORD.test(view)) return EAS_PATTERN;
    throw err;
  }
  return null;
}
var INTERPRETERS = [
  { word: /(?<![\w.-])(?:bash|sh|zsh|dash|ksh|ash)(?:\.exe)?\b/i, flag: new RegExp(POSIX_EXEC_FLAG) },
  { word: /(?<![\w.-])(?:pwsh|powershell)(?:\.exe)?\b/i, flag: new RegExp(PWSH_EXEC_FLAG, "i") },
  { word: /(?<![\w.-])cmd(?:\.exe)?\b/i, flag: /\s\/[ck](?=\s|["']|$)/i }
];
function runsInterpreter(stripped) {
  return INTERPRETERS.some(({ word, flag }) => {
    const at = stripped.search(word);
    return at >= 0 && flag.test(stripped.slice(at));
  });
}
function afterExecFlag(text) {
  for (const { word, flag } of INTERPRETERS) {
    const at = text.search(word);
    const m = at >= 0 ? flag.exec(text.slice(at)) : null;
    if (m) return text.slice(at + m.index + m[0].length);
  }
  return null;
}
function classifyInterpreterSegments(segments, tool) {
  for (const seg of segments) {
    if (!runsInterpreter(stripQuotedStrings(seg, tool))) continue;
    const dequoted = normalizeGitGlobalOptions(dropQuotes(seg));
    for (const p of [...DESTRUCTIVE_PATTERNS, ...POWERSHELL_PATTERNS]) if (p.re.test(dequoted)) return p.name;
    const payload = afterExecFlag(dequoted);
    if (payload !== null) {
      const lowerPayload = payload.toLowerCase();
      for (const p of SEGMENT_PATTERNS) if ((!p.need || lowerPayload.includes(p.need)) && p.re.test(payload)) return p.name;
    }
    if (payload !== null && splitCommand(payload).some((s) => isOutwardEasCommand(s, tool, splitCommand))) return EAS_PATTERN;
  }
  return null;
}
var REDIR_OPS = String.raw`&>>?|<<<|>>|>\||>&|<&|<>|>(?!\()|(?<!<)<(?![<(])`;
var redirectRegex = (tool) => {
  const ps = tool === "PowerShell";
  const quoted = (ps ? PS_QUOTED : BASH_QUOTED).source;
  const plain2 = ps ? String.raw`(?:[^\s;&|<>()'"\x60$]|\$(?![({]))` : String.raw`(?:[^\s;&|<>()'"\\\x60$]|\$(?![({]))`;
  const fd = String.raw`(?:(?<![^\s;&|(])${ps ? String.raw`(?:\d+|\*)` : String.raw`(?:\d+|\{\w+\})`})?`;
  const subst = String.raw`\$\((?:[^()]|\([^()]*\)){0,300}\)|\$\{[^{}\s]*\}` + (ps ? "" : "|`[^`]{0,300}`");
  return new RegExp(`(${quoted})|${fd}(?:${REDIR_OPS})[ \\t]*(?=((?:${quoted}|${subst}|${plain2})+))\\2(?![$\\x60(])`, "g");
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
var GUARDED_VERBS = [
  [/(?<![-\w.])(?:rm|rmdir|rd|del|erase|ri|find|xargs|rsync|dd|shred|wipefs|blkdiscard|truncate|Remove-Item)(?![-\w])|\bmkfs\b/i],
  [/\bgit\b/i, /\b(?:reset|clean|push|checkout|restore|switch|branch|worktree|submodule|rebase|stash|update-ref|reflog|gc|filter-branch|filter-repo)\b/i],
  [/\bdocker(?:-compose)?\b/i, /\b(?:prune|rm|rmi|down)\b/i],
  [/\b(?:az|fab|curl|irm|iwr)(?:\.exe|\.cmd)?\b|\bInvoke-\w+|\b(?:Suspend|Resume|Update|Remove)-AzFabricCapacity\b/i, /capacit|dataAccessRoles/i],
  [EAS_WORD],
  // Card reaper-apply-guard: the worktree reaper applied, a start of its task, and its wrapper script.
  [/reap-worktrees/i, /--apply/i],
  [/\bschtasks\b/i, /CCv3-Worktree-Reaper/i],
  [/Start-ScheduledTask/i, /CCv3-Worktree-Reaper/i],
  [/scheduled-worktree-reaper/i]
];
var RAW_ONLY = [/(?:>|of=)\s*\/dev\/(?:sd|nvme|disk|hd)/i, /\[(?:System\.)?IO\.Directory\]::Delete/i];
function namesGuardedVerb(command, tool) {
  const joined = normalizeEscapes(command, tool);
  return [command, joined, ...splitViews(command, joined, tool)].some((view) => GUARDED_VERBS.some((words) => words.every((w) => w.test(view))) || RAW_ONLY.some((p) => p.test(view)));
}
function unparsedRedirect(bare2) {
  let found = false;
  bare2.replace(UNPARSED_REDIRECT_RE, (m, quoted) => {
    if (quoted === void 0) found = true;
    return m;
  });
  if (!found || !GUARDED_VERBS.some((words) => words.every((w) => w.test(bare2)))) return null;
  return "unparsed redirect target";
}
function classifyDestructive(command, depth = 0, tool = "Bash", heredocs = true) {
  if (depth > 0) return readCommand(command, depth, tool, heredocs);
  return readUnderDeadline(command, () => readCommand(command, depth, tool, heredocs));
}
var DEADLINE_MIN_CHARS = 1e4;
var deadlineMs = 3e3;
var underDeadline = false;
var DEADLINE_PATTERN = "command too slow to read";
function readUnderDeadline(command, read, always = false) {
  if (underDeadline || typeof command !== "string" || command.length < DEADLINE_MIN_CHARS && !always) return read();
  underDeadline = true;
  try {
    return runWithTimeout(read);
  } finally {
    underDeadline = false;
  }
}
var READ_SLOT = "__ccv3ClassifierRead";
var runReadScript;
function runWithTimeout(read) {
  const slots = globalThis;
  const before = slots[READ_SLOT];
  slots[READ_SLOT] = read;
  runReadScript ??= new Script(`globalThis.${READ_SLOT}()`);
  try {
    return runReadScript.runInThisContext({ timeout: deadlineMs });
  } catch (err) {
    if (err?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw err;
    return DEADLINE_PATTERN;
  } finally {
    slots[READ_SLOT] = before;
  }
}
function readCommand(command, depth, tool, heredocs) {
  let hit = null;
  let failed = null;
  if (depth === 0) lineDeadline = 0;
  if (depth === 0) payloadMemo.clear();
  if (depth > 0 && lineDeadline && performance.now() > lineDeadline) return LINE_BUDGET_PATTERN;
  const overBar = depth === 0 && typeof command === "string" && command.length > HEREDOC_SIZE_BAR && /<<(?!<)/.test(command);
  if (depth === 0) wholeCommandOverBar = overBar;
  if (depth === 0) wholeCommandStart = performance.now();
  try {
    hit = classifyShell(command, depth, tool, heredocs);
  } catch (err) {
    failed = parseErrorPattern(err);
  }
  if (hit || typeof command !== "string") return hit ?? failed;
  if (depth > 0) return classifyUncommented(command, tool, failed, depth) ?? (heredocs ? classifyNeutralized(command, tool, failed, depth) : null) ?? failed;
  return namesSegmentCall(command, tool) ?? namesDbDrop(command, tool) ?? (namesOutwardEas(command) ? EAS_PATTERN : null) ?? classifyUncommented(command, tool, failed) ?? (heredocs ? classifyNeutralized(command, tool, failed) : null) ?? failed ?? (overBar && namesGuardedVerb(command, tool) ? BIG_HEREDOC_PATTERN : null) ?? namesLineCall(command, tool);
}
var LOST_STATE_HINTS = [[/(?<!<)<<(?!<)/], [/\bcase\b/, /\besac\b/], [/\$'(?:[^'\\]|\\[\s\S])*\\'/]];
var lostState = (text) => LOST_STATE_HINTS.some((all) => all.every((w) => w.test(text)));
var LINE_DEADLINE_MS = 2500;
var LINE_BUDGET_PATTERN = "command too large to read line by line";
function namesLineCall(command, tool) {
  if (wholeCommandOverBar || tool === "PowerShell") return null;
  const joined = normalizeEscapes(command, tool);
  if (!lostState(joined)) return null;
  const text = blankDocHeredocBody(command);
  const whole = normalizeEscapes(text, tool);
  const lines = /* @__PURE__ */ new Set([...text.split("\n"), ...whole.split("\n")]);
  lines.delete(command);
  lines.delete(whole);
  const stopAt = wholeCommandStart + LINE_DEADLINE_MS;
  lineDeadline = stopAt;
  try {
    for (const line of lines) {
      if (line.length > HEREDOC_SIZE_BAR) return LINE_BUDGET_PATTERN;
      const hit = classifyDestructive(line, 1, tool, false);
      if (hit) return hit;
    }
    return null;
  } finally {
    lineDeadline = 0;
  }
}
function classifyNeutralized(command, tool, failed, depth = 0) {
  if (tool === "PowerShell" || wholeCommandOverBar) return null;
  const bare2 = neutralizeHeredocBodies(command);
  if (bare2 === command) return null;
  try {
    return classifyShell(bare2, depth, tool, false) ?? classifyUncommented(bare2, tool, failed, depth, false);
  } catch (err) {
    return failed ?? parseErrorPattern(err);
  }
}
function classifyUncommented(command, tool, failed, depth = 0, heredocs = true) {
  const bare2 = uncommented(command, tool);
  if (bare2 === command) return null;
  try {
    return classifyShell(bare2, depth, tool, heredocs);
  } catch (err) {
    return failed ?? parseErrorPattern(err);
  }
}
var PARSE_ERROR_PREFIX = "parse error";
function parseErrorPattern(err) {
  const error = err instanceof Error ? err : new Error(String(err));
  const cause = error.message.slice(error.message.lastIndexOf("/: ") + 1).replace(/^: /, "").slice(-60);
  return `${PARSE_ERROR_PREFIX} (${error.name}: ${cause})`;
}
function classifyShell(command, depth, tool, heredocs = true) {
  const hit = classifyText(command, depth, tool, heredocs);
  if (hit || typeof command !== "string") return hit;
  const joined = normalizeEscapes(command, tool);
  const oldVariants = /* @__PURE__ */ new Set([command, joined, spaceJoined(command, tool)]);
  const variants = [.../* @__PURE__ */ new Set([...oldVariants, ...splitViews(command, joined, tool)])];
  for (const text of variants.slice(1)) {
    const joinedHit = classifyText(text, depth, tool, heredocs);
    if (joinedHit) return joinedHit;
  }
  if (!/[<>]/.test(command)) return null;
  let lastBare = command;
  const joinBares = [];
  for (const text of variants) {
    const bare2 = stripRedirects(text, tool);
    if (bare2 === text) continue;
    if (oldVariants.has(text)) lastBare = bare2;
    else joinBares.push(bare2);
    const bareHit = classifyText(bare2, depth, tool, heredocs);
    if (bareHit) return bareHit;
  }
  const unparsed = unparsedRedirect(lastBare);
  if (unparsed) return unparsed;
  for (const bare2 of joinBares) {
    const hit2 = unparsedRedirect(bare2);
    if (hit2) return hit2;
  }
  return null;
}
function classifyQuotesKept(command, tool = "Bash") {
  if (!command || typeof command !== "string") return null;
  const patterns = tool === "PowerShell" ? [...DESTRUCTIVE_PATTERNS, ...POWERSHELL_PATTERNS] : DESTRUCTIVE_PATTERNS;
  const joined = normalizeEscapes(command, tool);
  for (const text of /* @__PURE__ */ new Set([command, joined, spaceJoined(command, tool), ...splitViews(command, joined, tool)])) {
    const scan = normalizeGitGlobalOptions(normalizeGitWrappers(text));
    for (const p of patterns) if (p.re.test(scan)) return p.name;
    for (const mark of [";", " "]) {
      const segHit = classifySegments(text.replace(/["']/g, mark), tool);
      if (segHit) return segHit;
    }
  }
  return null;
}
var payloadMemo = /* @__PURE__ */ new Map();
function readPayload(text, depth, tool, heredocs) {
  const key = `${depth}\0${tool}\0${heredocs ? 1 : 0}\0${text}`;
  if (payloadMemo.has(key)) return payloadMemo.get(key) ?? null;
  const hit = classifyDestructive(text, depth, tool, heredocs);
  payloadMemo.set(key, hit);
  return hit;
}
function classifyText(command, depth, tool, heredocs = true) {
  if (!command || typeof command !== "string") return null;
  if (wrapperForcePush(command)) return "git push --force";
  let scan = normalizeGitGlobalOptions(normalizeGitWrappers(stripQuotedStrings(command, tool)));
  if (tool === "PowerShell") scan = scan.replace(/`([A-Za-z0-9])/g, "$1");
  const patterns = tool === "PowerShell" ? [...DESTRUCTIVE_PATTERNS, ...POWERSHELL_PATTERNS] : DESTRUCTIVE_PATTERNS;
  for (const p of patterns) {
    if (p.re.test(scan)) return p.name;
  }
  const view = executableView(command, tool);
  const segHit = classifySegments(view, tool);
  if (segHit) return segHit;
  if (depth < 4) {
    const { segments, substitutions } = parseExecutable(normalizeEscapes(view, tool));
    const wrapped = segments.map((s) => matchWrapper(s, tool));
    const interpHit = classifyInterpreterSegments(segments.filter((_, i) => wrapped[i] === null), tool);
    if (interpHit) return interpHit;
    const payloads = [
      ...wrapped.flatMap((w) => w ? [{ text: w.payload, tool: w.shell === "powershell" ? "PowerShell" : tool }, ...w.alt && w.alt !== w.payload ? [{ text: w.alt, tool }] : []] : []),
      ...substitutions.map((s) => ({ text: s, tool })),
      ...iexPayloads(segments, tool).map((text) => ({ text, tool }))
    ];
    for (const payload of payloads) {
      const inner = readPayload(payload.text, depth + 1, payload.tool, heredocs);
      if (inner) return inner;
    }
  }
  return null;
}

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

// src/shared/scoped-cleanup.ts
import { execFileSync } from "child_process";
import { lstatSync, readdirSync, readFileSync as readFileSync2, realpathSync, statSync as statSync3 } from "fs";
import { tmpdir } from "os";
import * as nodePath from "path";
var BASH_RM = /^rm[ \t]+(?:-rf|-fr|-r[ \t]+-f|-f[ \t]+-r)[ \t]+(?:'([^']*)'|"([^"]*)"|([^\s'"]+))$/;
var PS_HEAD = /^Remove-Item[ \t]+/i;
var PS_TOKEN = /[ \t]*(-[A-Za-z]+(?=[ \t]|$)|'[^']*'|"[^"]*"|[^\s'"]+)/y;
var PATH_BLACKLIST = /[^\x20-\x7e]|[$`%*?[\]{}~;&|<>()!#,@]/;
var SESSION_ID2 = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
function bashRmPath(command) {
  const m = BASH_RM.exec(command);
  if (!m) return null;
  const [, single, double, bare2] = m;
  if (bare2 !== void 0 && bare2.includes("\\")) return null;
  if (double !== void 0 && /\\[\\$`"]|\\$/.test(double)) return null;
  return single ?? double ?? bare2 ?? null;
}
function powershellPath(command) {
  const head = PS_HEAD.exec(command);
  if (!head) return null;
  PS_TOKEN.lastIndex = head[0].length;
  const tokens = [];
  let end = head[0].length;
  for (let m = PS_TOKEN.exec(command); m; m = PS_TOKEN.exec(command)) {
    tokens.push(m[1]);
    end = PS_TOKEN.lastIndex;
  }
  if (command.slice(end).trim() !== "") return null;
  return interpretPowershellTokens(tokens);
}
function unquote(token) {
  if (token.startsWith("'") && token.endsWith("'") && token.length >= 2) return token.slice(1, -1);
  if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) return token.slice(1, -1);
  if (token.startsWith("'") || token.startsWith('"')) return null;
  return token;
}
function interpretPowershellTokens(tokens) {
  let recurse = false;
  let force = false;
  const paths = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const lower = t.toLowerCase();
    if (lower === "-recurse") {
      if (recurse) return null;
      recurse = true;
      continue;
    }
    if (lower === "-force") {
      if (force) return null;
      force = true;
      continue;
    }
    if (lower === "-path" || lower === "-literalpath") {
      const value = tokens[++i];
      if (value === void 0 || /^-[A-Za-z]/.test(value)) return null;
      const v2 = unquote(value);
      if (v2 === null) return null;
      paths.push(v2);
      continue;
    }
    if (/^-[A-Za-z]/.test(t)) return null;
    const v = unquote(t);
    if (v === null) return null;
    paths.push(v);
  }
  if (!recurse || paths.length !== 1) return null;
  return paths[0];
}
function literalPath(command, tool) {
  if (/[\r\n\u0000]/.test(command)) return null;
  const c = command.trim();
  if (!c) return null;
  const path = tool === "PowerShell" ? powershellPath(c) : tool === "Bash" ? bashRmPath(c) : null;
  if (!path || path.startsWith("-") || PATH_BLACKLIST.test(path)) return null;
  return path;
}
function absolute(raw, tool, ctx) {
  let s = raw;
  if (ctx.platform === "win32") {
    if (tool === "Bash") {
      const m = /^\/([a-zA-Z])(\/.*)?$/.exec(s);
      if (m) s = `${m[1]}:${m[2] ?? "/"}`;
    }
    if (!/^[a-zA-Z]:[\\/]/.test(s) || s.slice(2).includes(":")) return null;
    if (s.split(/[\\/]/).includes("..")) return null;
    const out = ctx.p.resolve(s);
    return out.split("\\").slice(1).some((seg) => /[. ]$/.test(seg)) ? null : out;
  }
  if (!s.startsWith("/") || s.split("/").includes("..")) return null;
  return ctx.p.resolve(s);
}
var fold = (s, ctx) => ctx.platform === "win32" ? s.toLowerCase() : s;
function below(base, target, ctx) {
  const b = fold(base, ctx).replace(/[\\/]+$/, "");
  const t = fold(target, ctx);
  if (!t.startsWith(b + ctx.p.sep)) return null;
  const rest = target.slice(b.length + 1).split(ctx.p.sep).filter(Boolean);
  return rest.length ? rest : null;
}
function realResolve(p, ctx) {
  const tail = [];
  let cur = p;
  for (; ; ) {
    try {
      const r = ctx.realpath(cur);
      return tail.length ? ctx.p.join(r, ...tail.reverse()) : r;
    } catch {
    }
    const parent = ctx.p.dirname(cur);
    if (parent === cur) return null;
    tail.push(ctx.p.basename(cur));
    cur = parent;
  }
}
function sameName(a, b, ctx) {
  return fold(a, ctx) === fold(b, ctx);
}
function isScratchShape(segs, sessionId, ctx) {
  return !!segs && segs.length >= 4 && sameName(segs[1], sessionId, ctx) && sameName(segs[2], "scratchpad", ctx);
}
function inScratchpad(target, real, sessionId, tmp, ctx) {
  if (!SESSION_ID2.test(sessionId)) return false;
  const realClaude = realResolve(ctx.p.join(tmp, "claude"), ctx);
  if (!realClaude) return false;
  const realTmp = realResolve(tmp, ctx);
  const lexicalBases = [ctx.p.join(tmp, "claude"), ...realTmp ? [ctx.p.join(realTmp, "claude")] : []];
  const lexical = lexicalBases.some((base) => isScratchShape(below(base, target, ctx), sessionId, ctx));
  return lexical && isScratchShape(below(realClaude, real, ctx), sessionId, ctx);
}
function defaultGitCommonDir(cwd) {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[k];
  try {
    const out = execFileSync("git", ["-C", cwd, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      timeout: 3e3,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      env
    }).trim();
    return out ? nodePath.resolve(cwd, out) : null;
  } catch {
    return null;
  }
}
function kindOf(p) {
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return "link";
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return null;
  }
}
function realOf(p, ctx) {
  try {
    return ctx.realpath(p);
  } catch {
    return null;
  }
}
function readSmall(p) {
  if (kindOf(p) !== "file") return null;
  try {
    if (statSync3(p).size > 4096) return null;
    const text = readFileSync2(p, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}
function isGenuineGitDir(dir) {
  return kindOf(dir) === "dir" && kindOf(nodePath.join(dir, "HEAD")) === "file" && kindOf(nodePath.join(dir, "objects")) === "dir" && kindOf(nodePath.join(dir, "refs")) === "dir" && kindOf(nodePath.join(dir, "commondir")) === null && kindOf(nodePath.join(dir, "gitdir")) === null;
}
function gitdirTarget(gitFile, ctx) {
  const text = readSmall(gitFile);
  const m = text === null ? null : /^gitdir:[ \t]*([^\r\n]+?)[ \t]*\r?\n?$/.exec(text);
  return m ? ctx.p.resolve(ctx.p.dirname(gitFile), m[1]) : null;
}
function adminPath(adminDir, name, ctx) {
  const text = readSmall(ctx.p.join(adminDir, name));
  const line = text === null ? null : /^([^\r\n]+?)[ \t]*\r?\n?$/.exec(text);
  return line ? ctx.p.resolve(adminDir, line[1]) : null;
}
function primaryGitFromWorktreeFile(gitFile, ctx) {
  const adminDir = gitdirTarget(gitFile, ctx);
  if (!adminDir) return null;
  const worktrees = ctx.p.dirname(adminDir);
  const primaryGit = ctx.p.dirname(worktrees);
  if (!sameName(ctx.p.basename(worktrees), "worktrees", ctx) || !sameName(ctx.p.basename(primaryGit), ".git", ctx)) return null;
  if (!isGenuineGitDir(primaryGit) || kindOf(adminDir) !== "dir") return null;
  const realPrimary = realOf(primaryGit, ctx);
  const realAdmin = realOf(adminDir, ctx);
  if (!realPrimary || !realAdmin) return null;
  if (!sameName(realAdmin, ctx.p.join(realPrimary, "worktrees", ctx.p.basename(adminDir)), ctx)) return null;
  const back = adminPath(adminDir, "gitdir", ctx);
  const common = adminPath(adminDir, "commondir", ctx);
  const realBack = back ? realOf(back, ctx) : null;
  const realFile = realOf(gitFile, ctx);
  const realCommon = common ? realOf(common, ctx) : null;
  if (!realBack || !realFile || !realCommon) return null;
  if (!sameName(realBack, realFile, ctx) || !sameName(realCommon, realPrimary, ctx)) return null;
  return primaryGit;
}
function provenGitDir(cwd, ctx) {
  const real = realOf(cwd, ctx);
  if (!real) return null;
  for (let dir = real; ; dir = ctx.p.dirname(dir)) {
    const dotGit = ctx.p.join(dir, ".git");
    const kind = kindOf(dotGit);
    if (kind === "dir") return isGenuineGitDir(dotGit) ? dotGit : null;
    if (kind === "file") return primaryGitFromWorktreeFile(dotGit, ctx);
    if (kind !== null) return null;
    if (ctx.p.dirname(dir) === dir) return null;
  }
}
function worktreesRoot(cwd, deps, ctx) {
  if (!cwd || !ctx.p.isAbsolute(cwd)) return null;
  const realCwd = realOf(cwd, ctx);
  if (!realCwd || !sameName(realCwd, ctx.p.resolve(cwd), ctx)) return null;
  const proven = provenGitDir(cwd, ctx);
  if (!proven || !sameName(ctx.p.basename(proven), ".git", ctx)) return null;
  const common = (deps.gitCommonDir ?? defaultGitCommonDir)(cwd);
  if (!common) return null;
  const realProven = realOf(proven, ctx);
  const realCommon = realOf(common, ctx);
  if (!realProven || !realCommon || !sameName(realProven, realCommon, ctx)) return null;
  return ctx.p.join(ctx.p.dirname(proven), ".claude", "worktrees");
}
function inWorktrees(target, real, wtRoot, ctx) {
  const realRepo = realResolve(ctx.p.dirname(ctx.p.dirname(wtRoot)), ctx);
  const realRoot = realResolve(wtRoot, ctx);
  if (!realRepo || !realRoot) return false;
  if (!sameName(realRoot, ctx.p.join(realRepo, ".claude", "worktrees"), ctx)) return false;
  const lexical = [wtRoot, realRoot].some((base) => below(base, target, ctx) !== null);
  return lexical && below(realRoot, real, ctx) !== null;
}
var DEFAULT_MAX_ENTRIES = 2e3;
function treeIsPlain(root, max, ctx) {
  const stack = [root];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop();
    let st;
    try {
      st = lstatSync(dir);
    } catch (err) {
      if (err.code === "ENOENT" && dir === root) return true;
      return false;
    }
    if (st.isSymbolicLink()) return false;
    if (!st.isDirectory()) continue;
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return false;
    }
    seen += names.length;
    if (seen > max) return false;
    for (const n of names) stack.push(ctx.p.join(dir, n));
  }
  return true;
}
function rootKind(target, real, tmp, input, deps, ctx) {
  if (typeof input.session_id === "string" && inScratchpad(target, real, input.session_id, tmp, ctx)) return "scratchpad";
  const wtRoot = worktreesRoot(input.cwd, deps, ctx);
  return wtRoot && inWorktrees(target, real, wtRoot, ctx) ? "worktree" : null;
}
function scopedCleanupKind(command, input, deps = {}) {
  try {
    const tool = input.tool_name || input.tool || "Bash";
    const raw = literalPath(command, tool);
    if (!raw) return null;
    const platform = deps.platform ?? process.platform;
    const ctx = {
      platform,
      p: platform === "win32" ? nodePath.win32 : nodePath.posix,
      realpath: deps.realpath ?? ((p) => realpathSync.native(p))
    };
    const target = absolute(raw, tool, ctx);
    if (!target) return null;
    const real = realResolve(target, ctx);
    if (!real) return null;
    const tmp = ctx.p.resolve(deps.tmpdir ?? tmpdir());
    const kind = rootKind(target, real, tmp, input, deps, ctx);
    if (!kind) return null;
    return treeIsPlain(real, deps.maxEntries ?? DEFAULT_MAX_ENTRIES, ctx) ? kind : null;
  } catch {
    return null;
  }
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
function dialectsFor(tool) {
  return tool && SHELL_TOOLS.get(tool)?.dialects || ["Bash"];
}

// src/shared/guard-deadline.ts
import { writeSync } from "fs";
import { Script as Script2 } from "vm";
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
  script ??= new Script2(`globalThis.${SLOT}()`);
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

// src/destructive-command-guard.ts
var HOOK = "destructive-command-guard";
var UNREADABLE_PATTERN = "unreadable command text";
var SCOPED_CLEANUP_REASON = "scoped-cleanup";
var SCOPED_PATTERNS = /* @__PURE__ */ new Set(["recursive rm", "PowerShell recursive delete (Remove-Item -Recurse)"]);
function decide(command, input, env = process.env, scopedDeps) {
  const typedOverride = env.SKIP_DESTRUCTIVE_GUARD === "1" || /^\s*SKIP_DESTRUCTIVE_GUARD=1\s+/.test(command) || /^\s*\$env:SKIP_DESTRUCTIVE_GUARD\s*=\s*['"]?1['"]?\s*;/i.test(command);
  const locked = overrideLocked(input, env);
  const overridden = typedOverride && !locked;
  const ignored = typedOverride && locked ? { overrideIgnored: true } : {};
  const toolName = input.tool_name || input.tool;
  const pattern = readUnderDeadline(command, () => {
    let found = null;
    const scanned = toolName === "Bash" ? blankDocHeredocBody(command) : command;
    for (const dialect of dialectsFor(toolName)) {
      found = classifyDestructive(scanned, 0, dialect);
      if (found) break;
    }
    if (!found && mayRunUnderCmd(toolName)) {
      for (const dialect of dialectsFor(toolName)) {
        if (stripQuotedStrings(scanned, dialect) === scanned) continue;
        found = classifyQuotesKept(scanned, dialect);
        if (found) break;
      }
    }
    return found ?? (namesOutwardEas(command) ? EAS_PATTERN : null);
  }, dialectsFor(toolName).length > 1);
  if (overridden) return pattern ? { decision: "allow", pattern, override: true } : { decision: "allow" };
  if (!pattern) return { decision: "allow", ...ignored };
  const scoped = SCOPED_PATTERNS.has(pattern) ? scopedCleanupKind(command, input, scopedDeps) : null;
  if (scoped) return { decision: "allow", pattern, scoped, ...ignored };
  return { decision: isUnattended(input, env) ? "deny" : "ask", pattern, ...ignored };
}
function decideOrAsk(command, input, env = process.env, run = decide) {
  try {
    return run(command, input, env);
  } catch (err) {
    logGuardError(HOOK, err);
    return { decision: isUnattended(input, env) ? "deny" : "ask", pattern: parseErrorPattern(err) };
  }
}
function reasonFor(decision, pattern, command, overrideIgnored = false) {
  const what = pattern.startsWith(PARSE_ERROR_PREFIX) ? "command the guard could not read" : "destructive command";
  const head = decision === "deny" ? `BLOCKED (fail-closed): ${what} in an unattended/bypass context` : `CONFIRM: this is a ${what}`;
  return `${head}

Matched: ${pattern}
Command: ${command.slice(0, 300)}

${decision === "deny" ? `An interactive confirmation would hang a headless/autonomous run, so this is denied. Ask Dave for a yes, or state the reason this command is needed. Do not work around this block.` : `Approve only if you intend this irreversible operation. (Gate: destructive-command-guard; see ~/.claude/docs/security/destructive-commands.md.)`}${overrideIgnored ? `

${OVERRIDE_IGNORED_NOTE}` : ""}`;
}
async function main() {
  let input = {};
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  try {
    const raw = Buffer.concat(chunks).toString("utf-8").trim();
    if (raw) input = JSON.parse(raw);
  } catch (err) {
    logGuardError(HOOK, err);
    console.log("{}");
    return;
  }
  decideInTime(HOOK, () => judge(input), () => answerLate(HOOK, input));
}
function judge(input) {
  const shell = readShellCommand(input);
  if (shell.kind === "not-shell") {
    console.log("{}");
    return;
  }
  if (shell.kind === "unreadable") {
    emit(input, isUnattended(input) ? "deny" : "ask", UNREADABLE_PATTERN, `${shell.tool} with no string field "${shell.field}"`);
    return;
  }
  const command = shell.text;
  if (!command.trim()) {
    console.log("{}");
    return;
  }
  const { decision, pattern, override, scoped, overrideIgnored } = decideOrAsk(command, input);
  if (override && pattern) logGuardDecision(HOOK, input, "override", pattern, { command });
  if (overrideIgnored) logGuardDecision(HOOK, input, "warn", "override-ignored: SKIP_DESTRUCTIVE_GUARD", { command });
  if (scoped) logGuardDecision(HOOK, input, "allow", `${SCOPED_CLEANUP_REASON}:${scoped}`, { command });
  if (decision === "allow" || !pattern) {
    console.log("{}");
    return;
  }
  emit(input, decision, pattern, command, overrideIgnored === true);
}
function emit(input, decision, pattern, command, overrideIgnored = false) {
  logGuardDecision(HOOK, input, decision, pattern, { command });
  const output = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision,
      permissionDecisionReason: reasonFor(decision, pattern, command, overrideIgnored)
    }
  };
  console.log(JSON.stringify(output));
}
if (!process.env.VITEST && /(^|[\\/])destructive-command-guard\.(mjs|js|ts)$/.test(process.argv[1] || "")) {
  main().catch((err) => {
    logGuardError(HOOK, err);
    console.log("{}");
  });
}
export {
  SCOPED_CLEANUP_REASON,
  UNREADABLE_PATTERN,
  classifyDestructive,
  decide,
  decideOrAsk,
  extractShellWrapperPayloads,
  isUnattended,
  normalizeGitGlobalOptions,
  parseExecutable,
  reasonFor,
  stripQuotedStrings
};
