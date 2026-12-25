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
  const shielded = boundedForMask(value).replace(UUID_SEGMENT, (_m, sep3, uuid) => {
    kept.push(uuid);
    return `${sep3}${MARK_OPEN}${kept.length - 1}${MARK_CLOSE}`;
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

// src/t3-advisory-guard.ts
import { appendFileSync as appendFileSync2, lstatSync, mkdirSync as mkdirSync2, readdirSync, readFileSync, realpathSync, statSync as statSync2 } from "fs";
import { createHash } from "crypto";
import * as nodePath from "path";
import { homedir as homedir3 } from "os";
import { fileURLToPath } from "url";

// ../../scripts/coordination/brief-header.mjs
var REVIEW_LINE = /^dave-reviewed\b/i;
function headerLines(text) {
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  const blank = (line) => line.trim() === "";
  let start = 0;
  if (/^# /.test(lines[0] ?? "") && blank(lines[1] ?? "")) {
    start = 1;
    while (start < lines.length && blank(lines[start])) start++;
  }
  const end = lines.findIndex((line, i) => i >= start && blank(line));
  return lines.slice(start, end === -1 ? lines.length : end);
}
var reviewLines = (text) => headerLines(text).filter((line) => REVIEW_LINE.test(line));
var isOnly = (text, pattern) => {
  const found = reviewLines(text);
  return found.length === 1 && pattern.test(found[0]);
};
var isPending = (text) => isOnly(text, /^Dave-Reviewed: pending[ \t]*$/);
var isApproved = (text) => isOnly(text, /^Dave-Reviewed: yes[ \t]*$/);
var mentionsReviewLine = (text) => String(text).split(/\r?\n|\r/).some((line) => REVIEW_LINE.test(line.replace(/^[\s\uFEFF]+/, "")));
var isSummaryName = (name) => /-summary[0-9]*\.md$/i.test(String(name));

// src/t3-advisory-guard.ts
var HOOK = "t3-advisory-guard";
var LANE_SCRIPT = "C:/Users/dkhay/.claude/scripts/lane.mjs";
var SEAT_SCRIPT = "scripts/coordination/t3-to-seat.mjs";
var AS = "--as t3-advisor";
var MAX_COMMAND = 600;
var MAX_TOKENS = 16;
var MCP_ALLOW = /* @__PURE__ */ new Set([
  "mcp__t3-code__pull_request_read",
  "mcp__t3-code__pull_request_list",
  "mcp__t3-code__ci_logs",
  "mcp__t3-code__task_status",
  "mcp__t3-code__orchestrator_capabilities"
]);
var READ_ROOT_DIRS = [
  "docs",
  ".claudedocs/adversarial",
  ".claude/hooks/src",
  ".claude/rules-src",
  ".claude/skills",
  ".claude/agents",
  ".claude/rules-ondemand",
  ".claude/hooks/fixtures",
  ".github/workflows",
  "scripts",
  "opc"
];
var READ_ROOT_FILES = ["AGENTS.md", "CLAUDE.md", "CONTEXT.md", "README.md", ".claude/settings.json.template"];
var READ_DENY_DIRS = ["scripts/eval", "opc/.venv"];
var AGENT_TYPES = /* @__PURE__ */ new Set(["scout", "critic", "judge", "surveyor", "plan-reviewer", "principal-reviewer", "liaison"]);
var SKILL_NAMES = /* @__PURE__ */ new Set(["research", "premortem"]);
var MODELS = /* @__PURE__ */ new Set(["opus", "fable", "sonnet"]);
var AGENT_KEYS = ["description", "prompt", "subagent_type", "model", "run_in_background", "name"];
var SKILL_KEYS = ["skill", "args"];
var BANNED_SEGMENTS = /* @__PURE__ */ new Set(["review-eval", "holdout", "gold", ".ssh", ".aws", ".gnupg", ".credentials.json", ".env"]);
var ANSWER_KEY_PATHS = [
  ".claudedocs/2026-11-01-pr-review-dataset.json",
  "scripts/eval/review-eval/config.json",
  "scripts/eval/review-eval/gold"
];
var RAW_DENY = [...BANNED_SEGMENTS, ...ANSWER_KEY_PATHS, "2026-11-01-pr-review-dataset.json"].map((s) => s.toLowerCase());
var deny = (reason) => ({ allow: false, reason });
var ok = (reason) => ({ allow: true, reason });
var isChild = (input) => input.agent_id !== void 0;
function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function hasBannedSegment(text) {
  for (const raw of text.split(/[\\/{},*?[\]]+/)) {
    const seg = raw.toLowerCase();
    if (!seg) continue;
    if (BANNED_SEGMENTS.has(seg)) return true;
    if (seg.startsWith(".env")) return true;
    const dot = seg.lastIndexOf(".");
    if (dot > 0 && BANNED_SEGMENTS.has(seg.slice(0, dot))) return true;
  }
  return false;
}
var SAFE_CHARS = /^[A-Za-z0-9 _./:@^~=-]+$/;
var GIT_SUBS = /* @__PURE__ */ new Set(["log", "rev-parse"]);
var GIT_FLAGS = /* @__PURE__ */ new Set(["--oneline", "--stat", "--name-only", "--name-status", "--no-patch"]);
var SLUG = "[a-z0-9][a-z0-9-]{0,40}";
var LANE_ROWS = [
  new RegExp(`^(board|whoami)( --json)?( --project ${SLUG})? ${AS}$`),
  new RegExp(`^peers( --json)?( --all)?( --project ${SLUG})? ${AS}$`),
  new RegExp(`^inbox (--peek|--id [0-9]{1,12}) ${AS}$`)
];
var CARRIER = "\\.claudedocs/adversarial/[A-Za-z0-9_][A-Za-z0-9_.-]*\\.md";
var SEAT_ROW = new RegExp(
  // No --sha and no --lane (aegis P3, critic 8): the sha comes from the approved header, and --kind must equal its Kind line.
  `^--kind (premortem|redteam|plan) --file (${CARRIER})( --dry-run)?$`
);
function refTokenOk(tok) {
  if (!tok || tok.startsWith("-") || tok.startsWith("/") || /^[A-Za-z]:/.test(tok)) return false;
  if (tok.split("/").some((s) => s === "..")) return false;
  const colon = tok.indexOf(":");
  if (colon >= 0) {
    const tail = tok.slice(colon + 1);
    if (tail.startsWith("/") || /^[A-Za-z]:/.test(tail) || tail.split("/").some((s) => s === "..")) return false;
  }
  return !hasBannedSegment(tok);
}
function gitRow(tokens) {
  const sub = tokens[1];
  if (!GIT_SUBS.has(sub)) return deny("git: only log and rev-parse, with no flag before the subcommand (show and diff print patch text)");
  let afterDashes = false;
  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i];
    if (afterDashes) {
      if (!refTokenOk(t)) return deny("git: a path after -- must not start with a dash, be absolute or hold ..");
      continue;
    }
    if (t === "--") {
      afterDashes = true;
      continue;
    }
    if (sub !== "rev-parse" && t === "-n") {
      if (!/^[0-9]{1,4}$/.test(tokens[i + 1] ?? "")) return deny(`git: ${t} needs a number`);
      i++;
      continue;
    }
    if (sub !== "rev-parse" && GIT_FLAGS.has(t)) continue;
    if (sub === "log" && /^-[0-9]{1,4}$/.test(t)) continue;
    if (sub === "rev-parse" && t === "--short") continue;
    if (t.startsWith("-")) return deny("git: flag not on the closed list");
    if (!refTokenOk(t)) return deny("git: ref or path token refused");
  }
  return ok("git-row");
}
function laneRow(args) {
  const text = args.join(" ");
  return LANE_ROWS.some((re) => re.test(text)) ? ok("lane-read-row") : deny("lane.mjs: only the read rows with --as t3-advisor");
}
function real(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}
var fold = (s) => process.platform === "win32" ? s.toLowerCase() : s;
function sameDir(a, b) {
  return fold(nodePath.resolve(a)) === fold(nodePath.resolve(b));
}
function carrierFileOk(rel, cwd, advReal) {
  const abs = nodePath.resolve(cwd, rel);
  const realFile = real(abs);
  if (!realFile) return false;
  try {
    if (!statSync2(realFile).isFile()) return false;
  } catch {
    return false;
  }
  return sameDir(nodePath.dirname(realFile), advReal) && !hasBannedSegment(nodePath.basename(realFile));
}
function seatRow(args, input, env) {
  const m = SEAT_ROW.exec(args.join(" "));
  if (!m) return deny("t3-to-seat.mjs: closed shape --kind --file only (the DM line comes from the brief Summary header; no --summary-file)");
  const [, kind, file] = m;
  if (file.includes("..")) return deny("t3-to-seat.mjs: no .. in a carrier path");
  if (typeof input.cwd !== "string" || !nodePath.isAbsolute(input.cwd)) return deny("t3-to-seat.mjs: the cwd is missing");
  const realCwd = real(input.cwd);
  const realPrimary = real(env.primary);
  if (!realCwd || !realPrimary || !sameDir(realCwd, realPrimary) || !sameDir(realCwd, nodePath.resolve(input.cwd))) {
    return deny("t3-to-seat.mjs: the cwd real path must be the primary checkout");
  }
  const advReal = real(nodePath.join(realPrimary, ".claudedocs", "adversarial"));
  if (!advReal) return deny("t3-to-seat.mjs: the carrier folder is missing");
  if (!carrierFileOk(file, input.cwd, advReal)) return deny("t3-to-seat.mjs: --file must be a real file inside the carrier folder");
  let briefText = "";
  try {
    briefText = readFileSync(real(nodePath.resolve(input.cwd, file)), "utf8");
  } catch {
    return deny("t3-to-seat.mjs: the brief cannot be read");
  }
  const kinds = headerLines(briefText).filter((line) => /^kind:/i.test(line));
  if (kinds.length !== 1 || kinds[0].replace(/^kind:/i, "").trim().toLowerCase() !== kind) {
    return deny("t3-to-seat.mjs: --kind must equal the one Kind: line of the brief header");
  }
  return ok("t3-to-seat-row");
}
function shellDecision(input, env) {
  const ti = input.tool_input;
  const command = ti.command;
  if (typeof command !== "string") return deny("shell: no command text");
  const sandbox = ti.dangerouslyDisableSandbox;
  if (sandbox !== void 0 && sandbox !== false) return deny("shell: dangerouslyDisableSandbox is not allowed");
  if (command.length === 0 || command.length > MAX_COMMAND || !SAFE_CHARS.test(command)) return deny("shell: characters outside the closed set");
  if (command.startsWith(" ") || command.endsWith(" ") || command.includes("  ")) return deny("shell: spacing outside the closed shape");
  const lower = command.toLowerCase();
  if (RAW_DENY.some((w) => lower.includes(w))) return deny("shell: the text names an answer-key or secret path");
  const tokens = command.split(" ");
  if (tokens.length > MAX_TOKENS) return deny("shell: too many tokens");
  if (tokens[0] === "git") return gitRow(tokens);
  if (tokens[0] === "node" && tokens[1] === LANE_SCRIPT) return laneRow(tokens.slice(2));
  if (tokens[0] === "node" && tokens[1] === SEAT_SCRIPT) {
    if (isChild(input)) return deny("t3-to-seat.mjs: a child call may not send to the Program Seat");
    return seatRow(tokens.slice(2), input, env);
  }
  return deny("shell: no row for this command");
}
function pathFormOk(text) {
  if (/[\u0000-\u001f]/.test(text)) return false;
  if (text.startsWith("\\\\") || text.startsWith("//")) return false;
  if (text.includes("..")) return false;
  const rest = /^[A-Za-z]:[\\/]/.test(text) ? text.slice(2) : text;
  return !rest.includes(":");
}
function readFieldsProblem(ti, keys) {
  for (const k of keys) {
    const v = ti[k];
    if (v === void 0) continue;
    if (typeof v !== "string") return deny(`${k} is not text`);
    if (!pathFormOk(v)) return deny(`${k} has a path form that is not allowed (UNC, device path, stream colon or ..)`);
    if (hasBannedSegment(v)) return deny("path holds a banned segment");
  }
  return null;
}
function globBase(g) {
  const w = g.search(/[*?[{]/);
  if (w === -1) return g;
  const head = g.slice(0, w);
  return head.slice(0, Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\")) + 1);
}
function within(outer, inner) {
  const r = nodePath.relative(fold(nodePath.resolve(outer)), fold(nodePath.resolve(inner)));
  return r === "" || r !== ".." && !r.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(r);
}
function nested(a, b) {
  return within(a, b) || within(b, a);
}
function realResolve(p) {
  const tail = [];
  let cur = nodePath.resolve(p);
  for (; ; ) {
    const r = real(cur);
    if (r) return tail.length ? nodePath.join(r, ...tail.reverse()) : r;
    const parent = nodePath.dirname(cur);
    if (parent === cur) return null;
    tail.push(nodePath.basename(cur));
    cur = parent;
  }
}
function inReadRoots(cand, base) {
  return READ_ROOT_DIRS.some((d) => within(nodePath.join(base, d), cand)) || READ_ROOT_FILES.some((f) => sameDir(nodePath.join(base, f), cand));
}
function below(base, cand) {
  return within(base, cand) ? nodePath.relative(nodePath.resolve(base), nodePath.resolve(cand)) : "";
}
var E2E_RESULT = /^\.claudedocs\/e2e-[a-z0-9][a-z0-9._-]*\/result\.md$/;
function isE2eResult(target, lexicalBase, realPrimary) {
  const rel = (below(lexicalBase, target) || below(realPrimary, target)).split(nodePath.sep).join("/");
  if (!E2E_RESULT.test(rel)) return false;
  try {
    const st = lstatSync(target);
    if (!st.isFile() || st.nlink !== 1) return false;
  } catch {
    return false;
  }
  const r = real(target);
  return r !== null && sameDir(r, nodePath.join(realPrimary, ...rel.split("/")));
}
function holdsDeniedWord(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return true;
  }
  if (bytes.includes(0) || bytes[0] === 255 && bytes[1] === 254 || bytes[0] === 254 && bytes[1] === 255) return true;
  const text = bytes.toString("utf8");
  const flat = text.toLowerCase().replace(/[\\/]+/g, "/").replace(/\/(\.\/)+/g, "/");
  return RAW_DENY.some((w) => flat.includes(w));
}
function holdsEnvFile(dir) {
  try {
    return readdirSync(dir).some((n) => /^\.env/i.test(n));
  } catch {
    return false;
  }
}
function readDecision(name, input, env) {
  const ti = input.tool_input;
  const globKey = name === "Glob" ? "pattern" : "glob";
  const keys = name === "Read" ? ["file_path"] : name === "Glob" ? ["pattern", "path"] : ["path", "glob"];
  const problem = readFieldsProblem(ti, keys);
  if (problem) return problem;
  const cwd = typeof input.cwd === "string" && nodePath.isAbsolute(input.cwd) ? input.cwd : null;
  const abs = (p, base) => nodePath.isAbsolute(p) ? nodePath.resolve(p) : base ? nodePath.resolve(base, p) : null;
  const targets = [];
  if (name === "Read") {
    const f = ti.file_path;
    if (typeof f !== "string" || f === "") return deny("read: no file_path");
    targets.push(abs(f, cwd));
  } else {
    const p = ti.path;
    if (typeof p !== "string" || p === "") return deny(`${name.toLowerCase()}: an explicit path is required`);
    const root = abs(p, cwd);
    targets.push(root);
    const g = ti[globKey];
    if (name === "Glob" && (typeof g !== "string" || g === "")) return deny("glob: no pattern");
    if (typeof g === "string" && g !== "" && nodePath.isAbsolute(g)) targets.push(abs(globBase(g), root));
  }
  if (targets.some((t) => t === null)) return deny(`${name.toLowerCase()}: the path cannot be made absolute (the cwd is missing)`);
  const realPrimary = real(env.primary);
  if (!realPrimary) return deny(`${name.toLowerCase()}: the primary checkout cannot be resolved`);
  const lexicalBase = nodePath.resolve(env.primary);
  const keyPaths = [lexicalBase, realPrimary].flatMap((b) => [...ANSWER_KEY_PATHS, ...READ_DENY_DIRS].map((rel) => nodePath.join(b, rel)));
  if (name === "Read" && isE2eResult(targets[0], lexicalBase, realPrimary)) {
    return holdsDeniedWord(targets[0]) ? deny("read: the result file names an answer-key or secret path, or cannot be read") : ok("read-e2e-result");
  }
  for (const t of targets) {
    const r = realResolve(t);
    if (!r) return deny(`${name.toLowerCase()}: the path cannot be resolved`);
    const writtenOk = inReadRoots(t, lexicalBase) || inReadRoots(t, realPrimary);
    if (!writtenOk || !inReadRoots(r, realPrimary)) return deny(`${name.toLowerCase()}: the path is not on the read ALLOW list`);
    if (hasBannedSegment(below(lexicalBase, t) || below(realPrimary, t)) || hasBannedSegment(below(realPrimary, r))) {
      return deny(`${name.toLowerCase()}: the real path holds a banned segment`);
    }
    for (const cand of /* @__PURE__ */ new Set([t, r])) {
      if (keyPaths.some((k) => nested(cand, k))) return deny(`${name.toLowerCase()}: the target holds or is an answer-key path or a denied folder`);
      if (name !== "Read" && holdsEnvFile(cand)) return deny(`${name.toLowerCase()}: the search root holds an env file; search a subfolder`);
    }
  }
  return ok("read-allow-list");
}
function dispositionFilled(text) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^[ \t]{0,3}#{1,6}[ \t]+seat disposition(?:[ \t]+#+)?[ \t]*$/i.test(l));
  return at !== -1 && lines.slice(at + 1).some((l) => l.trim() !== "");
}
function isEditableBrief(text) {
  return isPending(text) && !dispositionFilled(text);
}
function newBriefOk(content, name) {
  if (isSummaryName(name)) return !mentionsReviewLine(content) && !dispositionFilled(content);
  return (reviewLines(content).length === 0 || isPending(content)) && !dispositionFilled(content);
}
function isHeaderlessSummary(name, text) {
  return isSummaryName(name) && reviewLines(text).length === 0 && !dispositionFilled(text);
}
function editResult(source, ti) {
  if (typeof ti.old_string !== "string" || typeof ti.new_string !== "string" || ti.old_string === "" || ti.new_string === "") return null;
  if (ti.new_string.includes("$")) return null;
  const [text, o, n] = [source, ti.old_string, ti.new_string].map((s) => s.replace(/\r\n/g, "\n"));
  if ([text, o, n].some((s) => s.includes("\r"))) return null;
  const parts = text.split(o);
  if (parts.length === 1) return null;
  if (parts.length > 2 && ti.replace_all !== true) return null;
  return ti.replace_all === true ? parts.join(n) : `${parts[0]}${n}${parts.slice(1).join(o)}`;
}
var APPROVE_LABEL = "Yes, approve this brief";
var DECLINE_LABEL = "No, not yet";
var MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
var TAP_PREFIX = "Approve the T3 brief ";
var TAP_NAME_RE = /^Approve the T3 brief ([A-Za-z0-9_][A-Za-z0-9_.-]*\.md) \(content id ([0-9a-f]{64})\) /;
function briefHash(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
}
function briefSummary(text) {
  const found = headerLines(text).filter((line) => /^summary:/i.test(line));
  return found.length === 1 ? found[0].replace(/^summary:/i, "").trim() : "";
}
function tapQuestionText(name, hash, summary) {
  return `${TAP_PREFIX}${name} (content id ${hash}) for the Program Seat? Summary line -> ${summary === "" ? "(none)" : summary} <- end. Your yes lets the seat change its header line to Dave-Reviewed: yes. The brief text does not change.`;
}
function tapQuestion(name, hash, summary) {
  return {
    question: tapQuestionText(name, hash, summary),
    header: "T3 brief",
    multiSelect: false,
    options: [
      { label: DECLINE_LABEL, description: "The brief stays pending." },
      { label: APPROVE_LABEL, description: "The seat may now change the header line to Dave-Reviewed: yes." }
    ]
  };
}
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
function transcriptRoots(env) {
  return env.transcriptRoots ?? [nodePath.join(homedir3(), ".claude-sub2", "projects"), nodePath.join(homedir3(), ".claude", "projects")];
}
function tapLedgerPath(env) {
  return env?.tapLedger ?? nodePath.join(homedir3(), ".claude", "state", "t3-tap-used.jsonl");
}
function ownTranscript(input, env) {
  const tp = input.transcript_path;
  const sid = input.session_id;
  if (typeof tp !== "string" || typeof sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) return null;
  if (fold(nodePath.basename(tp)) !== fold(`${sid}.jsonl`)) return null;
  const r = real(tp);
  if (!r) return null;
  const inside = transcriptRoots(env).some((root) => {
    const rr = real(root);
    if (!rr) return false;
    const rel = nodePath.relative(rr, r);
    return rel !== "" && !rel.startsWith("..") && !nodePath.isAbsolute(rel);
  });
  return inside ? r : null;
}
function usedTapIds(env) {
  const used = /* @__PURE__ */ new Set();
  let text = "";
  try {
    text = readFileSync(tapLedgerPath(env), "utf8");
  } catch (e) {
    return e.code === "ENOENT" ? used : null;
  }
  for (const line of text.split("\n")) {
    try {
      const id = JSON.parse(line).tool_use_id;
      if (typeof id === "string") used.add(id);
    } catch {
    }
  }
  return used;
}
function resultText(block) {
  const c = block.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => isRecord(p) && typeof p.text === "string" ? p.text : "").join("");
  return "";
}
function scanTap(input, env, name, hash, summary) {
  const tp = ownTranscript(input, env);
  if (!tp) return null;
  let text;
  try {
    if (statSync2(tp).size > MAX_TRANSCRIPT_BYTES) return null;
    text = readFileSync(tp, "utf8");
  } catch {
    return null;
  }
  const q = tapQuestion(name, hash, summary);
  const qText = String(q.question);
  const want = canon([q]);
  const asked = /* @__PURE__ */ new Set();
  const lines = text.split("\n");
  for (const line of lines) {
    if (!line.includes(hash) || !line.includes('"AskUserQuestion"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const content = isRecord(o) && isRecord(o.message) ? o.message.content : null;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (isRecord(b) && b.type === "tool_use" && b.name === "AskUserQuestion" && typeof b.id === "string" && isRecord(b.input) && canon(b.input.questions) === want) asked.add(b.id);
    }
  }
  if (asked.size === 0) return { approved: null, open: false, ledgerBad: false };
  const used = usedTapIds(env);
  const prefix = `Your questions have been answered: "${qText}"="${APPROVE_LABEL}"`;
  const answered = /* @__PURE__ */ new Set();
  let approved = null;
  for (const line of lines) {
    if (!line.includes('"tool_result"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(o) || !isRecord(o.message) || !Array.isArray(o.message.content)) continue;
    for (const b of o.message.content) {
      if (!isRecord(b) || b.type !== "tool_result" || typeof b.tool_use_id !== "string" || !asked.has(b.tool_use_id)) continue;
      answered.add(b.tool_use_id);
      if (approved !== null || used === null || used.has(b.tool_use_id)) continue;
      const answers = isRecord(o.toolUseResult) && isRecord(o.toolUseResult.answers) ? o.toolUseResult.answers : null;
      const viaField = answers !== null && answers[qText] === APPROVE_LABEL;
      if (viaField || resultText(b).startsWith(prefix)) approved = b.tool_use_id;
    }
  }
  return { approved, open: [...asked].some((id) => !answered.has(id)), ledgerBad: used === null };
}
function pendingBriefOnDisk(name, env) {
  if (isSummaryName(name)) return { why: "a summary file, which is never a brief" };
  const realPrimary = real(env.primary);
  const advReal = realPrimary ? real(nodePath.join(realPrimary, ".claudedocs", "adversarial")) : null;
  if (!advReal) return { why: "a carrier folder that is missing" };
  const target = nodePath.join(advReal, name);
  try {
    if (lstatSync(target).isSymbolicLink()) return { why: "a link" };
  } catch {
    return { why: "a brief that does not exist" };
  }
  const tr = real(target);
  if (!tr || !sameDir(nodePath.dirname(tr), advReal)) return { why: "a file outside the carrier folder" };
  if (nodePath.basename(tr) !== name) return { why: "a name in another spelling than the file on disk" };
  let text;
  try {
    text = readFileSync(tr, "utf8");
  } catch {
    return { why: "a brief that cannot be read" };
  }
  return isEditableBrief(text) ? { text } : { why: "a brief that is not pending with an empty Seat Disposition" };
}
function onlyReviewLineChanged(before, after) {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  if (a.length !== b.length) return false;
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!/^Dave-Reviewed: pending[ \t]*$/.test(a[i]) || !/^Dave-Reviewed: yes[ \t]*$/.test(b[i])) return false;
    changed++;
  }
  return changed === 1;
}
function tapInputJson(name, text) {
  return JSON.stringify({ questions: [tapQuestion(name, briefHash(text), briefSummary(text))] });
}
function flipDecision(name1, text, after, tool, input, env) {
  if (isChild(input)) return deny(`${tool}: a child call may not approve a brief`);
  if (!onlyReviewLineChanged(text, after)) return deny(`${tool}: a flip to yes may change the Dave-Reviewed line only, and nothing else in the brief`);
  const hash = briefHash(text);
  const scan = scanTap(input, env, name1, hash, briefSummary(text));
  if (scan?.ledgerBad) return deny(`${tool}: the used-tap list cannot be read, so no tap can be checked; tell Dave`);
  if (!scan?.approved) {
    return deny(`${tool}: the flip to yes needs Dave's tap on record in your transcript. Ask Dave with AskUserQuestion, one call, with exactly this input: ${tapInputJson(name1, text)} Then repeat this ${tool.toLowerCase()} once. If Dave already tapped, repeat it once more: the transcript may lag a moment. A tap is used once and covers this text only`);
  }
  return { allow: true, reason: "seat-flips-pending-to-yes-after-tap", tapId: scan.approved, tapBrief: name1, tapHash: hash };
}
function askDecision(input, env) {
  if (isChild(input)) return deny("AskUserQuestion: a child call may not ask Dave; only the seat does");
  const ti = input.tool_input;
  if (otherKey(ti, ["questions"])) return deny("AskUserQuestion: a field outside the closed list");
  const qs = ti.questions;
  if (!Array.isArray(qs) || qs.length < 1 || qs.length > 4 || !qs.every((q) => isRecord(q) && typeof q.question === "string")) {
    return deny("AskUserQuestion: questions is a list of one to four questions, each with a question text");
  }
  const text = JSON.stringify(qs);
  if (text.length > 8e3) return deny("AskUserQuestion: the questions are too long");
  if (namesAnswerKey(text)) return deny("AskUserQuestion: the text names an answer-key path");
  for (const q of qs) {
    const qText = String(q.question);
    if (!qText.startsWith(TAP_PREFIX)) continue;
    const m = TAP_NAME_RE.exec(qText);
    if (!m) return deny("AskUserQuestion: an approval question must name a flat .md brief and its content id");
    if (qs.length !== 1) return deny("AskUserQuestion: ask the approval question alone, as the only question");
    const brief = pendingBriefOnDisk(m[1], env);
    if ("why" in brief) return deny(`AskUserQuestion: the approval question names ${brief.why}`);
    if (canon(q) !== canon(tapQuestion(m[1], briefHash(brief.text), briefSummary(brief.text)))) {
      return deny(`AskUserQuestion: the approval question must match the pending brief on disk: its content id, its Summary line and the canonical options. Ask exactly this input: ${tapInputJson(m[1], brief.text)}`);
    }
  }
  return ok("ask-dave");
}
function sendToUserDecision(input) {
  if (isChild(input)) return deny("send_to_user: a child call may not message Dave; only the seat does");
  const text = JSON.stringify(input.tool_input);
  if (text.length > 8e3) return deny("send_to_user: the message is too long");
  return namesAnswerKey(text) ? deny("send_to_user: the text names an answer-key path") : ok("send-to-user");
}
function writeDecision(name, input, env) {
  const ti = input.tool_input;
  const file = ti.file_path;
  if (typeof file !== "string" || file === "") return deny("write: no file_path");
  if (file.split(/[\\/]/).includes("..")) return deny("write: no .. segment");
  const needsCwd = !nodePath.isAbsolute(file);
  if (needsCwd && (typeof input.cwd !== "string" || !nodePath.isAbsolute(input.cwd))) return deny("write: relative path with no cwd");
  const base = needsCwd ? input.cwd : "";
  const target = nodePath.resolve(base, file);
  const name1 = nodePath.basename(target);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.md$/.test(name1) || hasBannedSegment(name1)) return deny("write: only flat .md files");
  if (isChild(input) && isSummaryName(name1)) return deny("write: a child call may not write a summary file");
  const realPrimary = real(env.primary);
  const advReal = realPrimary ? real(nodePath.join(realPrimary, ".claudedocs", "adversarial")) : null;
  if (!advReal) return deny("write: the carrier folder is missing");
  const parentReal = real(nodePath.dirname(target));
  if (!parentReal || !sameDir(parentReal, advReal)) return deny("write: the file is not directly inside the carrier folder");
  let exists = true;
  try {
    if (lstatSync(target).isSymbolicLink()) return deny("write: the target is a link");
  } catch {
    exists = false;
  }
  if (!exists) {
    if (name === "Edit") return deny("edit: the file does not exist");
    const content = ti.content;
    if (typeof content !== "string") return deny("write: no content text");
    return newBriefOk(content, name1) ? ok("write-new-brief") : deny("write: a new brief holds no header review line or exactly Dave-Reviewed: pending, a new summary file holds no review line, and neither holds a filled Seat Disposition; the flip to yes is a change of a pending brief, after Dave's tap");
  }
  const targetReal = real(target);
  if (!targetReal || !sameDir(nodePath.dirname(targetReal), advReal)) return deny("write: the real path is outside the carrier folder");
  const diskName = nodePath.basename(targetReal);
  let text;
  try {
    text = readFileSync(targetReal, "utf8");
  } catch {
    return deny("write: the file cannot be read");
  }
  const summary = isHeaderlessSummary(name1, text);
  if (isSummaryName(name1) && !summary) return deny("write: a summary file is never a brief; it may hold no Dave-Reviewed line and no Seat Disposition");
  if (!summary && !isEditableBrief(text)) {
    if (dispositionFilled(text)) return deny("write: the Seat Disposition is filled");
    if (reviewLines(text).length === 0) return deny("write: no header block holds a Dave-Reviewed line, and only a -summary.md or -summaryN.md file can change without one");
    return deny("write: the header is not Dave-Reviewed: pending");
  }
  if (name === "Edit" && typeof ti.new_string === "string" && ti.new_string.includes("$")) {
    return deny('edit: new_string holds a dollar sign (the Edit tool may expand "$`", "$\'" and "$&" into other parts of the file); write the whole file with Write');
  }
  const after = name === "Write" ? typeof ti.content === "string" ? ti.content : null : editResult(text, ti);
  if (after === null) {
    return deny(`${name.toLowerCase()}: the new text cannot be computed (strings missing, not found or not unique, an empty new_string or a lone CR); write the whole file with Write`);
  }
  if (summary) {
    return !mentionsReviewLine(after) && !dispositionFilled(after) ? ok("write-summary") : deny(`${name.toLowerCase()}: a summary file holds no Dave-Reviewed line and no Seat Disposition`);
  }
  if (isEditableBrief(after)) {
    const scan = scanTap(input, env, diskName, briefHash(text), briefSummary(text));
    if (scan?.open) {
      return deny(`${name.toLowerCase()}: a tap question for this text is open; wait for Dave's answer before you change the brief`);
    }
    if (!scan && isChild(input)) {
      return deny(`${name.toLowerCase()}: a child call may not change a pending brief when the guard cannot read the transcript for an open tap question; the seat makes this change`);
    }
    return ok("write-pending-brief");
  }
  if (isApproved(after) && !dispositionFilled(after)) return flipDecision(diskName, text, after, name, input, env);
  return deny(`${name.toLowerCase()}: the new text must keep one header line Dave-Reviewed: pending (the seat may change it to yes, a child may not) and an empty Seat Disposition`);
}
var KEY_TEXTS = [...ANSWER_KEY_PATHS, "2026-11-01-pr-review-dataset.json"].map((s) => s.toLowerCase());
function namesAnswerKey(text) {
  const flat = text.toLowerCase().replace(/[\\/]+/g, "/").replace(/\/(\.\/)+/g, "/");
  return KEY_TEXTS.some((k) => flat.includes(k));
}
var otherKey = (ti, keys) => Object.keys(ti).some((k) => !keys.includes(k));
var optionalText = (v) => v === void 0 || typeof v === "string";
function agentDecision(ti) {
  if (otherKey(ti, AGENT_KEYS)) return deny("agent: a field outside the closed list (isolation is never allowed)");
  const { prompt, description, name, model, subagent_type: type, run_in_background: background } = ti;
  if (typeof prompt !== "string" || !optionalText(description) || !optionalText(name)) return deny("agent: the prompt, description or name is not text");
  if (background !== void 0 && typeof background !== "boolean") return deny("agent: run_in_background is not true or false");
  if (model !== void 0 && !(typeof model === "string" && MODELS.has(model))) return deny("agent: the model is opus, fable or sonnet");
  if (type !== void 0 && !(typeof type === "string" && AGENT_TYPES.has(type))) return deny("agent: the agent type is not on the list");
  if (namesAnswerKey(prompt) || namesAnswerKey(String(description ?? ""))) return deny("agent: the text names an answer-key path");
  return ok("agent");
}
function skillDecision(ti) {
  if (otherKey(ti, SKILL_KEYS)) return deny("skill: a field outside the closed list");
  if (typeof ti.skill !== "string" || !SKILL_NAMES.has(ti.skill)) return deny("skill: the name is not on the list");
  if (!optionalText(ti.args)) return deny("skill: args is not text");
  if (String(ti.args ?? "").includes("`")) return deny("skill: args holds a backtick (command syntax)");
  return namesAnswerKey(String(ti.args ?? "")) ? deny("skill: args names an answer-key path") : ok("skill");
}
function decide(input, env) {
  try {
    if (!isRecord(input)) return deny("payload is not an object");
    const name = input.tool_name;
    if (typeof name !== "string" || name === "") return deny("no tool name");
    if (!isRecord(input.tool_input)) return deny("no tool input");
    if (typeof env?.primary !== "string" || env.primary === "") return deny("the primary checkout is unknown");
    switch (name) {
      case "ToolSearch":
        return ok("tool-search");
      // it only loads a tool schema; the loaded tool is guarded when it is called (Dave's tap, seat word 2026-12-05)
      case "Bash":
      case "PowerShell":
        return shellDecision(input, env);
      case "Read":
      case "Glob":
      case "Grep":
        return readDecision(name, input, env);
      case "Write":
      case "Edit":
        return writeDecision(name, input, env);
      case "Agent":
        return agentDecision(input.tool_input);
      case "Skill":
        return skillDecision(input.tool_input);
      case "AskUserQuestion":
        return askDecision(input, env);
      case "mcp__t3-code__send_to_user":
        return sendToUserDecision(input);
      default:
        return MCP_ALLOW.has(name) ? ok("mcp-read-only") : deny(`tool not on the list: ${name.slice(0, 60)}`);
    }
  } catch (e) {
    return deny(`guard error: ${e.message.slice(0, 80)}`);
  }
}
function payloadKeyNames(input) {
  if (!isRecord(input)) return { keys: [], transcriptShape: false };
  const tp = input.transcript_path;
  const sid = input.session_id;
  const transcriptShape = typeof tp === "string" && typeof sid === "string" && sid !== "" && /[\\/]/.test(tp) && tp.endsWith(`${sid}.jsonl`);
  return { keys: Object.keys(input).sort(), transcriptShape };
}
function logPayloadKeys(input, decision) {
  const shape = payloadKeyNames(input);
  const tool = isRecord(input) && typeof input.tool_name === "string" ? input.tool_name.slice(0, 80) : "";
  const dir = nodePath.join(homedir3(), ".claude", "logs");
  mkdirSync2(dir, { recursive: true });
  appendFileSync2(nodePath.join(dir, "t3-payload-keys.jsonl"), JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), hook: HOOK, tool, decision, ...shape }) + "\n");
}
function denyOutput(reason) {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `t3-advisory-guard: ${reason}. The T3 seat is read-only; it writes briefs to .claudedocs/adversarial/ and sends them with t3-to-seat.mjs.`
    }
  });
}
function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    console.log(denyOutput("unreadable payload"));
    return;
  }
  const gEnv = { primary: nodePath.join(homedir3(), "continuous-claude") };
  const d = decide(input, gEnv);
  try {
    logPayloadKeys(input, d.allow ? "allow" : "deny");
  } catch {
  }
  if (!d.allow) {
    try {
      logGuardDecision(HOOK, input, "deny", d.reason);
    } catch {
    }
    console.log(denyOutput(d.reason));
    return;
  }
  if (d.tapId) {
    try {
      const ledger = tapLedgerPath(gEnv);
      mkdirSync2(nodePath.dirname(ledger), { recursive: true });
      appendFileSync2(ledger, JSON.stringify({ tool_use_id: d.tapId, brief: d.tapBrief ?? "", hash: d.tapHash ?? "", at: (/* @__PURE__ */ new Date()).toISOString() }) + "\n");
    } catch {
      console.log(denyOutput("the tap could not be recorded as used"));
      return;
    }
  }
  try {
    logGuardDecision(HOOK, input, "allow", d.reason);
  } catch {
  }
  console.log("{}");
}
function isDirectRun() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isDirectRun()) {
  try {
    main();
  } catch (e) {
    try {
      logGuardError(HOOK, e);
    } catch {
    }
    console.log(denyOutput("guard error"));
  }
}
export {
  AGENT_TYPES,
  ANSWER_KEY_PATHS,
  APPROVE_LABEL,
  SKILL_NAMES,
  briefHash,
  briefSummary,
  decide,
  dispositionFilled,
  hasBannedSegment,
  isEditableBrief,
  payloadKeyNames,
  tapLedgerPath,
  tapQuestion,
  tapQuestionText
};
