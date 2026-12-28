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
    const path3 = guardLogPath(env);
    mkdirSync(dirname(path3), { recursive: true, mode: 448 });
    appendFileSync(path3, JSON.stringify(entry) + "\n", { mode: 384 });
  } catch {
  }
}
var DENIED_TAIL_BYTES = 262144;
function guardDeniedFor(toolUseId, env = process.env) {
  if (!toolUseId) return false;
  try {
    const path3 = guardLogPath(env);
    const size = statSync(path3).size;
    const len = Math.min(size, DENIED_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const fd = openSync(path3, "r");
    try {
      readSync(fd, buf, 0, len, size - len);
    } finally {
      closeSync(fd);
    }
    return buf.toString("utf8").split("\n").some((line) => {
      if (!line.includes(toolUseId)) return false;
      try {
        const row = JSON.parse(line);
        return row.tool_use_id === toolUseId && row.decision === "deny";
      } catch {
        return false;
      }
    });
  } catch {
    return false;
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
    const path3 = guardLogPath(env);
    mkdirSync(dirname(path3), { recursive: true, mode: 448 });
    appendFileSync(path3, JSON.stringify(entry) + "\n", { mode: 384 });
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
function appendTraceRow(row, opts = {}) {
  try {
    const dir = opts.dir ?? traceDir(process.env);
    const day = row.ts.slice(0, 10);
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

// src/pre-pr-gate.ts
import { spawnSync } from "child_process";
import { createHash as createHash2 } from "crypto";
import { accessSync, appendFileSync as appendFileSync3, constants, existsSync as existsSync3, mkdirSync as mkdirSync4, readFileSync as readFileSync5, statSync as statSync4 } from "fs";
import { dirname as dirname4, isAbsolute, join as join6, posix, resolve as resolve2, win32 } from "path";

// src/shared/gh-open-prefix.ts
var GH_OPT_PREFIX = String.raw`(?:[^\S\r\n]+[\w.\/:=@-]+){1,6}?`;

// src/pr-opened-review-loop.ts
import { existsSync, mkdirSync as mkdirSync2, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join as join4 } from "path";
import { homedir as homedir3, tmpdir } from "os";

// src/shared/router-config.ts
import { dirname as dirname2, join as join3 } from "path";
var CONFIG_REL = "review-router.config.json";
function routerConfigText(cwd, readFile, home) {
  let dir = cwd;
  for (let i = 0; i < 40; i++) {
    const text = readFile(join3(dir, CONFIG_REL));
    if (text !== null) return text;
    const up = dirname2(dir);
    if (up === dir) break;
    dir = up;
  }
  return readFile(join3(home, "continuous-claude", CONFIG_REL));
}
function routerFlag(cwd, readFile, home, section, key) {
  const text = routerConfigText(cwd, readFile, home);
  if (text === null) return false;
  try {
    const cfg = JSON.parse(text);
    return cfg?.[section]?.[key] === true;
  } catch {
    return false;
  }
}

// src/pr-opened-review-loop.ts
var COMMAND_TOOLS = /* @__PURE__ */ new Set(["Bash", "PowerShell"]);
var PR_CREATE_RE = new RegExp(String.raw`\bgh(?:\s+|${GH_OPT_PREFIX}[^\S\r\n]+)pr\s+(?:create|new)\b`, "i");
var GH_API_RE = /\bgh\s+api\b/i;
var PULLS_PATH_RE = /\/pulls\/?(?=[\s"'?]|$)/i;
var POST_METHOD_RE = /(?:^|\s)(?:-X\s*|--method(?:\s+|=))POST\b/i;
var ANY_METHOD_RE = /(?:^|\s)(?:-X\s*|--method(?:\s+|=))\w/i;
var FIELD_FLAG_RE = /(?:^|\s)(?:-[fF]\s*["']?[\w.[\]-]+=|--(?:raw-field|field|input)[\s=])/;
var GH_API_SEGMENT_RE = /\bgh\s+api\b[^|;&\n]*/i;
var DATA_VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"']+)+`;
var DATA_FLAG_RE = new RegExp(String.raw`(^|\s)(-[fFHqt]\s*|--(?:raw-field|field|header|jq|template|input)(?:\s+|=))${DATA_VALUE}`, "g");
var PR_URL_RE = /https:\/\/github\.com\/([^/\s"']+)\/([^/\s"']+)\/pull\/(\d+)/;
function joinContinuations(command, shell) {
  const text = command || "";
  return shell === "bash" ? text.replace(/\\\r?\n/g, "") : text.replace(/[ \t]*`\r?\n[ \t]*/g, " ");
}
function normalizeGh(command) {
  return (command || "").replace(/(["'])gh(?:\.exe)?\1(?=\s)|\bgh\.exe(?=\s)/gi, "gh");
}
var squashQuotes = (text) => text.replace(/["'\\]/g, "");
function isPrOpenCommand(command) {
  const text = normalizeGh(command);
  return isPrOpenText(joinContinuations(text, "bash")) || isPrOpenText(joinContinuations(text, "pwsh"));
}
function isPrOpenText(cmd) {
  if (PR_CREATE_RE.test(cmd) || PR_CREATE_RE.test(squashQuotes(cmd))) return true;
  if (!GH_API_RE.test(cmd)) return false;
  const api = cmd.match(GH_API_SEGMENT_RE)?.[0] ?? "";
  const bare = api.replace(DATA_FLAG_RE, "$1$2");
  if (!PULLS_PATH_RE.test(bare)) return false;
  if (POST_METHOD_RE.test(bare)) return true;
  return FIELD_FLAG_RE.test(api) && !ANY_METHOD_RE.test(bare);
}
function responseText(resp) {
  if (resp === null || resp === void 0) return "";
  if (typeof resp === "string") return resp;
  if (resp && typeof resp === "object") {
    const o = resp;
    const parts = [o.output, o.stdout, o.stderr, o.content].filter(
      (v) => typeof v === "string"
    );
    if (parts.length) return parts.join("\n");
  }
  try {
    return JSON.stringify(resp ?? "");
  } catch {
    return "";
  }
}
function extractPrInfo(responseTxt) {
  const urlMatch = responseTxt.match(PR_URL_RE);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2], number: urlMatch[3], url: urlMatch[0] };
  }
  return null;
}
function safeSession(sessionId) {
  return (sessionId || "no-session").replace(/[^a-zA-Z0-9_-]/g, "_");
}
function statePath(sessionId) {
  return join4(tmpdir(), `pr-opened-review-loop-${safeSession(sessionId)}.json`);
}
function legacyStatePath(sessionId) {
  return join4(tmpdir(), `pr-opened-coderabbit-loop-${safeSession(sessionId)}.json`);
}
function readSeen(p) {
  try {
    if (!existsSync(p)) return [];
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}
function alreadyFired(sessionId, url) {
  return readSeen(statePath(sessionId)).includes(url) || readSeen(legacyStatePath(sessionId)).includes(url);
}
function markFired(sessionId, url) {
  try {
    const legacy = legacyStatePath(sessionId);
    const seen = [.../* @__PURE__ */ new Set([...readSeen(statePath(sessionId)), ...readSeen(legacy), url])];
    mkdirSync2(tmpdir(), { recursive: true });
    writeFileSync(statePath(sessionId), JSON.stringify(seen), "utf8");
    if (existsSync(legacy)) unlinkSync(legacy);
  } catch {
  }
}
var WATCH_REPO = "rev4nchist/continuous-claude-v3";
var loopText = (info) => `/loop 5m Check the PR review bots that must review the head (in CCv3, the bots \`node scripts/github/review-status.mjs ${info.number}\` requires; elsewhere, the repo's configured bots) on ${info.owner}/${info.repo} PR #${info.number} (stop when reviews of the head land or after 60 minutes; fix real findings; dismiss false positives with a reason; verify thread isResolved via GraphQL; never merge)`;
function checkpointText(info, ledger) {
  const call = `the pr_checkpoint tool with pr: ${info.number} and body: the path of the PR body file that pre-pr.mjs --body checked (mcp__ccv3-mods__pr_checkpoint)`;
  const never = "Never mark it ready or add a review: label yourself; the checkpoint does both. ";
  if (ledger) {
    return `Either way, also call ${call}. If it returns a question, ask Dave that question with AskUserQuestion, word for word, then call pr_checkpoint again with the same pr and body. Only his tap records a pick. An answer that matches no option records nothing, and the PR stays a draft. ` + never;
  }
  return `Either way, also call ${call}. Without that call /pathway has no checkpoint to record, and the PR stays a draft. ` + never;
}
function buildContext(info, ledger = false) {
  const head = `PR OPENED: ${info.url}. Per ~/.claude/rules-ondemand/pr-review-loop.md, `;
  if (`${info.owner}/${info.repo}`.toLowerCase() === WATCH_REPO) {
    return head + `FIRST call the pr_watch tool with pr: ${info.number} (mcp__ccv3-mods__pr_watch), in this same turn. It watches the review bots the labels require (CodeRabbit while Greptile auto review is off) and CI for you and tells Dave at READY (a toast), not you; never merge. Only if that tool does not exist, start the REVIEW LOOP instead: ${loopText(info)}. ` + checkpointText(info, ledger) + `Then, in that same turn, start node scripts/github/wait-ci.mjs ${info.number} with run_in_background. It ends at READY, a failed check or its time limit, and that starts a turn in you. Then send READY or the failure to the seat by SendMessage. The seat reads GitHub before any land word. This applies to every PR in every session.`;
  }
  return head + `START THE REVIEW LOOP NOW, in this same turn: ${loopText(info)}. This applies to every PR in every session.`;
}
function ledgerOn(cwd) {
  const readFile = (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  };
  return routerFlag(cwd || process.cwd(), readFile, homedir3(), "checkpoint", "ledger");
}
function main() {
  const raw = readFileSync(0, "utf8");
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    console.log("{}");
    return;
  }
  const tool = input.tool_name || "";
  if (!COMMAND_TOOLS.has(tool)) {
    console.log("{}");
    return;
  }
  const command = input.tool_input?.command || "";
  if (!isPrOpenCommand(command)) {
    console.log("{}");
    return;
  }
  const text = responseText(input.tool_response);
  const info = extractPrInfo(text);
  if (!info) {
    console.log("{}");
    return;
  }
  const sessionId = input.session_id || "";
  if (alreadyFired(sessionId, info.url)) {
    console.log("{}");
    return;
  }
  markFired(sessionId, info.url);
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: buildContext(info, ledgerOn(input.cwd || ""))
      }
    })
  );
}
if ((process.argv[1] || "").includes("pr-opened-review-loop")) {
  try {
    main();
  } catch {
    console.log("{}");
  }
}

// src/shared/checkpoint-shapes.ts
var QUOTED = /"[^"]*"|'[^']*'/g;
var stripQuotes = (text) => text.replace(QUOTED, " ");
var segmentsOf = (text) => text.split(/[;&|\r\n]+/);
var countOf = (re, text) => (text.match(re) ?? []).length;
var plainPart = (segment) => segment.split(/#|<|>|\$\(|`/)[0];
var quoteDoubt = (raw) => /\\["']|`["']/.test(raw) || countOf(/["']/g, stripQuotes(raw)) % 2 === 1;
function uncovered(raw, re, ok) {
  const total = countOf(re, squashQuotes(raw));
  if (total === 0) return false;
  if (quoteDoubt(raw)) return true;
  const covered = segmentsOf(stripQuotes(raw)).map(plainPart).filter(ok).reduce((n, s) => n + countOf(re, s), 0);
  return total > covered;
}
var CLI_CREATE = /\bgh\s+pr\s+create\b/gi;
var GH_API = /\bgh\s+api\b/gi;
var CLI_DRAFT = /(?:^|\s)(?:--draft|-d)(?=\s|$)/;
var API_DRAFT = /(?:^|\s)(?:-F|-f|--field|--raw-field)(?:=|\s+)draft=true(?=\s|$)/;
var DRAFT_FALSE = /\bdraft=false\b/i;
var apiCreateUncovered = (raw) => segmentsOf(raw).some((s) => /\bgh\s+api\b/i.test(s) && isPrOpenText(s) && !API_DRAFT.test(plainPart(stripQuotes(s))));
function isNonDraftCreate(raw) {
  if (DRAFT_FALSE.test(raw)) return true;
  if (!/\bgh\s+pr\s+create\b/i.test(squashQuotes(raw))) return uncovered(raw, GH_API, (s) => API_DRAFT.test(s));
  return uncovered(raw, CLI_CREATE, (s) => CLI_DRAFT.test(s)) || apiCreateUncovered(raw);
}
var READY_GRAPHQL = /markPullRequestReadyForReview/i;
var UNDO = /(?:^|\s)--undo(?=\s|$)/;
var OTHER_GH_WORD = "list|ls|view|status|checks|diff|comment|edit|close|reopen|merge|create|new|checkout|co|review|lock|unlock|update-branch|develop|issue|search|api|run|repo|label|release|workflow|gist|auth|config|alias|browse|codespace|extension|cache|project|secret|variable|ruleset|org";
var GH_WORD = String.raw`(?!(?:${OTHER_GH_WORD})(?:[ \t]|$))[^\s|;&]+`;
var GH_WORD_BEFORE_PR = String.raw`(?!(?:${OTHER_GH_WORD}|pr)(?:[ \t]|$))[^\s|;&]+`;
var GH_WORD_NOT_READY = String.raw`(?!(?:${OTHER_GH_WORD}|ready)(?:[ \t]|$))[^\s|;&]+`;
var READY_ANY = new RegExp(String.raw`\bgh[ \t]+(?:${GH_WORD_BEFORE_PR}[ \t]+)*?pr[ \t]+(?:${GH_WORD}[ \t]+)*?ready\b`, "gi");
var READY_BRACE_ALL = new RegExp(String.raw`\bgh[ \t]+(?:${GH_WORD_BEFORE_PR}[ \t]+)*?pr[ \t]+(?:${GH_WORD_NOT_READY}[ \t]+)*?\S*[{}]`, "gi");
var READY_GRAPHQL_ALL = new RegExp(READY_GRAPHQL.source, "gi");
var READ_COMMAND = /^\s*(?:rg|grep|egrep|fgrep|ag|ack|git\s+grep|select-string|sls|findstr|cat|type|get-content|gc)(?=\s)/i;
var SENDS_REQUEST = /\bgh[ \t]+(?:[^\s|;&]+[ \t]+)*?api\b|\b(?:curl|wget|invoke-restmethod|invoke-webrequest|irm|iwr)\b/i;
function graphqlCalls(view) {
  const n = countOf(READY_GRAPHQL_ALL, view);
  if (n === 0 || SENDS_REQUEST.test(squashQuotes(view))) return n;
  return segmentsOf(view).filter((s) => READY_GRAPHQL.test(s)).every((s) => READ_COMMAND.test(s)) ? 0 : n;
}
function readyCallsIn(view) {
  const forms = graphqlCalls(view) + countOf(READY_BRACE_ALL, view);
  const cli = countOf(READY_ANY, squashQuotes(view));
  if (cli === 0 || quoteDoubt(view)) return { total: cli + forms, open: cli + forms };
  const covered = segmentsOf(stripQuotes(view)).map(plainPart).filter((s) => UNDO.test(s)).reduce((n, s) => n + countOf(READY_ANY, s), 0);
  return { total: cli + forms, open: Math.max(0, cli - covered) + forms };
}
function readyCalls(raw) {
  return readyCallsIn(normalizeGh(raw));
}
function isReadyShape(raw) {
  return readyCalls(raw).open > 0;
}
var WORD = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`;
var ADD_LABEL = new RegExp(String.raw`(?:^|\s)--add-label(?:=|\s+)(${WORD})`, "g");
var CREATE_LABEL = new RegExp(String.raw`(?:^|\s)(?:--label(?:=|\s+)|-l\s*)(${WORD})`, "g");
var REVIEW_TOKEN = /review:[\w-]+/gi;
var ISSUE_ENDPOINT = /repos\/([\w.-]+\/[\w.-]+)\/(?:issues|pulls)\/[^\s/"'?]+/gi;
var LABELS_PATH = /\/labels\b/i;
var LABEL_FIELD = /\blabels(?:\[[^\]]*\])?=/i;
var FILE_LABELS = /\blabels(?:\[[^\]]*\])?=@/i;
var LABEL_MUTATION = /\b(?:labelIds|updatePullRequest|updateIssue)\b/;
var INPUT_FLAG = /(?:^|\s)--input(?:=|\s|$)/;
function hasCcv3Endpoint(raw) {
  if (!/\bgh\s+api\b/i.test(raw)) return false;
  return [...raw.matchAll(ISSUE_ENDPOINT)].some((m) => m[1].toLowerCase() === "rev4nchist/continuous-claude-v3");
}
var valuesOf = (re, raw) => [...raw.matchAll(re)].map((m) => m[1]);
var unquote = (word) => word.replace(/["'\\]/g, "");
var reviewTokens = (text) => (text.match(REVIEW_TOKEN) ?? []).map((t) => t.toLowerCase());
function labelShape(raw, create) {
  if (!/\bgh\b/i.test(raw)) return null;
  const squashed = squashQuotes(raw);
  const read = (re) => [...valuesOf(re, raw).map(unquote), ...valuesOf(re, squashed)];
  const values = [...read(ADD_LABEL), ...create ? read(CREATE_LABEL) : []];
  const api = /\bgh\s+api\b/i.test(squashed);
  const labelsApi = api && (LABELS_PATH.test(squashed) || new RegExp(ISSUE_ENDPOINT.source, "i").test(squashed) && LABEL_FIELD.test(squashed));
  const labels = [...new Set(reviewTokens(values.join(" ") + (labelsApi ? ` ${squashed}` : "")))];
  const blind = /addLabelsToLabelable/i.test(raw) || api && (LABEL_MUTATION.test(squashed) || FILE_LABELS.test(squashed) || labelsApi && INPUT_FLAG.test(squashed)) || values.some((v) => /[$`{}]/.test(v));
  return labels.length > 0 || blind ? { labels, blind } : null;
}
var SELF_FLAG = /(?:^|\s)--(?:confirm|apply)(?:=|\s|$)/;
var NODE_CMD = /\bnode(?:\.exe)?["']?\s/i;
var APPLY_N = /(?:^|\s)--apply(?:=["']?\d+(?!\d)|\s+["']?\d+(?![\d>]))/;
var CONFIRM_PATHWAY = /(?:^|\s)--confirm(?:=|\s+)["']?(?:none|coderabbit|both|wait)\b/;
var BY_FLAG = /(?:^|\s)--by(?:=|\s)/;
var SCRIPT_GLOB = /scripts[\\/]+github[\\/]+[^\s"']*[*?[]/i;
var NONLITERAL_REPO = new RegExp(
  String.raw`(?:^|\s)(?:-R\s*=?|--repo(?:\s+|=))["']?[^\s"']*(?:\$|\x60|%[A-Za-z_]\w*%)` + String.raw`|(?:^|[\s;])(?:\$env:)?GH_REPO\s*=\s*["']?[^\s"';]*(?:\$|\x60|%[A-Za-z_]\w*%)`,
  "i"
);
function isSelfConfirm(raw) {
  if (/pr-checkpoint/i.test(raw) && SELF_FLAG.test(raw)) return true;
  if (NODE_CMD.test(raw) && (APPLY_N.test(raw) || CONFIRM_PATHWAY.test(raw) && BY_FLAG.test(raw))) return true;
  return SELF_FLAG.test(raw) && SCRIPT_GLOB.test(raw);
}
var hasNonLiteralRepo = (raw) => NONLITERAL_REPO.test(raw);
function shapesOf(command) {
  const text = normalizeGh(command);
  const create = isPrOpenCommand(text);
  const ready = isReadyShape(text);
  const label = labelShape(text, create);
  const nonLiteral = (create || ready || label !== null) && hasNonLiteralRepo(text);
  return { create, nonDraft: create && isNonDraftCreate(text), ready, label, self: isSelfConfirm(text), nonLiteral };
}
var isGated = (s) => s.create || s.ready || s.label !== null || s.self;
var CCV3_REPO = "rev4nchist/continuous-claude-v3";
var REPO_VALUE = "((?:https?:\\/\\/)?[\\w.-]+(?:\\/[\\w.-]+){1,2})";
var REPO_FLAG = new RegExp(`(?:^|\\s)(?:-R\\s*=?|--repo(?:\\s+|=))["']?${REPO_VALUE}`, "g");
var GH_REPO_ASSIGN = new RegExp(`(?:^|[\\s;])(?:\\$env:)?GH_REPO\\s*=\\s*["']?${REPO_VALUE}`, "gi");
var PR_URL = /github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/\d+/gi;
var ownerRepo = (value) => value.replace(/^https?:\/\//i, "").split("/").slice(-2).join("/").replace(/\.git$/i, "").toLowerCase();
var API_ENDPOINT = /repos\/([\w.-]+\/[\w.-]+)\/pulls\b/gi;
function namedRepo(command, env = {}) {
  const envRepo = env.GH_REPO && new RegExp(`^${REPO_VALUE}$`).exec(env.GH_REPO.trim())?.[1];
  const values = [...command.matchAll(REPO_FLAG), ...command.matchAll(GH_REPO_ASSIGN)].map((m) => m[1]);
  const explicits = [...values, ...envRepo ? [envRepo] : []].map(ownerRepo);
  const endpoints = [...command.matchAll(API_ENDPOINT)].map((m) => m[1].toLowerCase());
  const urls = [...command.matchAll(PR_URL)].map((m) => m[1].toLowerCase());
  const ccv3 = explicits.includes(CCV3_REPO) || endpoints.includes(CCV3_REPO) || urls.includes(CCV3_REPO) || hasCcv3Endpoint(command);
  return ccv3 ? CCV3_REPO : null;
}

// src/shared/config-stricter.ts
var CONFIG_FILE = "review-router.config.json";
var isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
var validCap = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;
var sub = (o, key) => o && isObj(o[key]) ? o[key] : void 0;
function viewOf(cfg) {
  const c = isObj(cfg) ? cfg : null;
  const cap = sub(c, "coderabbit")?.cli_daily_cap_usd;
  return {
    enforce: sub(c, "checkpoint")?.enforce === true,
    cap: validCap(cap) ? cap : null,
    summaryFail: sub(c, "pre_pr")?.summary_mode === "fail"
  };
}
var UNREADABLE_MAIN = {
  checkpoint: { enforce: "unreadable" },
  coderabbit: { cli_daily_cap_usd: "unreadable" },
  pre_pr: { summary_mode: "unreadable" }
};
function mainKey(m, block, key) {
  if (!Object.hasOwn(m, block)) return { set: false, value: void 0 };
  const b = m[block];
  if (!isObj(b)) return { set: true, value: void 0 };
  return Object.hasOwn(b, key) ? { set: true, value: b[key] } : { set: false, value: void 0 };
}
function stricterConfig(main3, branch) {
  const out = isObj(branch) ? structuredClone(branch) : {};
  const m = isObj(main3) ? main3 : null;
  const block = (name) => sub(out, name) ?? {};
  const mainEnforce = m === null ? { set: false, value: void 0 } : mainKey(m, "checkpoint", "enforce");
  const checkpoint = sub(out, "checkpoint");
  const branchSets = checkpoint !== void 0 && Object.hasOwn(checkpoint, "enforce");
  const enforce = m === null || mainEnforce.set && mainEnforce.value !== false || branchSets && checkpoint?.enforce !== false;
  out.checkpoint = { ...block("checkpoint"), enforce };
  const mainCap = m === null ? { set: false, value: void 0 } : mainKey(m, "coderabbit", "cli_daily_cap_usd");
  const caps = [mainCap.set ? validCap(mainCap.value) ? mainCap.value : 0 : void 0, sub(out, "coderabbit")?.cli_daily_cap_usd].filter(validCap);
  if (caps.length > 0) out.coderabbit = { ...block("coderabbit"), cli_daily_cap_usd: Math.min(...caps) };
  const mainMode = m === null ? { set: false, value: void 0 } : mainKey(m, "pre_pr", "summary_mode");
  if (mainMode.set && mainMode.value !== "note" || sub(out, "pre_pr")?.summary_mode === "fail") out.pre_pr = { ...block("pre_pr"), summary_mode: "fail" };
  return out;
}
function objectOf(text) {
  if (typeof text !== "string") return null;
  try {
    const v = JSON.parse(text);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}
var FORK_REF = "refs/remotes/fork/main";
var LOCAL_REF = "refs/heads/main";
function refState(top, git, ref) {
  try {
    const run = git(top, ["rev-parse", "--verify", "--quiet", ref]);
    return run.status === 0 ? "yes" : run.status === 1 ? "no" : "error";
  } catch {
    return "error";
  }
}
function committedConfig(top, git, ref) {
  try {
    const shown = git(top, ["show", `${ref}:${CONFIG_FILE}`]);
    return shown.status === 0 ? objectOf(shown.stdout) : null;
  } catch {
    return null;
  }
}
function mainConfigOf(top, git) {
  const fork = refState(top, git, FORK_REF);
  if (fork === "error") return UNREADABLE_MAIN;
  if (fork === "yes") return committedConfig(top, git, FORK_REF) ?? UNREADABLE_MAIN;
  const local = refState(top, git, LOCAL_REF);
  if (local === "error") return UNREADABLE_MAIN;
  if (local === "yes") return committedConfig(top, git, LOCAL_REF) ?? UNREADABLE_MAIN;
  return null;
}

// src/shared/mask-quotes.ts
var BASH_STRING = /"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g;
var PWSH_STRING = /"(?:[^"`]|`[\s\S])*"|'(?:[^']|'')*'/g;
var blank = (s) => s[0] + " ".repeat(s.length - 2) + s[s.length - 1];
function maskQuoted(command, tool = "Bash") {
  return command.replace(tool === "PowerShell" ? PWSH_STRING : BASH_STRING, blank);
}
function quotedSpans(command, tool = "Bash") {
  return [...command.matchAll(tool === "PowerShell" ? PWSH_STRING : BASH_STRING)].map((m) => [m.index, m.index + m[0].length]);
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

// src/shared/inert-quotes.ts
var INERT_HEAD = new RegExp(
  String.raw`^\s*(?:echo|printf|Write-(?:Host|Output|Warning|Information)|git\s+commit|claude|ntn|curl|gh\s+(?:pr|issue)\s+comment` + String.raw`|node(?:\.exe)?\s+(?:\S*[\\/])?lane\.mjs\s+(?:add|note|say))(?=\s|$)`,
  "i"
);
var PLAIN_HEAD = /^\s*(?:cd|Set-Location|git\s+(?:add|status))(?=\s|$)/i;
var SEGMENT_BREAK = /[;&|\r\n]+/g;
var HARMLESS_REDIRECT = /\d*>&\d+|&>\s*\/dev\/null(?=[\s;&|]|$)|\d*>>?\s*(?:\/dev\/null|\$null|nul)(?=[\s;&|]|$)/gi;
var RUNS_TEXT = /\$\(|`|<<|@['"]/;
var SPECIAL_STRING = /\$['"]|[\u{2018}-\u{201F}\0\v\f\x85\u{2028}\u{2029}]/u;
var OUTSIDE_RISK = /[#(){}'"]/;
function headMatches(head, masked, raw) {
  return head.test(masked) && head.test(raw);
}
function plainSegments(command, tool) {
  if (RUNS_TEXT.test(command) || SPECIAL_STRING.test(command)) return null;
  const spans = quotedSpans(command, tool);
  if (spans.some(([s]) => s > 0 && command[s - 1] === "\\")) return null;
  const chars = command.split("");
  for (const [s, e] of spans) chars.fill(" ", s, e);
  const masked = chars.join("");
  if (OUTSIDE_RISK.test(masked)) return null;
  const cut = masked.replace(HARMLESS_REDIRECT, (r) => " ".repeat(r.length));
  const segs = [];
  let from = 0;
  const breaks = [...cut.matchAll(SEGMENT_BREAK)].map((m) => ({ at: m.index, len: m[0].length }));
  for (const end of [...breaks, { at: cut.length, len: 0 }]) {
    const seg = cut.slice(from, end.at);
    if (seg.trim() !== "") {
      if (seg.includes(">")) return null;
      segs.push({ from, end: end.at, masked: seg });
    }
    from = end.at + end.len;
  }
  return { spans, segs };
}
function inertSpans(command, tool, openHead) {
  const none = /* @__PURE__ */ new Set();
  const plain = plainSegments(command, tool);
  if (!plain) return none;
  const out = /* @__PURE__ */ new Set();
  for (const { from, end, masked } of plain.segs) {
    const raw = command.slice(from, end);
    if (headMatches(PLAIN_HEAD, masked, raw)) continue;
    if (openHead !== void 0 && headMatches(openHead, masked, raw)) continue;
    if (!headMatches(INERT_HEAD, masked, raw)) return none;
    for (const [s, e] of plain.spans) if (s >= from && e <= end) out.add(`${s}:${e}`);
  }
  return out;
}
function blankInertQuotes(command, tool) {
  if (tool !== void 0 && tool !== "Bash" && tool !== "PowerShell") return command;
  if (tool === "Bash") {
    const doc = blankDocHeredocBody(command);
    if (doc !== command) return doc;
  }
  return blankSpans(command, inertSpans(command, "Bash"), inertSpans(command, "PowerShell"));
}
function blankSpans(command, bash, pwsh) {
  let out = command;
  for (const id of bash) {
    if (!pwsh.has(id)) continue;
    const [s, e] = id.split(":").map(Number);
    out = out.slice(0, s + 1) + " ".repeat(e - s - 2) + out.slice(e - 1);
  }
  return out;
}
function blankInertQuotesAround(command, tool, openHead) {
  if (tool !== void 0 && tool !== "Bash" && tool !== "PowerShell") return command;
  return blankSpans(command, inertSpans(command, "Bash", openHead), inertSpans(command, "PowerShell", openHead));
}

// ../../scripts/github/lib/decisions.mjs
import { appendFileSync as appendFileSync2, closeSync as closeSync3, existsSync as existsSync2, mkdirSync as mkdirSync3, openSync as openSync3, readFileSync as readFileSync3, readSync as readSync2, readdirSync, renameSync, statSync as statSync3, unlinkSync as unlinkSync3, writeFileSync as writeFileSync2 } from "node:fs";
import { randomUUID as randomUUID2 } from "node:crypto";
import os from "node:os";
import path2 from "node:path";

// ../../scripts/github/lib/file-lock.mjs
import { randomUUID } from "node:crypto";
import { closeSync as closeSync2, openSync as openSync2, readFileSync as readFileSync2, statSync as statSync2, unlinkSync as unlinkSync2, writeSync } from "node:fs";
var MUTEX_STALE_MS = 2e3;
var HELD_CODES = /* @__PURE__ */ new Set(["EEXIST", "EPERM", "EACCES"]);
var sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
var readLock = (lock) => {
  try {
    return readFileSync2(lock, "utf8");
  } catch {
    return null;
  }
};
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}
function staleContent(lock, lockStaleMs) {
  const st = statSync2(lock);
  if (Date.now() - st.mtimeMs <= lockStaleMs) return null;
  if (!st.isFile()) return null;
  const content = readLock(lock);
  if (content === null) return null;
  const pid = Number.parseInt(content.split(" ")[0], 10);
  return pidAlive(pid) ? null : content;
}
function createExclusive(path3, token) {
  const fd = openSync2(path3, "wx");
  try {
    writeSync(fd, token);
  } finally {
    closeSync2(fd);
  }
}
function clearDeadMutex(mutex) {
  const dead = staleContent(mutex, MUTEX_STALE_MS);
  if (dead !== null && readLock(mutex) === dead) unlinkSync2(mutex);
}
function takeOver(lock, lockStaleMs) {
  const mutex = `${lock}.takeover`;
  const token = `${process.pid} ${randomUUID()}`;
  try {
    createExclusive(mutex, token);
  } catch (err) {
    if (err.code === "EEXIST") clearDeadMutex(mutex);
    return false;
  }
  try {
    if (staleContent(lock, lockStaleMs) === null) return false;
    unlinkSync2(lock);
    return true;
  } finally {
    try {
      if (readLock(mutex) === token) unlinkSync2(mutex);
    } catch {
    }
  }
}
function withLock(file, { lockWaitMs = 5e3, lockStaleMs = 3e4 } = {}, fn) {
  const lock = `${file}.lock`;
  const token = `${process.pid} ${randomUUID()}`;
  const began = Date.now();
  let seen = false;
  for (; ; ) {
    try {
      createExclusive(lock, token);
      break;
    } catch (err) {
      if (!HELD_CODES.has(err.code)) throw err;
      seen ||= err.code === "EEXIST";
      let taken = false;
      try {
        taken = staleContent(lock, lockStaleMs) !== null && takeOver(lock, lockStaleMs);
      } catch {
      }
      if (taken) continue;
      if (Date.now() - began >= lockWaitMs) {
        if (!seen && readLock(lock) === null) throw err;
        return { ok: false, reason: "lock", detail: `the lock ${lock} is held by another session` };
      }
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (readLock(lock) === token) unlinkSync2(lock);
    } catch {
    }
  }
}

// ../../scripts/github/lib/stamp-keep-git.mjs
var NULL_FILE = process.platform === "win32" ? "NUL" : "/dev/null";

// ../../scripts/github/lib/stamp-keep.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
var HERE = path.dirname(fileURLToPath(import.meta.url));
var SCRIPT_ROOT = path.resolve(HERE, "..", "..", "..");
var STAMP_MAX_AGE_MS = 24 * 3600 * 1e3;
var FUTURE_SLACK_MS = 5 * 60 * 1e3;
var require2 = createRequire(import.meta.url);

// ../../scripts/github/lib/decisions.mjs
var DECISIONS_ENV = "CCV3_DECISIONS_FILE";
var STEPS = Object.freeze(["ship", "open-pr", "review", "land", "paid-round", "cli-skip", "ready", "t3-brief"]);
var REPO = "Rev4nchist/Continuous-Claude-v3";
var MAX_AGE_MS = 7 * 24 * 3600 * 1e3;
var MISS_TTL_MS = 60 * 60 * 1e3;
var accountHome = () => {
  try {
    return os.userInfo().homedir || os.homedir();
  } catch {
    return os.homedir();
  }
};
var decisionsPath = (env = process.env) => {
  if (env[DECISIONS_ENV]) return env[DECISIONS_ENV];
  if (env.VITEST) throw new Error(`decisions store: ${DECISIONS_ENV} is not set in a vitest run. Refusing to use the live store file.`);
  return path2.join(accountHome(), ".claude", "state", "ccv3-mods", "decisions.json");
};
var PLAIN_OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
var repoSpelling = (repo) => {
  if (repo === null || repo === "") return REPO;
  if (typeof repo !== "string") return repo;
  if (repo.toLowerCase() === REPO.toLowerCase()) return REPO;
  return PLAIN_OWNER_NAME.test(repo) ? repo.toLowerCase() : repo;
};
var decisionKey = ({ repo = REPO, pr, branch }) => {
  const r = repoSpelling(repo);
  return pr !== void 0 && pr !== null ? `${r}#${pr}` : `${r}@${branch}`;
};
var LOG_MAX_BYTES = 5 * 1024 * 1024;
var empty = () => ({ version: 1, offers: {}, decisions: {}, misses: {} });
var idOf = ({ step, key, head }) => `${step}
${key}
${String(head).toLowerCase()}`;
var isText = (v) => typeof v === "string" && v !== "";
var isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var READ_TRIES = 3;
var READ_WAIT_MS = 40;
var sleepSync2 = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function readText(file) {
  for (let n = 1; ; n += 1) {
    try {
      return readFileSync3(file, "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      if (n >= READ_TRIES) throw err;
    }
    sleepSync2(READ_WAIT_MS * n);
  }
}
function readStoreStrict(file) {
  let text;
  try {
    text = readText(file);
  } catch {
    return { unreadable: "read" };
  }
  if (text === null) return { store: empty() };
  try {
    const s = JSON.parse(text);
    const store = isPlain(s) ? { ...empty(), ...s } : null;
    return store && [store.offers, store.decisions, store.misses].every(isPlain) ? { store } : { unreadable: "text" };
  } catch {
    return { unreadable: "text" };
  }
}
var readStore = (file) => readStoreStrict(file).store ?? empty();
function writeStore(file, store) {
  const tmp = `${file}.${process.pid}.${randomUUID2()}.tmp`;
  const text = `${JSON.stringify(store, null, 2)}
`;
  writeFileSync2(tmp, text);
  try {
    renameSync(tmp, file);
  } catch {
    try {
      unlinkSync3(tmp);
    } catch {
    }
    writeFileSync2(file, text);
  }
}
function prune(store, now) {
  for (const group of [store.offers, store.decisions, store.misses]) {
    for (const [id, row] of Object.entries(group)) {
      if (!(now - Date.parse(row?.at) <= MAX_AGE_MS)) delete group[id];
    }
  }
  if (isPlain(store.carries)) {
    for (const [id, row] of Object.entries(store.carries)) {
      if (!(now - Date.parse(row?.carriedAt) <= 24 * 3600 * 1e3)) delete store.carries[id];
    }
    if (Object.keys(store.carries).length === 0) delete store.carries;
  }
}
var refusedStore = (file, why) => ({
  ok: false,
  reason: "unreadable-store",
  detail: why === "read" ? `the decision store ${file} could not be read (${READ_TRIES} tries), so nothing was written: another program may hold it, try again in a moment. When it stays so, the seat or Dave decides` : `the decision store ${file} exists but cannot be read or parsed: repair the file or move it aside; the seat or Dave decides`
});
function update(fn, { strict = false, lockWaitMs = null } = {}) {
  const file = decisionsPath();
  mkdirSync3(path2.dirname(file), { recursive: true });
  const locked = withLock(file, lockWaitMs ? { lockWaitMs } : {}, () => {
    const read = readStoreStrict(file);
    if (read.unreadable === "read" || read.unreadable && strict) return refusedStore(file, read.unreadable);
    const store = read.store ?? empty();
    prune(store, Date.now());
    const out = fn(store);
    writeStore(file, store);
    return out;
  });
  return locked;
}
function decisionRead({ step, key, head }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return null;
  const d = readStore(decisionsPath()).decisions[idOf({ step, key, head })];
  return d && typeof d.label === "string" ? { label: d.label, at: d.at } : null;
}
var stampedRow = (d) => ({ label: d.label, at: d.at, tapAt: isText(d.tapAt) ? d.tapAt : null, entry: isText(d.entry) ? d.entry : null });
function capCentsOfLabel(label) {
  const m = /up to \$(\d+(?:\.\d{1,2})?)/.exec(String(label ?? ""));
  const cents = m ? Math.round(Number(m[1]) * 100) : 0;
  return cents > 0 ? cents : null;
}
function decisionUse({ step, key, head, label, at, check, returnRow = false, paidRound = false, landRow = false, keepOfferOnMiss = false }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return { ok: false, reason: "no-decision" };
  return update((store) => {
    const id = idOf({ step, key, head });
    if (typeof label === "string" && store.decisions[id] && store.decisions[id].label !== label) return { ok: false, reason: "label-changed" };
    if (typeof at === "string" && store.decisions[id] && store.decisions[id].at !== at) return { ok: false, reason: "tap-changed" };
    if (typeof check === "function" && store.decisions[id] && check(store.decisions[id]) !== true) return { ok: false, reason: "slot-changed" };
    const row = store.decisions[id];
    if (!row && keepOfferOnMiss === true) return { ok: false, reason: "no-decision" };
    delete store.decisions[id];
    delete store.offers[id];
    delete store.misses[id];
    if (!row) return { ok: false, reason: "no-decision" };
    const paid = paidRound === true ? paidRowFrom(store, { key, head, row }) : null;
    const land = landRow === true ? landRowFrom(store, { key, head, row }) : null;
    if (step === "review" && landRow !== true) {
      const landId = idOf({ step: "land", key, head });
      if (store.decisions[landId]?.label === LAND_PICK_LABEL) delete store.decisions[landId];
    }
    return { ok: true, ...returnRow === true ? { row: stampedRow(row) } : {}, ...paid ? { paid } : {}, ...land ? { land } : {} };
  });
}
var LAND_PICK_LABEL = "Land when READY (from the review pick)";
function landRowFrom(store, { key, head, row }) {
  const stamp = stampedRow(row);
  if (!isText(stamp.tapAt) || !isText(stamp.entry)) return { ok: false, reason: "no-stamp: the tap has no tap time or entry point" };
  const landId = idOf({ step: "land", key, head });
  const older = store.decisions[landId];
  if (older && older.label !== LAND_PICK_LABEL && /^Land (?:now|when READY)\b/.test(String(older.label))) return { ok: true, kept: true };
  if (older && older.label !== LAND_PICK_LABEL) {
    const olderMs = Date.parse(older.tapAt ?? older.at);
    const pickMs = Date.parse(stamp.tapAt);
    if (!(pickMs > olderMs)) return { ok: false, reason: "refused-later: a Land refusal at this head is newer than the pick tap" };
  }
  store.decisions[landId] = { label: LAND_PICK_LABEL, at: (/* @__PURE__ */ new Date()).toISOString(), tapAt: stamp.tapAt, entry: stamp.entry, tree: null, nonce: null };
  return { ok: true };
}
function paidRowFrom(store, { key, head, row }) {
  const stamp = stampedRow(row);
  if (capCentsOfLabel(stamp.label) === null) return { ok: false, reason: "no-price: the tapped label names no price" };
  if (!isText(stamp.tapAt) || !isText(stamp.entry)) return { ok: false, reason: "no-stamp: the tap has no tap time or entry point" };
  store.decisions[idOf({ step: "paid-round", key, head })] = { label: stamp.label, at: (/* @__PURE__ */ new Date()).toISOString(), tapAt: stamp.tapAt, entry: stamp.entry, tree: null, nonce: null };
  return { ok: true };
}
var CARRY_STEPS = Object.freeze(["review", "land"]);
var CARRY_MAX_AGE_MS = 24 * 3600 * 1e3;

// src/shared/decisions-store.ts
var decisionRead2 = decisionRead;
var decisionUse2 = decisionUse;
var decisionKey2 = decisionKey;
var decisionsPath2 = decisionsPath;

// src/shared/cli-skip-reserve.ts
import { basename as basename2, dirname as dirname3, join as join5 } from "path";
import { readdirSync as readdirSync2, readFileSync as readFileSync4, renameSync as renameSync2, rmSync, writeFileSync as writeFileSync3 } from "fs";
import { createHash } from "crypto";
var RESERVE_TTL_MS = 10 * 6e4;
var LOCK_WAIT_MS = 1500;
var reservePath = (env = process.env) => join5(dirname3(decisionsPath2(env)), "cli-skip-reservations.json");
var idOf2 = (t) => `${t.step}
${t.key}
${t.head.toLowerCase()}`;
function readRows(file) {
  let text;
  try {
    text = readFileSync4(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
  const parsed = JSON.parse(text);
  const rows = parsed?.rows;
  if (typeof rows !== "object" || rows === null || Array.isArray(rows)) throw new Error("reservation file is corrupt");
  return rows;
}
function writeRows(file, rows) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync3(tmp, JSON.stringify({ rows }), { mode: 384 });
  renameSync2(tmp, file);
}
var notePrefix = (file) => `${basename2(file)}.settle-`;
function writeNote(file, note) {
  const path3 = join5(dirname3(file), `${notePrefix(file)}${createHash("sha256").update(note.toolUseId).digest("hex").slice(0, 32)}`);
  const tmp = `${path3}.${process.pid}.tmp`;
  writeFileSync3(tmp, JSON.stringify(note), { mode: 384 });
  renameSync2(tmp, path3);
}
var BadNote = class extends Error {
  constructor(note) {
    super("unreadable settle note");
    this.note = note;
  }
  note;
};
function applyNotes(file, rows) {
  const dir = dirname3(file);
  const found = readdirSync2(dir).filter((n) => n.startsWith(notePrefix(file)) && !n.endsWith(".tmp")).map((n) => join5(dir, n));
  for (const path3 of found) {
    try {
      const note = JSON.parse(readFileSync4(path3, "utf8"));
      const row = rows[note.toolUseId];
      if (!row) continue;
      if (note.outcome === "drop") delete rows[note.toolUseId];
      else rows[note.toolUseId] = { ...row, owed: true };
    } catch {
      throw new BadNote(path3);
    }
  }
  return found;
}
var useTap = (r) => decisionUse2({ step: r.step, key: r.key, head: r.head, ...r.label ? { label: r.label } : {} }).ok === true;
function decisionReserve(a) {
  const file = reservePath(a.env);
  try {
    const out = withLock(file, { lockWaitMs: LOCK_WAIT_MS }, () => {
      const rows = readRows(file);
      const notes = applyNotes(file, rows);
      if (notes.length > 0) {
        writeRows(file, rows);
        for (const note of notes) rmSync(note, { force: true });
      }
      if (decisionRead2({ step: a.step, key: a.key, head: a.head }) === null) return { ok: false, reason: "no-decision" };
      const same = Object.entries(rows).filter(([, r]) => idOf2(r) === idOf2(a));
      const owed = same.find(([, r]) => r.owed);
      if (owed) {
        if (useTap(owed[1])) {
          delete rows[owed[0]];
          writeRows(file, rows);
        }
        return { ok: false, reason: "no-decision" };
      }
      for (const [id, r] of same) {
        if (r.toolUseId === a.toolUseId) continue;
        if (a.voidIf?.(r.toolUseId) ?? false) delete rows[id];
        else if (a.now - r.at < RESERVE_TTL_MS) return { ok: false, reason: "reserved" };
      }
      rows[a.toolUseId] = { toolUseId: a.toolUseId, at: a.now, step: a.step, key: a.key, head: a.head, ...a.label ? { label: a.label } : {} };
      writeRows(file, rows);
      return { ok: true };
    });
    return out.ok === true ? { ok: true } : { ok: false, reason: out.reason ?? "lock" };
  } catch (err) {
    return err instanceof BadNote ? { ok: false, reason: "note", note: err.note } : { ok: false, reason: "store" };
  }
}
function decisionSettle(a) {
  const file = reservePath();
  const own = (rows) => Object.entries(rows).find(([, r]) => r.toolUseId === a.toolUseId);
  try {
    const out = withLock(file, { lockWaitMs: LOCK_WAIT_MS }, () => {
      const rows = readRows(file);
      const hit = own(rows);
      if (!hit) return { ok: false, reason: "no-reservation" };
      const [id, row] = hit;
      if (a.outcome === "spend" && !useTap(row) && decisionRead2(row) !== null) {
        rows[id] = { ...row, owed: true };
        writeRows(file, rows);
        return { ok: false, reason: "owed" };
      }
      delete rows[id];
      writeRows(file, rows);
      return { ok: true };
    });
    if (out.reason === "lock") {
      const hit = own(readRows(file));
      if (hit) {
        const [, row] = hit;
        const owed = a.outcome === "spend" && !useTap(row) && decisionRead2(row) !== null;
        writeNote(file, { toolUseId: a.toolUseId, outcome: owed ? "owed" : "drop" });
        return owed ? { ok: false, reason: "owed" } : { ok: true };
      }
    }
    return out.ok === true ? { ok: true } : { ok: false, reason: out.reason ?? "lock" };
  } catch {
    return { ok: false, reason: "store" };
  }
}

// src/pre-pr-gate.ts
import { homedir as homedir4 } from "os";

// src/shared/open-pr-label.ts
var OPEN_PR_LABEL = /^Open draft PR(?: \(Recommended\))?$/;

// src/shared/create-reader.ts
var FORK_OWNER = "Rev4nchist";
var PLAIN_FORM = "gh api repos/<owner>/<repo>/pulls -X POST -f head=<branch> -f base=main -f title=<title> -F draft=true -F body=@<file>";
var FIELD_ORDER = ["command", "shell", "repo", "head", "body"];
function shellOf(tool) {
  if (tool === "PowerShell") return "powershell";
  if (/desktop-commander/i.test(tool)) return "cmd";
  return "bash";
}
function createRefusal(reads) {
  const use = `Run it alone, as one plain command (only \`cd <dir> &&\` may come first): ${PLAIN_FORM}`;
  const bad = reads.find((r) => r.verdict === "unread");
  if (bad !== void 0 && bad.verdict === "unread") return `could not read the create's ${bad.field}: ${bad.cause}. ${use}`;
  if (reads.length > 1) return `this is more than one create in one command, so one tap and one stamp cannot be tied to it. ${use}`;
  if (reads.length === 0) return `could not read the create's command: the reader found no plain gh create in this text. ${use}`;
  return null;
}
var Unread = class {
  constructor(field, cause) {
    this.field = field;
    this.cause = cause;
  }
  field;
  cause;
};
var unread = (field, cause) => ({ verdict: "unread", field, cause });
var BARE_OK = /^[A-Za-z0-9 \t\-_./=:@{},+]$/;
var QUOTED_OK = /^[\x20-\x7E\n]$/;
var squash = (s) => s.replace(/["'`]/g, "");
function splitSegments(text, shell) {
  const out = [];
  let q = "";
  let cur = "";
  let sub2 = false;
  let lone = false;
  let before = "";
  const push = (after) => {
    out.push({ text: cur, before, after, sub: sub2, lone });
    cur = "";
    sub2 = false;
    lone = false;
    before = after;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      cur += ch;
      if (ch === q) q = "";
      continue;
    }
    if (ch === "'" && shell !== "cmd") {
      q = ch;
      cur += ch;
      continue;
    }
    if (ch === '"') {
      q = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" && shell !== "cmd" || ch === "\n") {
      push(ch === ";" ? ";" : "\n");
      continue;
    }
    if (ch === "&" && text[i + 1] === "&") {
      push("&&");
      i++;
      continue;
    }
    if (ch === "|" && text[i + 1] === "|") {
      push("||");
      i++;
      continue;
    }
    if (ch === "|") {
      push("|");
      continue;
    }
    if (ch === "&") {
      if (text[i - 1] === ">" && /\d/.test(text[i + 1] ?? "")) {
        cur += ch;
        continue;
      }
      if (shell === "cmd") {
        push("&");
        continue;
      }
      lone = true;
      cur += ch;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "`" || ch === "{" && text[i - 1] === "$") sub2 = true;
    cur += ch;
  }
  push("");
  return out.filter((s) => s.text.trim() !== "" || s.before !== "");
}
function tokenize(seg, shell) {
  const text = seg.replace(/(^|\s)2>&1(?=\s|$)/g, "$1").replace(/\s\d?>>?\s*[^\s"'<>|&;]+\s*$/, "");
  const words = [];
  let pieces = [];
  let bare = "";
  const flushBare = () => {
    if (bare !== "") {
      pieces.push({ kind: "bare", text: bare });
      bare = "";
    }
  };
  const endWord = () => {
    flushBare();
    const open = pieces.filter((p) => p.kind === "bare").map((p) => p.text).join("");
    if (shell !== "powershell" && open.includes("{") && /,|\.\./.test(open)) throw new Unread("command", "bash expands a brace list into more words");
    if (pieces.length === 0) return;
    const quoted = pieces.filter((p) => p.kind !== "bare").length;
    const valueQuote = pieces.length === 2 && pieces[0].kind === "bare" && pieces[0].text.endsWith("=") && pieces[1].kind !== "bare";
    words.push({ text: pieces.map((p) => p.text).join(""), pieces, glued: pieces.length > 1 && !valueQuote && quoted > 0, subst: pieces.some((p) => p.kind === "double" && /\$(?!\d)/.test(p.text)), pos: pieces.some((p) => p.kind === "double" && /\$\d/.test(p.text)) });
    pieces = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === " " || ch === "	") {
      endWord();
      continue;
    }
    if (ch === "'" || ch === '"') {
      flushBare();
      const end = text.indexOf(ch, i + 1);
      if (end < 0) throw new Unread("command", "a quote in the command is not closed");
      const inner = text.slice(i + 1, end);
      for (const c of inner) {
        if (!QUOTED_OK.test(c)) throw new Unread("command", "the command holds a character the reader does not model inside quotes");
        if (ch === '"' && (c === "`" || c === "\\" && shell === "bash")) throw new Unread("command", "the command holds a backtick or an escape inside double quotes");
      }
      pieces.push({ kind: ch === "'" ? "single" : "double", text: inner });
      i = end;
      continue;
    }
    if (ch === "\\" && shell === "powershell") {
      bare += ch;
      continue;
    }
    if (!BARE_OK.test(ch)) throw new Unread("command", `the command holds a character the reader does not model (${JSON.stringify(ch)})`);
    if (shell !== "bash" && (ch === "," || ch === "@" && bare === "" && pieces.length === 0)) throw new Unread("command", "PowerShell splits a bare comma and splats a word that starts with an at sign");
    bare += ch;
  }
  endWord();
  return words;
}
var newDraft = () => ({ heads: [], headBad: null, bodyFiles: [], bodyOther: null, base: "", draft: false, repo: "", problems: [] });
function takeHead(d, value, word) {
  if (word !== null && (word.subst || word.pos)) {
    d.headBad = d.headBad ?? "the head holds a variable the hook cannot expand";
    return;
  }
  if (/\{branch\}|\{[a-z]+\}/i.test(value)) {
    d.headBad = d.headBad ?? "the head is a {placeholder} that gh fills in";
    return;
  }
  if (value === "" || value.startsWith("@")) {
    d.headBad = d.headBad ?? "the head is empty or comes from a file";
    return;
  }
  d.heads.push(value);
}
function parseApi(words, shell, d) {
  let endpoint = "";
  let method = "";
  let hasField = false;
  let sawInput = false;
  let methods = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const t = w.text;
    const next = words[i + 1];
    if (/^(?:-X|--method(?:=|$))/.test(t) && (++methods > 1 || t.startsWith("-X="))) d.problems.push(new Unread("command", "the api method is written twice or with an equals sign"));
    const field = (kv, word, typed) => {
      hasField = true;
      const eq = kv.indexOf("=");
      if (eq < 0) {
        d.problems.push(new Unread("command", "an api field with no key=value"));
        return;
      }
      const k = kv.slice(0, eq);
      const v = kv.slice(eq + 1);
      if (k.includes("$")) {
        d.headBad = d.headBad ?? "an api field name holds a variable";
        return;
      }
      if (k === "head") takeHead(d, v, word);
      else if (k === "body") {
        if (typed && v === "@-") d.bodyOther = d.bodyOther ?? "the body comes from stdin, not a file the stamp checked";
        else if (typed && v.startsWith("@") && v.length > 1 && word?.subst !== true && word?.pos !== true) d.bodyFiles.push(v.slice(1));
        else d.bodyOther = d.bodyOther ?? (v.startsWith("@") && !typed ? "a raw -f body is literal text: gh reads a body file only through -F" : "the body is inline text, not a file the stamp checked");
      } else if (k === "base") d.base = v;
      else if (k === "title") {
      } else if (k === "draft") d.draft = typed && v === "true";
      else d.problems.push(new Unread("command", `the api call sets a field the reader does not know (${k.slice(0, 40)})`));
    };
    if (t === "--input" || t.startsWith("--input=")) {
      sawInput = true;
      d.headBad = d.headBad ?? "the head and body come from an --input file the reader cannot see";
      if (t === "--input") i++;
      continue;
    }
    if (t === "-f" || t === "-F" || t === "--field" || t === "--raw-field") {
      if (next === void 0) {
        d.problems.push(new Unread("command", `${t} has no value`));
        continue;
      }
      field(next.text, next, t === "-F" || t === "--field");
      i++;
      continue;
    }
    if (/^--(?:field|raw-field)=/.test(t)) {
      field(t.slice(t.indexOf("=") + 1), w, t.startsWith("--field="));
      continue;
    }
    if (/^-[fF][^=\s-]/.test(t)) {
      if (shell === "powershell" && t.includes(".")) {
        d.headBad = d.headBad ?? "PowerShell splits a short flag value at a dot";
        continue;
      }
      field(t.slice(2), w, t[1] === "F");
      continue;
    }
    if (t === "--hostname" || t.startsWith("--hostname=")) {
      d.problems.push(new Unread("repo", "the api call names a --hostname, so the repo is not the github.com one the path names"));
      if (t === "--hostname") i++;
      continue;
    }
    if (t === "-X" || t === "--method") {
      if (next === void 0) {
        d.problems.push(new Unread("command", `${t} has no value`));
        continue;
      }
      method = next.text.toUpperCase();
      i++;
      continue;
    }
    if (/^--method=/.test(t)) {
      method = t.slice(9).toUpperCase();
      continue;
    }
    if (/^-X./.test(t)) {
      method = t.slice(2).toUpperCase();
      continue;
    }
    if (t === "-H" || t === "--header" || t === "-q" || t === "--jq" || t === "-t" || t === "--template" || t === "--cache" || t === "-p" || t === "--preview") {
      if (next === void 0) {
        d.problems.push(new Unread("command", `${t} has no value`));
        continue;
      }
      i++;
      continue;
    }
    if (/^--(?:header|jq|template|cache|preview)=/.test(t) || ["--paginate", "--slurp", "--silent", "--verbose", "-i", "--include"].includes(t)) continue;
    if (!t.startsWith("-") && endpoint === "") {
      if (w.subst || w.pos) d.problems.push(new Unread("repo", "the api path holds a variable or a positional parameter"));
      endpoint = t;
      continue;
    }
    d.problems.push(new Unread("command", `a word the reader does not know on the api call (${t})`));
  }
  const m = /^\/?repos\/([^/]+)\/([^/]+)\/pulls$/.exec(endpoint);
  const placeholder = /\{owner\}|\{repo\}/.test(endpoint);
  const isPulls = m !== null || placeholder && /\/pulls$/.test(endpoint);
  const post = method === "POST" || method === "" && (hasField || sawInput);
  if (placeholder && post) d.problems.push(new Unread("repo", "the repo in the api path is a {placeholder} that gh fills from its default repo"));
  return { isCreate: isPulls && post, repoFromUrl: m !== null ? `${m[1]}/${m[2]}` : "" };
}
function bodyProblem(path3, shell) {
  if (/:/.test(path3.replace(/^[A-Za-z]:(?=[\\/])/, ""))) return "the body path holds a colon that is not a drive letter";
  if (shell === "bash" && process.platform === "win32" && /^[\\/]/.test(path3) && !/^\/[A-Za-z]\//.test(path3)) return "Git Bash rewrites a body path that starts with a slash before gh sees it";
  return null;
}
function firstProblem(list) {
  for (const f of FIELD_ORDER) {
    const hit = list.find((p) => p.field === f);
    if (hit) return hit;
  }
  return null;
}
var PR_CREATE = /(?:^|[^\w.-])gh(?:\.exe)?(?:\s+-\S*(?:\s+(?!pr\b)[^-\s]\S*)?)*\s+pr(?:\s+-\S*(?:\s+(?!(?:create|new)\b)[^-\s]\S*)?)*\s+(?:create|new)(?![\w-])/i;
var GH_API2 = /(?:^|[^\w.-])gh(?:\.exe)?(?:\s+\S+)?\s+api(?![\w-])/i;
var GH_API_ANY = /(?:^|[^\w.-])gh(?:\.exe)?\s[^;&|\n]{0,200}?\bapi(?![\w-])/i;
var PULLS = /repos\/[^\s/]+\/[^\s/]+\/pulls(?![\w-]|\/[^\s/?#])/i;
var METHOD = /(?:^|\s)(?:-[A-Za-z]*X|--method)[ \t=]*(\S*)/g;
var FIELD = /(?:^|\s)(?:-[A-Za-z]*[fF]|--field|--raw-field|--input)/;
var EXPANDS = /(?:^|\s)[$@][A-Za-z_{]/;
var REDIRECT_TEXT = /(^|\s)(?:\d|\*|&)?(?:>>?|<{1,3})(?!\()[ \t]*(?:"[^"]*"|'[^']*'|[^\s<>|&;"'])*/g;
var REDIRECT = /^(?:\d|\*|&)?(?:>>?|<{1,3})(?!\()/;
var REDIRECT_ALONE = /^(?:\d|\*|&)?(?:>>?|<{1,3})$/;
var ALIAS = /(?:^|[^\w.-])gh(?:\.exe)?\s+alias\s+(?:set|import)(?![\w-])/i;
function withoutRedirects(raw) {
  if (/\\["']|`["']/.test(raw) || (raw.match(/"[^"]*"|'[^']*'/g) ?? []).some((quoted) => /[<>]/.test(quoted))) return raw;
  return raw.replace(REDIRECT_TEXT, "$1");
}
function writes(segment, words) {
  const methods = [...segment.matchAll(METHOD)].map((m) => m[1].toUpperCase());
  if (methods.length > 0) return methods.length > 1 || methods[0] !== "GET";
  return FIELD.test(segment) || EXPANDS.test(words);
}
function looseWords(seg) {
  const out = [];
  let q = "";
  let plain = "";
  let raw = "";
  let active = false;
  let lit = "";
  let last = -1;
  let started = false;
  const mark = () => {
    if (!active) {
      active = true;
      lit = plain;
    }
    last = plain.length;
  };
  const end = () => {
    if (started) out.push({ plain, active, lit: active ? lit : plain, raw, last });
    plain = "";
    raw = "";
    active = false;
    lit = "";
    last = -1;
    started = false;
  };
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (q === "'") {
      raw += ch;
      if (ch === "'") q = "";
      else plain += ch;
      continue;
    }
    if (q === '"') {
      raw += ch;
      if (ch === '"') q = "";
      else {
        if (ch === "$" || ch === "`") mark();
        plain += ch;
      }
      continue;
    }
    if (ch === " " || ch === "	" || ch === "\r" || ch === "\n") {
      end();
      continue;
    }
    started = true;
    raw += ch;
    if (ch === "'" || ch === '"') {
      q = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < seg.length && seg[i + 1] !== "\n") {
      i++;
      raw += seg[i];
      plain += seg[i];
      continue;
    }
    if ("$`{(?*[%".includes(ch) || ch === "@" && plain === "" && raw.length === 1) mark();
    plain += ch;
  }
  end();
  return out;
}
var GH_PROGRAM = /(?:^|[\\/])gh(?:\.exe)?$/i;
var COMMAND_PREFIX = /^(?:[A-Za-z_]\w*=.*|&|\.|call|env|command|exec|sudo|time|nohup)$/i;
var API_VALUE_FLAGS = /* @__PURE__ */ new Set(["-H", "--header", "--hostname", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview"]);
var API_FIELD_FLAGS = /* @__PURE__ */ new Set(["-f", "-F", "--field", "--raw-field"]);
var QUERY_FILE = /^(?:-[A-Za-z]*[Ff]=?|--field=|--raw-field=)?query=@/;
function endpointKind(path3) {
  const bare = path3.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "").split(/[?#]/)[0];
  const segs = bare.split("/").filter((s) => s !== "" && s !== ".");
  if (segs.includes("..")) return "unknown";
  const head = (segs[0] ?? "").toLowerCase();
  if (head === "graphql") return "graphql";
  const at = head === "repos" ? 3 : head === "repositories" ? 2 : -1;
  if (at < 0) return head === "" ? "unknown" : "other";
  if ((segs[at] ?? "").toLowerCase() === "pulls") return segs.length === at + 1 ? "create" : "other";
  return "other";
}
function otherCallBeforeExpansion(w) {
  const cut = w.plain.replace(/\$\{[^}]*\}|\$\([^)]*\)|\$[?#]/g, (x) => "$".repeat(x.length)).search(/[?#]/);
  const path3 = cut < 0 ? w.plain : w.plain.slice(0, cut);
  if (/(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(path3)) return false;
  const segStart = path3.lastIndexOf("/") + 1;
  const tail = path3.slice(segStart);
  if (tail !== "" && w.last < segStart && !/^pulls$/i.test(tail) && /^\/?(?:repos|repositories)\//i.test(path3.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, ""))) return true;
  const m = /^\/?repos\/[\w.-]+\/[\w.-]+\/([\w.-]+)\/(.*)$/s.exec(w.lit);
  if (m === null || w.lit.length === w.plain.length) return false;
  if (m[1].toLowerCase() !== "pulls") return true;
  return /\/[A-Za-z]/.test(path3.slice(w.lit.length));
}
function dropRedirects(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    if (!REDIRECT.test(words[i].raw)) out.push(words[i]);
    else if (REDIRECT_ALONE.test(words[i].raw)) i++;
  }
  return out;
}
function apiMayCreate(after) {
  const rest = dropRedirects(after);
  const methods = [];
  let fields = false;
  let endpoint = null;
  let flagsActive = false;
  for (let j = 0; j < rest.length; j++) {
    const w = rest[j];
    const p = w.plain;
    if (p === "-X" || p === "--method") {
      if (rest[j + 1]) {
        methods.push(rest[j + 1].plain.toUpperCase());
        if (rest[j + 1].active) flagsActive = true;
        j++;
      }
      continue;
    }
    if (/^-X./.test(p)) {
      methods.push(p.slice(2).toUpperCase());
      continue;
    }
    if (/^--method=/i.test(p)) {
      methods.push(p.slice(9).toUpperCase());
      continue;
    }
    if (API_FIELD_FLAGS.has(p)) {
      fields = true;
      j++;
      continue;
    }
    if (/^(?:-[fF]|--field=|--raw-field=)./.test(p)) {
      fields = true;
      continue;
    }
    if (p === "--input" || p.startsWith("--input=")) {
      fields = true;
      if (p === "--input") j++;
      continue;
    }
    if (API_VALUE_FLAGS.has(p)) {
      j++;
      continue;
    }
    if (!p.startsWith("-") || w.active) {
      if (endpoint === null && !p.startsWith("-")) {
        endpoint = w;
        continue;
      }
      if (w.active) flagsActive = true;
    }
  }
  const nonGet = methods.some((m) => m !== "GET");
  const canWrite = nonGet || methods.length === 0 && fields || flagsActive;
  if (endpoint === null) return canWrite;
  if (endpoint.active) return canWrite && !otherCallBeforeExpansion(endpoint);
  const kind = endpointKind(endpoint.plain);
  if (kind === "graphql") {
    return rest.some((w) => w.active || QUERY_FILE.test(w.plain) || w.plain === "--input" || w.plain.startsWith("--input="));
  }
  return canWrite && (kind === "create" || kind === "unknown");
}
var MAX_API_WORDS = 400;
function ghCallMayOpen(words, from) {
  let at = from;
  const free = [];
  while (at < words.length && free.length < 2 && at < from + 16) {
    const a = words[at];
    if (a.plain === "-R" || a.plain === "--repo") {
      at += 2;
      continue;
    }
    if (a.plain.startsWith("-") && !a.active) {
      at++;
      continue;
    }
    free.push(at);
    at++;
  }
  if (words[free[0]]?.active) return true;
  const sub2 = (words[free[0]]?.plain ?? "").toLowerCase();
  if (sub2 === "api") {
    if (words.length - free[0] > MAX_API_WORDS) return true;
    return apiMayCreate(words.slice(free[0] + 1));
  }
  if (sub2 === "pr") return words[free[1]]?.active === true || /^(?:create|new)$/i.test(words[free[1]]?.plain ?? "");
  return false;
}
function segmentMayOpen(seg) {
  const words = looseWords(seg);
  let prefixOnly = true;
  for (let g = 0; g < words.length; g++) {
    const w = words[g];
    const program = GH_PROGRAM.test(w.plain);
    const viaVariable = prefixOnly && w.active && /^[$&]/.test(w.raw) && /^(?:api|pr)$/i.test(words[g + 1]?.plain ?? "");
    if ((program || viaVariable) && ghCallMayOpen(words, g + 1)) return true;
    prefixOnly = prefixOnly && COMMAND_PREFIX.test(w.plain);
  }
  return false;
}
var WRAPPER = /(?:^|[^\w.-])(?:bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?(?:\s[^|;&]*?)?\s(?:-c|-Command|\/c)(?![\w-])/i;
var NO_CREATE_CALL = String.raw`gh(?:\.exe)?(?:[ \t]+(?:-R|--repo)[ \t]+[\w./:-]+)?[ \t]+pr[ \t]+(?:checkout|checks|close|comment|diff|edit|list|merge|ready|reopen|review|status|view)(?![\w-])(?:[ \t]+[\w./:=,-]+)*`;
var WRAPPED_NO_CREATE = new RegExp(String.raw`^\s*(?:bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?(?:[ \t]+-[A-Za-z]+)*[ \t]+(?:-c|-Command|/c)[ \t]+(["'])[ \t]*${NO_CREATE_CALL}(?:[ \t]*(?:;|&&)[ \t]*${NO_CREATE_CALL})*[ \t]*\1(?:[ \t]+2>&1)?\s*$`, "i");
function mayOpenPr(command) {
  try {
    const raw = String(command ?? "");
    for (const joined of /* @__PURE__ */ new Set([raw.replace(/[\\`^]\r?\n/g, " "), raw.replace(/[\\`^]\r?\n/g, "")])) {
      const plain = squash(joined);
      const views = [.../* @__PURE__ */ new Set([plain, plain.replace(/[\\`^]/g, "")])];
      if (views.some((v) => /createPullRequest/i.test(v) && GH_API_ANY.test(v))) return true;
      for (const shell of ["bash", "cmd"]) {
        for (const seg of splitSegments(joined, shell)) {
          if (segmentMayOpen(seg.text)) return true;
          const text = squash(seg.text);
          const words = squash(withoutRedirects(seg.text));
          for (const [v, bare] of [[text, words], [text.replace(/[\\`^]/g, ""), words.replace(/[\\`^]/g, "")]]) {
            if (PR_CREATE.test(v) || ALIAS.test(v)) return true;
            if (PULLS.test(v) && (GH_API2.test(v) || GH_API_ANY.test(v)) && writes(v, bare)) return true;
            if (WRAPPER.test(v) && /(?:^|[^\w.-])gh(?:\.exe)?(?![\w-])/i.test(v) && /(?:^|[\s(])(?:api|pr)(?![\w-])/i.test(v) && (/[\r\n]/.test(raw) || !WRAPPED_NO_CREATE.test(seg.text))) return true;
          }
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}
var OVERRIDE = /^(?:SKIP_PRE_PR_GATE=1\s+|\$[Ee][Nn][Vv]:SKIP_PRE_PR_GATE\s*=\s*(['"]?)1\1\s*;\s*)/;
var CD = /^cd[ \t]+(?:"[^"$`]*"|'[^']*'|[^\s;&|<>()$`"']+)[ \t]*&&[ \t]*/;
var REDIRECT_END = /\s\d?>>?\s*[^\s"'<>|&;]+\s*$/;
function accept(command, shell) {
  let text = String(command ?? "").trim().replace(OVERRIDE, "").replace(CD, "").replace(/[ \t]+2>&1$/, "");
  if (/[\r\n`]/.test(text)) throw new Unread("command", "the command holds a line end or a backtick");
  if (shell === "cmd" && (/['^%]/.test(text) || /\\"/.test(text) || /""/.test(text))) throw new Unread("shell", "cmd.exe reads a quote, ^ or % in another way than this reader");
  if (REDIRECT_END.test(text)) throw new Unread("command", "the command writes to a file");
  const words = tokenize(text, shell);
  if (!/^gh(?:\.exe)?$/.test(words[0]?.text ?? "") || words[0].glued) throw new Unread("command", "something comes before gh, or the create is not the only command");
  if (words.some((w) => w.subst)) throw new Unread("command", "the command holds a variable or a substitution");
  const head = words.slice(1);
  const d = newDraft();
  let urlRepo = "";
  if (head[0]?.text === "api" && !head[0].glued) {
    const r = parseApi(head.slice(1), shell, d);
    if (!r.isCreate) throw new Unread("command", "the api call is not a POST to the plain path repos/<owner>/<repo>/pulls");
    urlRepo = r.repoFromUrl;
  } else throw new Unread("command", "gh pr create is not accepted here (it hangs on this machine and takes too many forms), so use the gh api form");
  if (shell === "powershell" && head.some((w) => w.glued)) d.headBad = d.headBad ?? "PowerShell splits a word where a quote is glued to it";
  const list = [...d.problems];
  if (d.headBad !== null) list.push(new Unread("head", d.headBad));
  if (d.heads.length !== 1) list.push(new Unread("head", d.heads.length === 0 ? "the command names no head" : "the command names the head more than once"));
  let owner = "";
  let headName = d.heads[0] ?? "";
  if (headName.includes(":")) {
    owner = headName.slice(0, headName.indexOf(":"));
    headName = headName.slice(headName.indexOf(":") + 1);
    if (owner.toLowerCase() !== FORK_OWNER.toLowerCase()) list.push(new Unread("head", `the head names the owner ${owner}, and only ${FORK_OWNER} is read`));
  }
  if (d.heads.length === 1 && (headName === "" || headName.includes(":") || headName.startsWith("-"))) list.push(new Unread("head", "the head is not a branch or one owner:branch"));
  const bodyPath = d.bodyFiles.length === 1 ? d.bodyFiles[0] : "";
  if (d.bodyOther !== null) list.push(new Unread("body", d.bodyOther));
  else if (d.bodyFiles.length !== 1) list.push(new Unread("body", d.bodyFiles.length === 0 ? "the command names no body file" : "the command names two body flags"));
  else {
    const bp = bodyProblem(bodyPath, shell);
    if (bp !== null) list.push(new Unread("body", bp));
  }
  const hit = firstProblem(list);
  if (hit !== null) throw hit;
  if (d.base !== "main") throw new Unread("command", "the base is not the literal main, so ask the seat before you open this pull request");
  return { verdict: "read", head: headName, owner, repo: d.repo || urlRepo, base: d.base, draft: d.draft, bodyPath, bodySource: "file", shell };
}
function readCreates(command, tool) {
  if (!mayOpenPr(command)) return [];
  try {
    return [accept(command, shellOf(tool))];
  } catch (e) {
    if (e instanceof Unread) return [unread(e.field, e.cause)];
    return [unread("command", "the reader could not read this command")];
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

// src/shared/guard-deadline.ts
import { writeSync as writeSync2 } from "fs";
import { Script } from "vm";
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
  writeSync2(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: chosen, permissionDecisionReason: lateReason(guard, chosen) } })}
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

// src/pre-pr-gate.ts
var STAMP_REL = ".claude/cache/pre-pr/stamp.json";
var PATHWAY_REL = ".claude/cache/pre-pr/pathway.json";
var CONFIG_REL2 = "review-router.config.json";
var MAX_STAMP_AGE_MS = 24 * 36e5;
var FUTURE_SLACK_MS2 = 5 * 6e4;
var GIT_TIMEOUT_MS = 2e3;
var HOOK_DEADLINE = "HOOK_DEADLINE";
var ALLOWED_SKIP_REASONS = /* @__PURE__ */ new Set(["cli-missing", "cli-cap"]);
var DC = "mcp__plugin_desktop-commander_desktop-commander__";
var COMMAND_TOOLS2 = /* @__PURE__ */ new Set(["Bash", "PowerShell", `${DC}start_process`, `${DC}interact_with_process`]);
var HOOK = "pre-pr-gate";
var RUN = "node scripts/github/pre-pr.mjs --body <file>";
var BODY_UNVERIFIABLE = "the PR body is not a file, so it cannot be matched to the body pre-pr.mjs checked. Pass the body as a file: -F body=@<file> (gh api) or --body-file <file> (gh pr create). An inline body, a body from stdin, --fill and --fill-first are denied";
var CLI_SKIP_LABEL = /^Skip the CLI review for this head(?: \(Recommended\))?$/;
var commandOf = (input) => {
  const c = readShellCommand(input);
  return c.kind === "command" ? c.text : "";
};
var isDesktopCommander = (input) => (input.tool_name || input.tool || "").startsWith(DC);
function headBranchOf(command) {
  const m = /(?:^|\s)(?:-[fF]|--(?:raw-)?field)\s*["']?head=["']?([^\s"';&|]+)/.exec(command) ?? (/\bgh\s+pr\s+create\b/i.test(command) ? /(?:^|\s)(?:--head(?:\s+|=)|-H\s*)["']?([^\s"';&|]+)/.exec(command) : null);
  return m ? m[1].replace(/^[^:\s]+:/, "").replace(/["']+$/, "") : null;
}
function isCcv3Remote(url) {
  const m = /github\.com[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m !== null && m[1].toLowerCase() === CCV3_REPO;
}
var OPENER = String.raw`(?:\{\s*|[(\`!]\s*|(?:then|else|do|if|while|until|elif)\s+|time\s+(?:(?:-p|--)\s+)*)`;
var CMD_POS = String.raw`(?:(?<hard>(?:^|[;&|\r\n]\s*|#>\s*|\b(?:Invoke-Command|icm)\s+(?:-ScriptBlock\s+)?(?=\{))${OPENER}*)|(?<soft>(?:[)(\`]\s*|\{\s*|\b(?:then|else|do)\s+)${OPENER}*))` + String.raw`(?:(?:[A-Za-z_]\w*\+?=[^\s;&|]*|(?:\d*[<>]{1,2}&?|&>>?)[^\s;&|]+)[ \t]+)*(?:\$\w+[ \t]*=[ \t]*)?(?:(?:builtin|command|eval)\s+(?:(?:-p|--)\s+)*)*(?:[\w.]+\\)?\\?`;
var NOISE = String.raw`(?:\\|''|"")*`;
var spell = (word) => NOISE + [...word].join(NOISE) + NOISE;
var CD_NAMES = `${spell("cd")}|Set-Location|sl|${spell("chdir")}|${spell("pushd")}|Push-Location`;
var CD_TARGET = new RegExp(CMD_POS + String.raw`(?:${CD_NAMES})[ \t]+(?:(?:-[PLe@]+|--)[ \t]+)*(?:-(?:LiteralPath|Path|PSPath)(?:[ \t]+|:))?(?<t>(?:"[^"]*"|'[^']*'|\`[^\`]*\`|\\[^;&|\r\n]|[^\s;&|)\`"'\\])+)`, "gi");
var UNKNOWN_CD = new RegExp(CMD_POS + String.raw`(?:(?:${spell("popd")}|Pop-Location)(?=\s|[;&|\r\n]|$)|(?:${CD_NAMES})(?:[ \t]+(?:-[PLe@]+|--|[-+]))*[ \t]*(?=[;&|\r\n]|$))`, "gi");
var NO_FOLDER = /^(?:[-+]|-[PLe@]+|--)$/i;
var JOB_BLOCK = /(?:\bStart-(?:Job|ThreadJob)\b|\bsajb\b|\b(?:pwsh|powershell)(?:\.exe)?\b|-(?:Pa(?:r(?:a(?:l(?:l(?:e(?:l)?)?)?)?)?)?|As(?:J(?:o(?:b)?)?)?)\b|\b(?:Invoke-Command|icm)\b(?!\s+(?:-ScriptBlock\s+)?\{))[^{};&|\r\n]*\{[^}]*$/i;
var REMOTE_AFTER_BLOCK = /^[^;\r\n]*?\}[^;&|\r\n{]*?\s(?:-[A-Za-z]|@\w)/;
function withoutClosed(text, group) {
  let t = text;
  for (; ; ) {
    const next = t.replace(group, "");
    if (next === t) return t;
    t = next;
  }
}
var CLOSED_BRACES = /\{[^{}]*\}/g;
var CLOSED_PARENS = /\([^()]*\)|`[^`]*`/g;
var COMMENT = /(?:^|(?<!\\)\s)#[^\r\n]*/g;
var insideSubshell = (before) => /[(`]/.test(withoutClosed(before.replace(COMMENT, ""), CLOSED_PARENS));
var fromGitBashPath = (p, platform = process.platform) => platform === "win32" ? p.replace(/^\/([A-Za-z])(?:\/|$)/, "$1:/") : p;
var unquote2 = (target, shell) => {
  if (shell === "pwsh") return target.replace(/"([^"]*)"|'([^']*)'/g, (_m, d, s) => d ?? s ?? "").trimEnd();
  return fromGitBashPath(target.replace(/\\([ "'])|["']/g, (_m, esc) => esc ?? ""));
};
var resolveIn = (cwd, target, shell) => {
  const t = unquote2(target, shell);
  return isAbsolute(t) || /^[A-Za-z]:/.test(t) ? t : resolve2(cwd, t);
};
function hasUnexpandedPart(target) {
  const t = target.replace(/^["']|["']$/g, "");
  return /[$`*?[]/.test(t) || /%[^%\s]+%/.test(t) || t.startsWith("~") || /^[(@]/.test(t);
}
var CD_UNEXPANDED = "CD_UNEXPANDED";
var NOT_A_REPO = "NOT_A_REPO";
var DIR_NOT_FOUND = "DIR_NOT_FOUND";
function gatedStart(masked, raw) {
  let found = null;
  let from = 0;
  const cut = (to) => {
    const seg = raw.slice(from, to);
    if (seg.trim() !== "" && (isPrOpenText(seg) || isGated(shapesOf(seg)))) found = from;
  };
  for (const m of masked.matchAll(/[;&|\r\n]+/g)) {
    cut(m.index);
    from = m.index + m[0].length;
  }
  cut(masked.length);
  return found;
}
function cdSteps(masked, raw, end, shell) {
  const pre = masked.slice(0, end);
  return [...pre.matchAll(new RegExp(CD_TARGET.source, "gi"))].flatMap((m) => {
    const at = m.index + m[0].length;
    const target = raw.slice(at - m.groups.t.length, at);
    if (NO_FOLDER.test(target)) return [{ target, andOnly: false, unknown: true }];
    const joiners = pre.slice(at).replace(FD_REDIRECT, " ").match(/&&|\|\||[;&|\r\n]/g) ?? [];
    const before = pre.slice(0, m.index);
    const loose = m.groups.soft !== void 0 || /^\||[(`]/.test(m.groups.hard ?? "") || endsInPipe(before) || insideSubshell(before) || JOB_BLOCK.test(withoutClosed(before, CLOSED_BRACES)) || REMOTE_AFTER_BLOCK.test(masked.slice(at));
    const word = shell === "pwsh" && raw[at] === "`" ? raw.slice(at - m.groups.t.length, at + 1) : target;
    return [{ target: word, andOnly: !loose && joiners.length > 0 && joiners.every((j) => j === "&&") }];
  });
}
var FD_REDIRECT = /\d*[<>]&\d*-?|&>>?/g;
function endsInPipe(before) {
  let t = before.trimEnd();
  for (; ; ) {
    const c = t.replace(/(?:^|\s)#[^\r\n]*$/, "").trimEnd();
    if (c === t) break;
    t = c;
  }
  return t.endsWith("|") || t.endsWith("|&");
}
function planRun(command, cwd, shell, env = {}) {
  const cdpath = shell === "bash" && (/\bCDPATH\b/.test(command) || (env.CDPATH ?? "") !== "");
  const masked = maskQuoted(command, shell === "pwsh" ? "PowerShell" : "Bash");
  const start = gatedStart(masked, command);
  const all = cdSteps(masked, command, start ?? command.length, shell);
  const steps = all.filter((s) => s.unknown !== true);
  const states = [cwd];
  const unexpanded = /* @__PURE__ */ new Map();
  let broken = false;
  for (const s of steps) {
    const t = unquote2(s.target, shell);
    const absolute = isAbsolute(t) || /^[A-Za-z]:/.test(t);
    const viaCdpath = cdpath && !absolute && !/^\.{1,2}(?:[\\/]|$)/.test(t);
    broken = hasUnexpandedPart(s.target) || viaCdpath || broken && !absolute;
    const dir = resolveIn(states[states.length - 1], s.target, shell);
    states.push(dir);
    if (broken) unexpanded.set(dir, t.slice(0, 120));
  }
  const lastLoose = start === null ? steps.length : steps.map((s) => s.andOnly).lastIndexOf(false) + 1;
  const final = states[states.length - 1];
  const unknown = all.some((s) => s.unknown === true) || masked.slice(0, start ?? command.length).match(UNKNOWN_CD) !== null;
  return { dirs: [.../* @__PURE__ */ new Set([...lastLoose > 0 ? states.slice(0, lastLoose + 1) : [], final])], final, states, unexpanded, unknown };
}
function guardUnexpandedCd(deps, plan) {
  if (plan.unexpanded.size === 0) return deps;
  return {
    ...deps,
    git: (d, args) => {
      const target = plan.unexpanded.get(d);
      if (target === void 0) return deps.git(d, args);
      throw Object.assign(new Error(`cannot expand the cd target ${target}`), { code: CD_UNEXPANDED, target });
    }
  };
}
function candidateDirs(command, cwd, shell) {
  const texts = [command, command.replace(/["']/g, "")];
  const targets = texts.flatMap((t) => [...t.matchAll(CD_TARGET)].map((m) => resolveIn(cwd, m.groups.t, shell)));
  return [.../* @__PURE__ */ new Set([cwd, ...targets])];
}
var FIELD_BODY = /(?:^|\s)(?:-F|--field)(?:=|\s*)(?:"body=@([^"]+)"|'body=@([^']+)'|body=@(?:"([^"]+)"|'([^']+)'|([^\s"';&|]+)))/;
var BODY_FILE = /(?:^|\s)--body-file(?:\s+|=)(?:"([^"]+)"|'([^']+)'|([^\s"';&|]+))/;
var SHORT_BODY_FILE = /(?:^|\s)-F\s+(?:"([^"]+)"|'([^']+)'|([^\s"';&|]+))/;
var INLINE_BODY = /(?:^|\s)(?:--body(?![\w-])|-b)|(?:^|\s)(?:-f|--raw-field)(?:=|\s*)["']?body=|(?:^|\s)(?:-F|--field)(?:=|\s*)["']?body=(?!@)/;
var INPUT_FLAG2 = /(?:^|\s)--input(?![\w-])/;
function bodyFilesOf(command) {
  const sources = [FIELD_BODY, BODY_FILE, .../\bgh\s+pr\s+create\b/i.test(command) ? [SHORT_BODY_FILE] : []];
  return sources.flatMap((re) => [...command.matchAll(new RegExp(re.source, "g"))].map((m) => m.slice(1).find((g) => g !== void 0) ?? ""));
}
function bodyFileOf(command) {
  const path3 = bodyFilesOf(command)[0];
  return path3 !== void 0 && path3 !== "-" ? path3 : null;
}
var OPEN_HEAD = /^\s*gh\s+(?:pr\s+create|api)(?=\s|$)/i;
var bodyViewOf = (command, tool) => blankInertQuotesAround(command, tool, OPEN_HEAD);
var OPEN_SEGMENT = new RegExp(String.raw`(?:^|[;&|\r\n(\x60]\s*)gh(?:\.exe)?(?:\s+pr\s+create(?=\s|$)|${GH_OPT_PREFIX}[^\S\r\n]+pr\s+create(?=\s|$)|\s+api\s+(?:\S+\s+)*?\S*\/pulls(?=\s|$))`, "gi");
function openSegmentOf(text, shell) {
  const view = joinContinuations(joinContinuations(text, "pwsh"), "bash");
  const opens = [...view.matchAll(OPEN_SEGMENT)];
  if (opens.length === 0) return view;
  if (opens.length > 1) return "";
  const start = opens[0].index + opens[0][0].search(/g/i);
  const masked = maskQuoted(view, shell === "pwsh" ? "PowerShell" : "Bash");
  const cut = masked.slice(start).search(/[;&|\r\n]/);
  return view.slice(start, cut < 0 ? view.length : start + cut);
}
function singleBodyFile(command) {
  const files = bodyFilesOf(command);
  if (files.length !== 1 || INLINE_BODY.test(command) || INPUT_FLAG2.test(command)) return null;
  return bodyFileOf(command);
}
function typedOverride(command, env) {
  return env.SKIP_PRE_PR_GATE === "1" || /^\s*SKIP_PRE_PR_GATE=1\s+/.test(command) || /^\s*\$env:SKIP_PRE_PR_GATE\s*=\s*['"]?1['"]?\s*;/i.test(command);
}
function hasOverride(command, env, input = {}) {
  return typedOverride(command, env) && !overrideLocked(input, env);
}
function overrideWasIgnored(command, env, input) {
  return typedOverride(command, env) && overrideLocked(input, env);
}
function deny(pattern, why) {
  return {
    action: "deny",
    pattern,
    reason: `BLOCKED (pre-pr-gate): ${why}

Run this from the repo root, then open the PR again:
  ${RUN}

<file> is the draft PR body with the Evidence block (pr-and-commit-style.md). The script runs the gates for the files you changed, checks the Evidence against the head, and runs one CodeRabbit CLI review. It writes a stamp for the head. See pr-review-loop.md "Before you open a PR". CodeRabbit allows 8 PR reviews per hour for one identity, so checks run before the PR opens.`
  };
}
function isCcv3Checkout(deps, dir) {
  const r = deps.git(dir, ["remote", "-v"]);
  if (r.status !== 0) {
    const noRepo = r.status === 128 && /not a git repository/i.test(r.stderr ?? "");
    throw Object.assign(new Error(`git remote -v failed in ${dir} (exit ${r.status})`), noRepo ? { code: NOT_A_REPO } : {});
  }
  return r.stdout.split(/\r?\n/).some((line) => {
    const url = line.split(/\s+/)[1];
    return url !== void 0 && isCcv3Remote(url);
  });
}
function isCcv3Dir(deps, dir) {
  try {
    return isCcv3Checkout(deps, dir);
  } catch (err) {
    if (err?.code === CD_UNEXPANDED) throw err;
    if (err?.code === HOOK_DEADLINE) throw err;
    return false;
  }
}
function stampRoots(deps, dir, root, branch) {
  const roots = [root];
  if (!branch) return roots;
  const r = deps.git(dir, ["worktree", "list", "--porcelain"]);
  if (r.status !== 0) return roots;
  for (const block of r.stdout.split(/\r?\n\r?\n/)) {
    const path3 = /^worktree (.+)$/m.exec(block)?.[1];
    const ref = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (path3 && ref === branch && !roots.includes(path3.trim())) roots.push(path3.trim());
  }
  return roots;
}
function stampProblem(raw, head, now, body, flagDecided = () => false, voidRaw = null) {
  if (raw === null) return "no stamp. The pre-PR check has not passed in this checkout";
  let s;
  try {
    s = JSON.parse(raw);
  } catch {
    return "the stamp is not valid JSON";
  }
  const o = s;
  if (!o || typeof o !== "object" || typeof o.head !== "string" || o.head === "") return "the stamp has no head";
  const at = typeof o.at === "string" ? Date.parse(o.at) : NaN;
  if (!Number.isFinite(at)) return "the stamp has no valid time";
  if (o.head.toLowerCase() !== head.toLowerCase()) return `the stamp is for commit ${o.head.slice(0, 7)}, the head being opened is ${head.slice(0, 7)}`;
  if (now - at > MAX_STAMP_AGE_MS) return "the stamp is older than 24 hours";
  if (at - now > FUTURE_SLACK_MS2) return "the stamp time is in the future";
  if (voidRaw !== null) {
    let markerAt = Number.NaN;
    let isMarker = true;
    try {
      const m = JSON.parse(voidRaw);
      if (m === null || typeof m !== "object" || m.void !== true) isMarker = false;
      else markerAt = Date.parse(String(m.at));
    } catch {
    }
    if (isMarker && (!Number.isFinite(markerAt) || !(at > markerAt))) return "the stamp was voided by a pre-pr run that could not take the stamp lock (stamp.void). Run pre-pr.mjs again";
  }
  const reason = String(o.cr_skip_reason);
  const waitKnown = reason === "rate-limited" && typeof o.cr_retry_minutes === "number" && o.cr_retry_minutes > 0;
  const capEarned = reason === "cap" && (typeof o.cr_finished_runs === "number" && o.cr_finished_runs >= 1 || Number.isInteger(o.cr_partial_earned) && o.cr_partial_earned >= 1);
  if (o.cr_skipped === true && reason === "cap" && !capEarned) {
    return `the stamp skipped the CodeRabbit CLI review for the run cap, but no CLI run on this branch has finished with a PASS (cr_finished_runs: ${String(o.cr_finished_runs ?? "none")}) and no partial run earned it (cr_partial_earned: ${String(o.cr_partial_earned ?? "none")}). The cap counts runs that finished with a PASS, or partial runs whose findings the branch changed. A finding judged false and not changed does not earn: the way out is Dave's recorded decision, not an edit of the lines. Fix the CLI and run pre-pr.mjs again`;
  }
  const docsOnlyEarned = reason === "docs-only" && o.cr_docs_only === true && o.docs_verified === true;
  if (o.cr_skipped === true && reason === "docs-only" && !docsOnlyEarned) {
    return `the stamp skipped the CodeRabbit CLI review as docs-only, but it lacks cr_docs_only: true or docs_verified: true (cr_docs_only: ${String(o.cr_docs_only ?? "none")}, docs_verified: ${String(o.docs_verified ?? "none")}). A docs-only skip is allowed only when pre-pr.mjs confirmed every changed file is docs. Run pre-pr.mjs again`;
  }
  const answerKeyEarned = reason === "answer-key" && o.cr_answer_key === true && Number.isInteger(o.answer_key_paths) && o.answer_key_paths >= 1;
  if (o.cr_skipped === true && reason === "answer-key" && !answerKeyEarned) {
    return `the stamp skipped the CodeRabbit CLI review as answer-key, but it lacks cr_answer_key: true or answer_key_paths: a whole number of 1 or more (cr_answer_key: ${String(o.cr_answer_key ?? "none")}, answer_key_paths: ${String(o.answer_key_paths ?? "none")}). An answer-key skip is allowed only when pre-pr.mjs found an answer-key path in the diff. Run pre-pr.mjs again`;
  }
  const flagEarned = o.cr_skipped === true && reason === "flag" && flagDecided();
  if (o.cr_skipped === true && !ALLOWED_SKIP_REASONS.has(reason) && !waitKnown && !capEarned && !docsOnlyEarned && !answerKeyEarned && !flagEarned) {
    return `the stamp skipped the CodeRabbit CLI review (reason: ${o.cr_skip_reason || "none"}). Only a finished-run cap, a missing CLI (cli-missing), the daily CLI spend cap (cli-cap), a docs-only branch (docs-only, with cr_docs_only and docs_verified true), a diff with an answer-key path (answer-key, with cr_answer_key true and answer_key_paths 1 or more), or a rate limit with a known retry time allows a skip. A broken CLI (cli-error) costs nothing to retry. Run pre-pr.mjs again without --skip-cr`;
  }
  if (body) {
    if (body.sha === null) return `the body file ${body.path} cannot be read, so it cannot be matched to the body pre-pr.mjs checked. Use an absolute path or a path relative to the working directory. The hook does not expand ~ or $env: paths. A Git Bash /c/ path is turned into C:/ on Windows`;
    if (o.body_sha256 !== body.sha) return `the body file ${body.path} is not the body pre-pr.mjs checked (its hash differs from the stamp). Run pre-pr.mjs on this file`;
  }
  return null;
}
function pushedProblem(deps, root, branch, head) {
  const name = branch ?? deps.git(root, ["branch", "--show-current"]).stdout.trim();
  if (!name) return null;
  const r = deps.git(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/fork/${name}^{commit}`]);
  if (r.status !== 0) return null;
  const pushed = r.stdout.trim();
  if (pushed.toLowerCase() === head.toLowerCase()) return null;
  return `the pushed head fork/${name} is ${pushed.slice(0, 7)}, not the stamped head ${head.slice(0, 7)}. Push the stamped commit, or run pre-pr.mjs again`;
}
var shellOf2 = (input) => (input.tool_name || input.tool) === "PowerShell" ? "pwsh" : "bash";
var once = (f) => {
  let box;
  return () => (box ??= { v: f() }).v;
};
function makeCtx(input, command, deps, shapes, plan, bodyView) {
  const cwd = input.cwd || process.cwd();
  const shell = shellOf2(input);
  const named = namedRepo(command, deps.env);
  const tops = /* @__PURE__ */ new Map();
  const top = (d) => {
    if (!tops.has(d)) {
      const r = deps.git(d, ["rev-parse", "--show-toplevel"]);
      tops.set(d, r.status === 0 ? r.stdout.trim() : null);
    }
    return tops.get(d) ?? null;
  };
  const missing = (d) => {
    try {
      top(d);
      return false;
    } catch (err) {
      if (err?.code === DIR_NOT_FOUND) return true;
      throw err;
    }
  };
  const live = plan.dirs.includes(cwd) ? plan.dirs.filter((d) => d === cwd || !missing(d)) : plan.dirs;
  const dirs = live.length > 0 ? live : plan.dirs;
  const final = dirs.includes(plan.final) ? plan.final : cwd;
  const ccv3At = /* @__PURE__ */ new Map();
  const isCcv3At = (d) => {
    if (!ccv3At.has(d)) ccv3At.set(d, d === final ? isCcv3Checkout(deps, d) : isCcv3Dir(deps, d));
    return ccv3At.get(d) ?? false;
  };
  const inCcv3 = once(() => named === CCV3_REPO || isCcv3At(final) || candidateDirs(command, cwd, shell).some((d) => d !== final && isCcv3Dir(deps, d)));
  return {
    dirs,
    final,
    cwd,
    states: plan.states,
    unknown: plan.unknown,
    shell,
    bodyView,
    named,
    top,
    isCcv3At,
    ccv3: inCcv3,
    // A command about CCv3 (it names CCv3, is a self-confirm, or runs in a CCv3 checkout) takes a weaker value only from the config of a CCv3
    // checkout it starts in: another folder can make the rule stricter, never weaker. No usable config fails closed for such a command.
    // Any other command keeps the value of its own folder, and is warn mode with none.
    enforcing: once(() => {
      const own = enforceIn(deps, top(cwd));
      if (own === true) return true;
      const aboutCcv3 = named === CCV3_REPO || shapes.self || inCcv3();
      return aboutCcv3 && (own === null || !isCcv3At(cwd));
    })
  };
}
function enforceIn(deps, top) {
  const text = top === null ? null : deps.readFile(join6(top, CONFIG_REL2));
  if (top === null || text === null) return null;
  let branch;
  try {
    branch = JSON.parse(text);
  } catch {
    return null;
  }
  return viewOf(stricterConfig(mainConfigOf(top, deps.git), branch)).enforce;
}
function decide(input, deps) {
  if (!isDesktopCommander(input)) return decideAs(input, deps);
  const text = commandOf(input);
  const realName = input.tool_name || input.tool;
  const runs = [];
  for (const shell of ["Bash", "PowerShell"]) runs.push(decideAs({ ...input, tool_name: shell }, deps, text, shell, realName));
  for (const shell of ["Bash", "PowerShell"]) {
    const base = normalizeGh(joinContinuations(text, shell === "PowerShell" ? "pwsh" : "bash"));
    if (blankInertQuotes(text, shell) !== text || bodyViewOf(base, shell) !== base) runs.push(decideAs({ ...input, tool_name: shell }, deps, text, realName, null));
  }
  return runs.find((d) => d.action === "deny") ?? runs.find((d) => d.action === "override") ?? runs.find((d) => d.action === "allow" && d.warn) ?? runs[0];
}
function decideAs(input, deps, text, quoteTool = input.tool_name || input.tool, realTool = input.tool_name || input.tool) {
  const raw = text ?? commandOf(input);
  const command = normalizeGh(joinContinuations(blankInertQuotes(raw, quoteTool), shellOf2(input)));
  const shapes = shapesOf(command);
  const reads = realTool === null ? [] : readCreates(isDesktopCommander({ ...input, tool_name: realTool }) ? raw : blankInertQuotes(raw, quoteTool), realTool ?? "Bash");
  if (!isGated(shapes) && reads.length === 0) return { action: "allow" };
  const plan = planRun(command, input.cwd || process.cwd(), shellOf2(input), deps.env);
  deps = guardUnexpandedCd(deps, plan);
  const ctx = makeCtx(input, command, deps, shapes, plan, bodyViewOf(command, quoteTool));
  const old = isGated(shapes) ? judge(command, deps, ctx, shapes) : { action: "allow" };
  const first = settle(old, command, deps, ctx, input);
  if (realTool === null || !(shapes.create || reads.length > 0)) return first;
  const refusal = createRefusal(reads);
  if (first.action === "deny") {
    if (first.pattern !== "head-unresolved" || !reads.some((r) => r.verdict === "unread") || !ctx.ccv3()) return first;
    return { ...first, reason: `BLOCKED (pre-pr-gate): ${refusal}${first.overrideIgnored ? `

${OVERRIDE_IGNORED_NOTE}` : ""}` };
  }
  if (!ctx.ccv3()) return first;
  const only = reads[0];
  if (refusal !== null) return { action: "deny", pattern: "create-unread", reason: `BLOCKED (pre-pr-gate): ${refusal}` };
  const read = only;
  let done = first;
  let used = ctx;
  if (!(shapes.create && read.head === headBranchOf(command) && read.bodyPath === oldBodyPath(ctx) && (read.repo === "" || read.repo.toLowerCase() === CCV3_REPO.toLowerCase()))) {
    used = { ...ctx, read, cliSkipUsed: void 0 };
    done = settle(judge(command, deps, used, { ...shapes, create: true }), command, deps, used, input);
  }
  return !read.draft && done.action !== "deny" ? settle(soft("non-draft", DRAFT_WHY), command, deps, used, input) : done;
}
function settle(d, command, deps, ctx, input) {
  const used = ctx.cliSkipUsed ? { usedCliSkip: ctx.cliSkipUsed } : {};
  if (d.action !== "deny") return d.action === "allow" ? { ...d, ...used } : d;
  if (hasOverride(command, deps.env, input)) return { action: "override" };
  if (d.soft && !ctx.enforcing()) return { action: "allow", warn: d.pattern, ...used };
  return overrideWasIgnored(command, deps.env, input) ? { ...d, reason: `${d.reason}

${OVERRIDE_IGNORED_NOTE}`, overrideIgnored: true } : d;
}
function judge(command, deps, ctx, shapes) {
  const moved = repoMovedDeny(command, shapes);
  if (moved) return moved;
  const where = positionDeny(ctx, shapes);
  if (shapes.create) return where ?? stampDeny(command, deps, ctx) ?? checkpointDeny(deps, ctx, shapes) ?? { action: "allow" };
  return checkpointDeny(deps, ctx, shapes) ?? where ?? { action: "allow" };
}
var MOVE_ENV_MASKED = /(?:^|\W)GIT_(?:DIR|WORK_TREE|COMMON_DIR)(?!\w)/i;
var MOVE_ENV_RAW = /(?:^|[;&|\r\n(]\s*)(?:(?:env|export)\s+(?:-\S+\s+|\S+=\S*\s+)*)?["']GIT_(?:DIR|WORK_TREE|COMMON_DIR)=/i;
var CD_ALIAS = /(?:^|[;&|(\r\n]\s*)(?:alias|(?:Set|New)-Alias|sal|nal)\s[^;&|\r\n]*?(?<![\w-])(?:cd|chdir|pushd|popd|Set-Location|sl|Push-Location|Pop-Location)(?![\w-])/i;
var MOVED_WHY = "GIT_DIR, GIT_WORK_TREE or an alias for cd moves git or the shell to a folder this text does not name, so the checkout this command runs in cannot be known. Run the command in the repo with no GIT_DIR and no cd alias.";
function repoMovedDeny(command, shapes) {
  const moved = MOVE_ENV_RAW.test(command) || ["Bash", "PowerShell"].some((tool) => MOVE_ENV_MASKED.test(maskQuoted(command, tool))) || CD_ALIAS.test(squashQuotes(command));
  if (!moved) return null;
  return shapes.create ? { action: "deny", pattern: "repo-moved", reason: `BLOCKED (pre-pr-gate): ${MOVED_WHY}` } : soft("repo-moved", MOVED_WHY);
}
var POSITION_WHY = "popd, Pop-Location, cd - or a bare cd moves the folder to a place this text does not name, so the checkout this command runs in cannot be known. Run the command with one absolute cd (cd <full path> && ...) and no popd.";
function positionDeny(ctx, shapes) {
  if (!ctx.unknown) return null;
  if (ctx.named !== CCV3_REPO && ![.../* @__PURE__ */ new Set([ctx.cwd, ...ctx.states, ...ctx.dirs])].some((d) => ctx.isCcv3At(d))) return null;
  return shapes.create ? { action: "deny", pattern: "position-unknown", reason: `BLOCKED (pre-pr-gate): ${POSITION_WHY}` } : soft("position-unknown", POSITION_WHY);
}
function stampDeny(command, deps, ctx) {
  for (const dir of ctx.dirs) {
    const d = stampDenyIn(command, deps, ctx, dir);
    if (d) return d;
  }
  return null;
}
function cliSkipKey(deps, top, branch) {
  const name = branch ?? deps.git(top, ["branch", "--show-current"]).stdout.trim();
  return name ? decisionKey2({ branch: name }) : null;
}
function cliSkipLabelOf(deps, key, head) {
  try {
    const d = deps.decisionRead?.({ step: "cli-skip", key, head }) ?? null;
    return d !== null && typeof d.label === "string" && CLI_SKIP_LABEL.test(d.label) ? d.label : null;
  } catch {
    return null;
  }
}
function openPrDecided(deps, key, head) {
  try {
    const d = deps.decisionRead?.({ step: "open-pr", key, head }) ?? null;
    return d !== null && typeof d.label === "string" && OPEN_PR_LABEL.test(d.label);
  } catch {
    return false;
  }
}
function spendAfterCreate(deps) {
  return homeDecision(deps, "spendAfterCreate") === true;
}
function homeDecision(deps, key) {
  try {
    const home = deps.env.USERPROFILE || deps.env.HOME || homedir4();
    const cfg = JSON.parse(deps.readFile(join6(home, "continuous-claude", "review-router.config.json")) ?? "null");
    return cfg?.decisions?.[key];
  } catch {
    return null;
  }
}
function decisionsEnforced(deps, dir) {
  try {
    const home = deps.env.USERPROFILE || deps.env.HOME || homedir4();
    return homeDecision(deps, "enforce") === true || routerFlag(dir, deps.readFile, home, "decisions", "enforce");
  } catch {
    return true;
  }
}
var oneWord = (text, shell) => `'${text.replaceAll("'", shell === "pwsh" ? "''" : String.raw`'\''`)}'`;
var heldTapText = (branch, folder, shell) => `the stamp skipped the CodeRabbit CLI review by flag, and Dave's cli-skip tap for this head is recorded and kept unused. This create also needs his open-pr tap, because decision-gate refuses it without that tap. Ask it from the folder of the stamp: cd ${oneWord(folder, shell)}, then node scripts/github/ship-ask.mjs open-pr --branch ${oneWord(branch, shell)} --gate-denied --json. Pass the question to AskUserQuestion word for word, then run the create alone. Do not run pre-pr.mjs again: the stamp is fine`;
function oldBodyPath(ctx) {
  const whole = singleBodyFile(ctx.bodyView);
  return whole !== null && whole === singleBodyFile(openSegmentOf(ctx.bodyView, ctx.shell)) ? whole : null;
}
function stampDenyIn(command, deps, ctx, dir) {
  const { named, shell } = ctx;
  const rule = (pattern, why) => deny(pattern, ctx.dirs.length > 1 ? `${why}. The command can run in more than one folder. A cd joined by ; or || or a line end can fail. The shell then stays in its folder. This check is for ${dir}. Join the cd to the PR command with && to name one folder` : why);
  if (named !== CCV3_REPO && !ctx.isCcv3At(dir)) return null;
  const top = ctx.top(dir);
  if (top === null) return rule("no-checkout", `this command opens a PR in ${CCV3_REPO}, but ${dir} is not a git checkout, so no pre-PR stamp can be found`);
  if (named !== null && !ctx.isCcv3At(dir)) return rule("repo-identity", `this command names ${CCV3_REPO}, but ${dir} is not a CCv3 checkout, so its stamp does not count`);
  if (ctx.read && ctx.read.repo !== "" && ctx.read.repo.toLowerCase() !== CCV3_REPO.toLowerCase()) return rule("repo-identity", `this command opens a PR in ${ctx.read.repo}, so the stamp of this ${CCV3_REPO} checkout does not count`);
  const bodyPath = ctx.read?.bodyPath ?? oldBodyPath(ctx);
  if (bodyPath === null) return rule("body", BODY_UNVERIFIABLE);
  const branch = ctx.read ? ctx.read.head : headBranchOf(command);
  const headRun = deps.git(top, ["rev-parse", branch ? `${branch}^{commit}` : "HEAD"]);
  if (headRun.status !== 0) return rule("head-unresolved", `cannot resolve the head ${branch ?? "HEAD"} in ${top}`);
  const head = headRun.stdout.trim();
  const body = { path: bodyPath, sha: sha256Of(deps.readFile(resolve2(dir, shell === "bash" ? fromGitBashPath(bodyPath) : bodyPath))) };
  const checks = stampRoots(deps, dir, top, branch).map((r) => {
    let relied = null;
    let held = null;
    const decided = () => {
      const key = cliSkipKey(deps, top, branch);
      const label = key === null ? null : cliSkipLabelOf(deps, key, head);
      if (key === null || label === null) return false;
      if (decisionsEnforced(deps, ctx.cwd) && !openPrDecided(deps, key, head)) {
        held = heldTapText(key.slice(key.indexOf("@") + 1), r, shell);
        return false;
      }
      relied = { key, head, label };
      return true;
    };
    const stampText = deps.readFile(join6(r, STAMP_REL));
    const voidText = deps.readFile(`${join6(r, STAMP_REL)}.void`);
    const at = deps.now();
    const problem = stampProblem(stampText, head, at, body, decided, voidText);
    if (held === null) return { problem, held: false, relied };
    const rest = stampProblem(stampText, head, at, body, () => true, voidText);
    return { problem: rest ?? held, held: rest === null, relied };
  });
  const passed = checks.find((c) => c.problem === null);
  if (!passed) {
    const heldCheck = checks.find((c) => c.held);
    if (heldCheck?.problem) return { action: "deny", pattern: "held-tap", reason: `BLOCKED (pre-pr-gate): ${heldCheck.problem}` };
    return rule("stamp", checks[0]?.problem ?? "no stamp");
  }
  if (passed.relied) ctx.cliSkipUsed = passed.relied;
  const pushed = pushedProblem(deps, top, branch, head);
  return pushed ? rule("pushed-head", pushed) : null;
}
function soft(pattern, why) {
  return { action: "deny", pattern, soft: true, reason: `BLOCKED (pre-pr-gate): ${why}` };
}
var SELF_WHY = "pr-checkpoint --confirm and --apply record and spend a review pathway. Only Dave's press in the /pathway mod does that. Do not run them from a shell. The read-only form (node scripts/github/pr-checkpoint.mjs --json) is allowed.";
var LITERAL_WHY = "pass a literal OWNER/REPO to --repo or -R. A value with $, a backtick or %VAR% hides the target repo from this gate.";
var DRAFT_WHY = `open as draft; call pr_checkpoint {pr}. Open the PR with gh pr create --draft (gh api: -F draft=true). Then call pr_checkpoint {pr}: it asks Dave to pick the review pathway, and the PR is marked ready after his tap.`;
var READY_WHY = "gh pr ready is not run from a shell. Call pr_checkpoint {pr}: it asks Dave to pick a pathway, and after his tap the mod adds the review label and marks the PR ready. To return a PR to draft, use gh pr ready --undo.";
var LABEL_WHY = "a review: label is set only by the pathway Dave taps for this head. Do not add one by hand, and do not use a command whose label text is hidden. Call pr_checkpoint {pr}.";
function checkpointDeny(deps, ctx, shapes) {
  if (shapes.self) return soft("self-confirm", SELF_WHY);
  if (shapes.nonLiteral) return soft("nonliteral-repo", LITERAL_WHY);
  if (!ctx.ccv3()) return null;
  if (shapes.nonDraft) return soft("non-draft", DRAFT_WHY);
  if (shapes.ready) return soft("ready", READY_WHY);
  if (shapes.label && !labelAllowed(shapes.label, deps, ctx)) return soft("review-label", LABEL_WHY);
  return null;
}
function labelAllowed(label, deps, ctx) {
  if (label.blind || label.labels.length !== 1) return false;
  return ctx.dirs.every((dir) => pathwayLabel(deps, ctx, dir) === label.labels[0]);
}
function pathwayLabel(deps, ctx, dir) {
  const top = ctx.top(dir);
  const text = top === null ? null : deps.readFile(join6(top, PATHWAY_REL));
  const head = top === null ? null : deps.git(top, ["rev-parse", "HEAD"]);
  if (text === null || head === null || head.status !== 0) return null;
  let p;
  try {
    p = JSON.parse(text);
  } catch {
    return null;
  }
  if (!p || typeof p.head !== "string" || typeof p.label !== "string") return null;
  return p.head.toLowerCase() === head.stdout.trim().toLowerCase() ? p.label.toLowerCase() : null;
}
var sha256Of = (text) => text === null ? null : createHash2("sha256").update(text).digest("hex");
function errorContext(err, input) {
  const code = err?.code;
  const cwd = input?.cwd;
  return { ...typeof code === "string" && code ? { code } : {}, ...typeof cwd === "string" && cwd ? { cwd } : {} };
}
function isGatedCall(input, seen, tool) {
  return mayOpenPr(seen) || isPrOpenCommand(seen) || ["bash", "pwsh"].some((s) => isGated(shapesOf(joinContinuations(seen, isDesktopCommander(input) ? s : shellOf2(input)))));
}
var LATE_CHECK_MS = 1e3;
function answerAtDeadline(raw) {
  let input = {};
  const gated = checkInTime(LATE_CHECK_MS, () => {
    try {
      input = JSON.parse(raw.trim() || "{}");
      const tool = input.tool_name || input.tool || "";
      return COMMAND_TOOLS2.has(tool) && isGatedCall(input, blankInertQuotes(commandOf(input), tool), tool);
    } catch {
      return isPrOpenCommand(raw);
    }
  });
  if (gated === null || gated.value) answerLate("pre-pr-gate", input, "deny");
  console.log("{}");
}
function anyCcv3Candidate(command, input, deps) {
  try {
    const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
    const shell = shellOf2(input);
    const plan = planRun(command, cwd, shell, deps.env);
    const dirs = /* @__PURE__ */ new Set([...candidateDirs(command, cwd, shell), ...plan.dirs, ...plan.states, plan.final]);
    return [...dirs].some((d) => {
      try {
        return isCcv3Checkout(deps, d);
      } catch (err) {
        const code = err?.code;
        return code !== NOT_A_REPO && code !== DIR_NOT_FOUND;
      }
    });
  } catch {
    return true;
  }
}
function handle(raw, deps) {
  let input = {};
  let command = "";
  let gated = false;
  let create = false;
  try {
    try {
      input = JSON.parse(raw.trim() || "{}");
    } catch (parseErr) {
      try {
        deps.logError?.(String(parseErr?.message ?? parseErr), errorContext(parseErr, null));
      } catch {
      }
      if (!isPrOpenCommand(raw)) return "{}";
      logGuardDecision(HOOK, {}, "deny", "unreadable-input", { command: raw.slice(0, 500) });
      const why = `BLOCKED (pre-pr-gate): could not read the hook input, and its text looks like a PR create, so the pre-PR stamp could not be checked. Run the command again. If it keeps failing, ask Dave.

The stamp comes from: ${RUN}`;
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
    }
    const tool = input.tool_name || input.tool || "";
    if (!COMMAND_TOOLS2.has(tool)) return "{}";
    command = commandOf(input);
    const seen = blankInertQuotes(command, tool);
    create = isPrOpenCommand(seen);
    gated = create || isGatedCall(input, seen, tool);
    const d = decide(input, deps);
    if (d.action === "override") logGuardDecision(HOOK, input, "override", "SKIP_PRE_PR_GATE", { command });
    if (d.action === "deny" && d.overrideIgnored) logGuardDecision(HOOK, input, "warn", "override-ignored: SKIP_PRE_PR_GATE", { command });
    if (d.action === "allow" && d.warn) logGuardDecision(HOOK, input, "warn", d.warn, { command });
    if (d.action === "allow" && d.usedCliSkip) {
      const toolUseId = typeof input.tool_use_id === "string" ? input.tool_use_id : "";
      const reserve = deps.decisionReserve;
      const tap = { step: "cli-skip", key: d.usedCliSkip.key, head: d.usedCliSkip.head, label: d.usedCliSkip.label };
      const after = reserve !== void 0 && spendAfterCreate(deps);
      const used = after ? toolUseId ? reserve({ ...tap, toolUseId, now: deps.now(), voidIf: deps.guardDenied }) : { ok: false, reason: "no-tool-use-id" } : deps.decisionUse?.(tap);
      if (used?.ok !== true) {
        const { reason, note } = used ?? {};
        logGuardDecision(HOOK, input, "deny", reason === "reserved" ? "cli-skip-reserved" : note ? `cli-skip-bad-note ${note}` : "cli-skip-not-used", { command });
        const why = reason === "reserved" ? "another create holds Dave's cli-skip tap for this branch and head. Wait for it to end, or run this command again after 10 minutes. The tap is not used up and needs no new question" : note ? `a settle note that cannot be read blocks Dave's cli-skip tap: ${note}. Run the command again one time. If it stays, the seat reads the note first and settles the tap; nobody removes it before that` : "Dave's cli-skip decision for this branch and head could not be used up (the decision store was busy or the decision is gone). Run the command again. If it keeps failing, ask Dave with node scripts/github/ship-ask.mjs cli-skip --branch <branch> --json";
        return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `BLOCKED (pre-pr-gate): ${why}.` } });
      }
    }
    if (d.action !== "deny") return "{}";
    logGuardDecision(HOOK, input, "deny", d.pattern, { command });
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.reason } });
  } catch (err) {
    const message = String(err?.message ?? err);
    const cdUnexpanded = err?.code === CD_UNEXPANDED;
    if (!cdUnexpanded) {
      try {
        deps.logError?.(message, errorContext(err, input));
      } catch {
      }
    }
    if (!gated) return "{}";
    const found = readCreates(command, input.tool_name || input.tool || "Bash");
    const opens = found.length > 0 || isPrOpenCommand(command);
    const noRepo = err?.code === NOT_A_REPO && !anyCcv3Candidate(command, input, deps);
    if (hasOverride(joinContinuations(command, shellOf2(input)), deps.env, input) && (!opens || noRepo || createRefusal(found) === null)) {
      logGuardDecision(HOOK, input, "override", "SKIP_PRE_PR_GATE", { command });
      return "{}";
    }
    const ignoredNote = overrideWasIgnored(joinContinuations(command, shellOf2(input)), deps.env, input) ? `

${OVERRIDE_IGNORED_NOTE}` : "";
    if (ignoredNote) logGuardDecision(HOOK, input, "warn", "override-ignored: SKIP_PRE_PR_GATE", { command });
    if (cdUnexpanded) {
      logGuardDecision(HOOK, input, "deny", "cd-unexpanded", { command });
      const why = `BLOCKED (pre-pr-gate): the hook cannot expand the cd target in this command (${String(err.target ?? "").slice(0, 120)}). It does not expand $var, %VAR%, $(...), a backtick, ~, a glob (* ? [), a PowerShell expression or a relative target under CDPATH, so it cannot tell which checkout the command runs in.

Use a literal path in the cd (for example C:/Users/x/repo), or run the cd in a separate call, then run the command again.

The stamp comes from: ${RUN}${ignoredNote}`;
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
    }
    if (err?.code === GIT_NOT_FOUND) {
      logGuardDecision(HOOK, input, "deny", "git-not-found", { command });
      const why = `BLOCKED (pre-pr-gate): ${message.slice(0, 400)}

The gate needs git to check ${create ? "the pre-PR stamp" : "the PR checkpoint rules"}.${ignoredNote}`;
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
    }
    logGuardDecision(HOOK, input, "deny", "verify-error", { command });
    const what = create ? "the pre-PR stamp" : "the PR checkpoint rules";
    const reason = `BLOCKED (pre-pr-gate): could not verify ${what} (${message.slice(0, 200)}). Run the command again. If it keeps failing, ask Dave.

The stamp comes from: ${RUN}${ignoredNote}`;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  }
}
var GIT_NOT_FOUND = "GIT_NOT_FOUND";
var GIT_FIX = "Fix: install Git for Windows (https://git-scm.com/download/win) or add its cmd folder (for example C:\\Program Files\\Git\\cmd) to PATH, then run the command again.";
function gitNotFound(detail) {
  return Object.assign(new Error(`git not found on PATH: ${detail}. ${GIT_FIX}`), { code: GIT_NOT_FOUND });
}
function runnableFile(path3, platform = process.platform) {
  try {
    if (!statSync4(path3).isFile()) return false;
    if (platform !== "win32") accessSync(path3, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function resolveGit(env = process.env, exists, platform = process.platform) {
  exists ??= (path3) => runnableFile(path3, platform);
  const win = platform === "win32";
  const p = win ? win32 : posix;
  const exe = win ? "git.exe" : "git";
  const dirs = (env.PATH ?? env.Path ?? "").split(p.delimiter).map((d) => d.replace(/^"|"$/g, "")).filter(Boolean);
  const candidates = dirs.map((d) => p.join(d, exe));
  if (win) {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], "C:\\Program Files", "C:\\Program Files (x86)"].filter((r) => !!r);
    for (const root of roots) candidates.push(p.join(root, "Git", "cmd", exe), p.join(root, "Git", "bin", exe));
    if (env.LOCALAPPDATA) candidates.push(p.join(env.LOCALAPPDATA, "Programs", "Git", "cmd", exe));
  } else {
    candidates.push("/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git");
  }
  return candidates.find((c) => {
    try {
      return exists(c);
    } catch {
      return false;
    }
  }) ?? null;
}
function makeGit2(spawn = spawnSync, env = process.env, gitPath, left) {
  const asked = Number(env.PRE_PR_GATE_GIT_TIMEOUT_MS);
  const timeout = Number.isFinite(asked) && asked > GIT_TIMEOUT_MS ? asked : GIT_TIMEOUT_MS;
  let resolved = gitPath;
  return (cwd, args) => {
    if (resolved === void 0) resolved = resolveGit(env);
    if (resolved === null) throw gitNotFound("no git program in PATH or in the standard install folders");
    const late = () => Object.assign(new Error(`the time limit of the hook passed before git ${args[0] ?? ""} could answer`), { code: HOOK_DEADLINE });
    const ms = left ? Math.min(timeout, left()) : timeout;
    if (ms < 1) throw late();
    const r = spawn(resolved, args, { cwd, encoding: "utf8", timeout: ms, windowsHide: true });
    if (r.error) {
      if (left && left() < 1) throw late();
      if (r.error.code === "ENOENT") {
        if (!existsSync3(resolved)) throw gitNotFound(r.error.message);
        if (!existsSync3(cwd)) throw Object.assign(new Error(`directory not found: ${cwd}`), { code: DIR_NOT_FOUND });
      }
      throw r.error;
    }
    return { status: r.status ?? 1, stdout: r.stdout ?? "", ...typeof r.stderr === "string" && r.stderr !== "" ? { stderr: r.stderr } : {} };
  };
}
function makeErrorLogger(env = process.env) {
  return (message, ctx = {}) => {
    if (!shouldWrite(env)) return;
    const file = join6(dirname4(guardLogPath(env)), "pre-pr-gate-errors.jsonl");
    mkdirSync4(dirname4(file), { recursive: true, mode: 448 });
    const cwd = ctx.cwd ?? null;
    let cwdExists = false;
    try {
      cwdExists = existsSync3(cwd ?? process.cwd());
    } catch {
    }
    const row = { ts: (/* @__PURE__ */ new Date()).toISOString(), hook: HOOK, error: maskSecrets(message).slice(0, 300), ...ctx.code ? { code: ctx.code.slice(0, 40) } : {}, cwd: cwd === null ? null : cwd.slice(0, 300), cwd_exists: cwdExists };
    appendFileSync3(file, `${JSON.stringify(row)}
`, { mode: 384 });
  };
}
function isPostEvent(raw) {
  try {
    const name = JSON.parse(raw.trim() || "{}")?.hook_event_name;
    return name === "PostToolUse" || name === "PostToolUseFailure";
  } catch {
    return false;
  }
}
var PR_URL2 = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+/;
function responseText2(response, depth = 0) {
  if (typeof response === "string") return response;
  if (typeof response !== "object" || response === null || depth > 3) return "";
  return Object.values(response).map((v) => responseText2(v, depth + 1)).filter(Boolean).join("\n");
}
function exitFailed(response) {
  if (typeof response !== "object" || response === null) return false;
  const r = response;
  const code = r.exit_code ?? r.exitCode ?? r.returncode;
  return typeof code === "number" && code !== 0;
}
function handlePost(raw, deps) {
  try {
    const input = JSON.parse(raw.trim() || "{}");
    const tool = input.tool_name || input.tool || "";
    const id = typeof input.tool_use_id === "string" ? input.tool_use_id : "";
    if (!COMMAND_TOOLS2.has(tool) || !id || !deps.decisionSettle) return "{}";
    if (!mayOpenPr(commandOf(input))) return "{}";
    const failed = input.hook_event_name === "PostToolUseFailure" || exitFailed(input.tool_response);
    const text = `${responseText2(input.tool_response)}
${typeof input.error === "string" ? input.error : ""}`;
    const made = PR_URL2.test(text) && !/already exists/i.test(text);
    const refused = isDesktopCommander(input) && /pull request[^\n]{0,200}already exists/i.test(text) && !text.includes('"html_url"');
    const settled = deps.decisionSettle({ toolUseId: id, outcome: made || !(failed || refused) ? "spend" : "release" });
    if (settled && settled.ok !== true && settled.reason !== "no-reservation") deps.logError?.(`cli-skip settle failed: ${settled.reason ?? "unknown"}`, errorContext(null, input));
  } catch (err) {
    try {
      deps.logError?.(String(err?.message ?? err), errorContext(err, null));
    } catch {
    }
  }
  return "{}";
}
function realDeps() {
  return {
    git: makeGit2(void 0, process.env, void 0, () => leftMs("pre-pr-gate")),
    readFile: (p) => {
      try {
        return readFileSync5(p, "utf8");
      } catch {
        return null;
      }
    },
    now: () => Date.now(),
    env: process.env,
    logError: makeErrorLogger(process.env),
    decisionRead: decisionRead2,
    decisionUse: decisionUse2,
    decisionReserve: (t) => decisionReserve(t),
    decisionSettle: (t) => decisionSettle(t),
    guardDenied: (id) => guardDeniedFor(id)
  };
}
async function main2() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf-8");
  const deps = realDeps();
  if (isPostEvent(raw)) {
    console.log(handlePost(raw, deps));
    return;
  }
  const use = deps.decisionUse;
  const reserve = deps.decisionReserve;
  let tapUsed = false;
  if (use) {
    deps.decisionUse = (args) => {
      const used = use(args);
      if (used?.ok === true) tapUsed = true;
      return used;
    };
  }
  if (reserve) {
    deps.decisionReserve = (args) => {
      const reserved = reserve(args);
      if (reserved?.ok === true) tapUsed = true;
      return reserved;
    };
  }
  decideInTime("pre-pr-gate", () => console.log(handle(raw, deps)), () => tapUsed ? console.log("{}") : answerAtDeadline(raw));
}
if (!process.env.VITEST) {
  main2().catch((err) => {
    logGuardError(HOOK, err);
    console.log("{}");
  });
}
export {
  CCV3_REPO,
  CD_UNEXPANDED,
  CLI_SKIP_LABEL,
  COMMAND_TOOLS2 as COMMAND_TOOLS,
  DIR_NOT_FOUND,
  GIT_NOT_FOUND,
  GIT_TIMEOUT_MS,
  MAX_STAMP_AGE_MS,
  NOT_A_REPO,
  OPEN_PR_LABEL,
  PATHWAY_REL,
  STAMP_REL,
  bodyFileOf,
  decide,
  fromGitBashPath,
  handle,
  handlePost,
  hasOverride,
  hasUnexpandedPart,
  headBranchOf,
  isCcv3Remote,
  isPostEvent,
  makeErrorLogger,
  makeGit2 as makeGit,
  namedRepo,
  resolveGit,
  runnableFile
};
