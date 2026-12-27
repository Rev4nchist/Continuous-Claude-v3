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
function maskSecrets(text) {
  return MASKS.reduce((acc, [re, to]) => acc.replace(re, to), text);
}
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

// src/handoff-due-gate.ts
import { spawnSync } from "child_process";
import * as fs3 from "fs";
import * as path3 from "path";

// src/shared/breakpoint.ts
import * as path from "path";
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
var SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,79}$/;
var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var oneLine = (s) => s.replace(/\s+/g, " ").trim();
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
function parseTranscriptTail(text) {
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
      typed.push({ at: typeof o.timestamp === "string" ? o.timestamp : "", text: cut(oneLine(body), TYPED_CUT) });
    }
  }
  return { decisions, typed: typed.slice(-MAX_TYPED) };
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
function breakpointPath(home, sessionId) {
  if (typeof sessionId !== "string" || !SAFE_SESSION_ID.test(sessionId)) return null;
  return path.join(home, ".claude", "state", "breakpoint", `${sessionId}.md`);
}
var FRESH_MS = 10 * 60 * 1e3;

// src/shared/precompact-signals.ts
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
var SCAN_CHUNK_BYTES = 8 * 1024 * 1024;
var MAX_RECORD_BYTES = 16 * 1024 * 1024;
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

// src/shared/handoff-due.ts
import * as fs2 from "fs";
import * as path2 from "path";
var STOP_MS = 10 * 60 * 1e3;
var STOP_TOKENS = 6e4;
var CEILING_MARGIN = 1e4;
var AUTO_WINDOW = 4e5;
var CYCLE_FRESH_MS = 15 * 60 * 1e3;
var BEFORE_STOP_MS = 10 * 60 * 1e3;
var CYCLE_PHASES = /* @__PURE__ */ new Set(["handoff", "ready", "compacting", "resuming"]);
var SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;
function handoffVerdict(f) {
  const pass = (reason) => ({ stop: false, reason });
  if (f.headless) return pass("headless");
  if (f.cycleOpen) return pass("cycle-open");
  if (f.window === null) return pass("no-window");
  if (f.ctx === null) return pass("no-context");
  if (f.fresh) return pass("handoff-there");
  if (f.ctx >= f.limit - CEILING_MARGIN) return pass("ceiling");
  if (f.due && f.now - f.due.since >= STOP_MS) return pass("time");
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
var MODELS_1M = /opus-(4-[678]|5)|sonnet-(4-6|5)|haiku-5|fable-5|mythos-5/;
var limitFor = (model) => model && MODELS_1M.test(model) ? 1e6 : 2e5;
var isHeadless = (entrypoint, env) => String(env.CLAUDE_CODE_ENTRYPOINT || entrypoint || "").startsWith("sdk") && env.CCV3_HANDOFF_HEADLESS !== "1";
var readJson = (file) => {
  try {
    return JSON.parse(fs2.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
var duePath = (home, sid) => SAFE_ID.test(sid) ? path2.join(home, ".claude", "state", "handoff-due", `${sid}.json`) : null;
function readDue(home, sid, nowMs) {
  const file = duePath(home, sid);
  const d = file ? readJson(file) : null;
  return d && typeof d.since === "number" && typeof d.ctx === "number" && nowMs - d.since < 60 * 60 * 1e3 ? d : null;
}
function writeDue(home, sid, due) {
  const file = duePath(home, sid);
  if (!file) return;
  fs2.mkdirSync(path2.dirname(file), { recursive: true });
  fs2.writeFileSync(file, JSON.stringify(due));
  fs2.rmSync(toldPath(file), { force: true });
}
var toldPath = (file) => `${file}.told`;
function clearDue(home, sid) {
  const file = duePath(home, sid);
  if (!file) return;
  fs2.rmSync(file, { force: true });
  fs2.rmSync(toldPath(file), { force: true });
}
function cycleOpen(home, sid, nowMs) {
  if (!SAFE_ID.test(sid)) return false;
  const s = readJson(path2.join(home, ".claude", "state", "ctx-cycle", `${sid}.json`));
  return !!s && CYCLE_PHASES.has(String(s.phase)) && nowMs - Number(s.phaseAt) < CYCLE_FRESH_MS;
}
function yamlFiles(dir, out = []) {
  let entries;
  try {
    entries = fs2.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path2.join(dir, e.name);
    if (e.isDirectory()) yamlFiles(full, out);
    else if (/\.ya?ml$/i.test(e.name) && !e.name.startsWith("auto-handoff-")) out.push(full);
  }
  return out;
}
function freshHandoff(roots, sid, sinceMs) {
  const sid8 = sid.slice(0, 8);
  for (const root of new Set(roots)) {
    for (const file of yamlFiles(path2.join(root, "thoughts", "shared", "handoffs"))) {
      try {
        if (fs2.statSync(file).mtimeMs < sinceMs) continue;
        if (path2.basename(file).includes(sid8) || fs2.readFileSync(file, "utf8").includes(`session_id: ${sid}`)) return file;
      } catch {
      }
    }
  }
  return null;
}
var freshSince = (due, nowMs) => due?.since ?? nowMs - BEFORE_STOP_MS;
function withHandoff(breakpoint, file) {
  const block = `## Handoff of this session
Read ${file} now and go on from it. Do not run resume_handoff. Ask Dave nothing.
`;
  const rest = breakpoint.replace(/## Handoff of this session\n[^\n]*\n/g, "");
  const at = rest.indexOf("\n## ");
  return at < 0 ? `${rest}${block}` : `${rest.slice(0, at + 1)}${block}${rest.slice(at + 1)}`;
}
var q = (s) => JSON.stringify(s.replace(/\s+/g, " ").trim().slice(0, 300));
var list = (name, items) => `${name}:${items.length ? `
${items.map((i) => `  - ${q(i)}`).join("\n")}` : " []"}`;
function fallbackYaml(f) {
  return [
    "---",
    "session: general",
    `session_id: ${f.sessionId}`,
    `date: ${f.date}`,
    "status: partial",
    "outcome: PARTIAL_MINUS",
    "notion: pending",
    `project: ${q(path2.basename(f.repo ?? "") || "unknown")}`,
    `repo: ${q(f.repo ?? "")}`,
    `branch: ${q(f.branch ?? "")}`,
    "priority: Mid",
    `notion_title: ${q(`[Code\u2192Next session] automatic compact of ${f.sessionId.slice(0, 8)} \u2014 ${f.date}`)}`,
    "written_by: code, at an automatic compact with no handoff",
    "---",
    "",
    `goal: ${q(f.goal)}`,
    `now: ${q(f.now)}`,
    list("done_this_session", f.done),
    list("decisions", f.decisions),
    list("next", f.next),
    list("files", f.files),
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
function workOf(tail) {
  const work = { last: "", done: [], open: [], files: [] };
  const files = /* @__PURE__ */ new Set();
  for (const line of tail.split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e.type !== "assistant" || e.isSidechain || !Array.isArray(e.message?.content)) continue;
      for (const b of e.message.content) {
        if (b.type === "text" && b.text?.trim()) work.last = b.text;
        if (b.type !== "tool_use") continue;
        if (/^(Edit|Write|NotebookEdit)$/.test(b.name ?? "") && b.input?.file_path) files.add(b.input.file_path);
        const list2 = /TodoWrite|update_plan/.test(b.name ?? "") ? b.input?.todos ?? b.input?.items : null;
        if (!Array.isArray(list2)) continue;
        const items = list2;
        work.done = items.filter((t) => t.status === "completed").map((t) => String(t.content));
        work.open = items.filter((t) => t.status !== "completed").map((t) => String(t.content));
      }
    } catch {
    }
  }
  work.files = [...files];
  return work;
}
var readSettings = (file) => {
  try {
    return JSON.parse(fs3.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
var gitLines = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 3e3, windowsHide: true });
  return r.status === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [];
};
function writeFallback(input, deps, nowMs) {
  const sid = String(input.session_id);
  const cwd = input.cwd || process.cwd();
  const work = workOf(deps.tail ?? "");
  const typed = deps.tail ? parseTranscriptTail(deps.tail) : { decisions: [], typed: [] };
  const bp = breakpointPath(deps.home, sid);
  let lanes = [];
  try {
    lanes = bp ? (fs3.readFileSync(bp, "utf8").split("## Lanes held\n")[1]?.split("\n## ")[0] ?? "").split("\n").filter(Boolean) : [];
  } catch {
  }
  const at = new Date(nowMs).toISOString();
  const file = path3.join(cwd, "thoughts", "shared", "handoffs", "general", `${at.slice(0, 10)}_${at.slice(11, 16).replace(":", "-")}_${sid.slice(0, 8)}_auto-compact.yaml`);
  fs3.mkdirSync(path3.dirname(file), { recursive: true });
  fs3.writeFileSync(file, fallbackYaml({
    sessionId: sid,
    date: at.slice(0, 10),
    repo: gitLines(cwd, ["rev-parse", "--show-toplevel"])[0] ?? cwd,
    branch: gitLines(cwd, ["branch", "--show-current"])[0] ?? "",
    goal: typed.typed[0]?.text ?? "See the transcript: no typed line in its tail",
    now: work.last || "Go on with the running task",
    done: work.done,
    next: [...work.open, ...lanes],
    decisions: typed.decisions.map((d) => `${d.question} -> ${d.answer}`),
    files: [.../* @__PURE__ */ new Set([...work.files, ...gitLines(cwd, ["status", "--porcelain"])])].slice(0, 40)
  }));
  return file;
}
function nameHandoff(home, sid, handoff, nowMs) {
  const bp = breakpointPath(home, sid);
  if (!bp) return;
  let old = null;
  let stat = null;
  try {
    stat = fs3.statSync(bp);
    old = fs3.readFileSync(bp, "utf8");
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
  fs3.mkdirSync(path3.dirname(bp), { recursive: true });
  fs3.writeFileSync(bp, withHandoff(base, handoff.split(path3.sep).join("/")));
  if (recent && stat) fs3.utimesSync(bp, stat.atime, stat.mtime);
}
function handoffClear(input, home) {
  clearDue(home, String(input.session_id ?? ""));
}
function handoffGate(input, deps) {
  const sid = String(input.session_id ?? "");
  const now = deps.now ?? Date.now();
  if (!duePath(deps.home, sid)) return { stop: false, first: false };
  const cwd = input.cwd || process.cwd();
  const projectDir = deps.env.CLAUDE_PROJECT_DIR || cwd;
  const { model, entrypoint } = sessionFactsOf(deps.tail ?? "");
  const window = windowFrom(deps.env, [
    readSettings(path3.join(projectDir, ".claude", "settings.local.json")),
    readSettings(path3.join(projectDir, ".claude", "settings.json")),
    readSettings(path3.join(deps.home, ".claude", "settings.json"))
  ], model);
  const due = readDue(deps.home, sid, now);
  const verdict = handoffVerdict({
    headless: isHeadless(entrypoint, deps.env),
    cycleOpen: cycleOpen(deps.home, sid, now),
    window,
    ctx: deps.tail ? contextTokensOf(deps.tail) : null,
    limit: limitFor(model),
    due,
    fresh: freshHandoff([cwd, projectDir], sid, freshSince(due, now)),
    now
  });
  if (verdict.stop) {
    if (!due && verdict.due) writeDue(deps.home, sid, verdict.due);
    return { stop: true, first: !due };
  }
  if (["headless", "cycle-open", "no-window", "no-context"].includes(verdict.reason)) {
    clearDue(deps.home, sid);
    return { stop: false, first: false };
  }
  return {
    stop: false,
    first: false,
    after: () => {
      clearDue(deps.home, sid);
      const handoff = freshHandoff([cwd, projectDir], sid, freshSince(due, now)) ?? writeFallback(input, deps, now);
      nameHandoff(deps.home, sid, handoff, now);
    }
  };
}
export {
  handoffClear,
  handoffGate,
  sessionFactsOf
};
