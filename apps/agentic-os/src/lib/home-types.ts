/**
 * The types of Home (card app-home-page, step 2): what waits for Dave now, and one line for each section of the app.
 * Types and fixed lists only: no server code, no function. The builder of the list is home-items.ts, the sentence is home-sentence.ts.
 *
 * Two halves. HomeView, with `masked_since` beside it (HomeAnswer), is the answer of GET /api/home: names with an underscore, times as ISO text in UTC, no full session id, no path, no head sha.
 * HomeSources is what the server read, before the join: times as epoch milliseconds, and heads and numbers in the clear. It never leaves the server.
 */

export const HOME_GROUPS = ['question', 'merge', 'todo', 'stall', 'old'] as const;
export const HOME_SECTIONS = ['lanes', 'sessions', 'pulls', 'seat', 'projects', 'spend', 'clock'] as const;
export type HomeGroupKey = (typeof HOME_GROUPS)[number];
export type HomeSectionKey = (typeof HOME_SECTIONS)[number];
/** Data that is older than this is not "now": the line that shows it says its time. Another program writes the feed of the pull requests every 15 minutes. */
export const DATA_NOW_MS = 5 * 60_000;

// ---------------------------------------------------------------- the answer

export type HomeItem = {
  /** From the row, never from its place in the list: `ask:`, `dialog:`, `lane:`, `land:`, `remind:`, `stall:`, `finish:`, `typed:` or the id that the seat typed. */
  id: string;
  kind: HomeGroupKey;
  section: HomeSectionKey;
  /** The board key or the project of the session. Null is unknown, and unknown counts as private for an AI tool. */
  project: string | null;
  /**
   * The one board whose words this item holds. Null: words of more than one board, or not known, as for each question and dialog of a session.
   * Null counts as private for an AI tool that may see one board only.
   */
  words_of: string | null;
  sentence: string;
  /**
   * True: the whole of `sentence` is the words of a person or a session. False: code built it, and it can still hold a typed name (a title, a branch, a
   * session). So code never builds an action from a text of the answer, and an AI tool treats each one as data.
   */
  typed: boolean;
  since: string | null;
  /** True: the item is at least this old, because the read did not reach its start. */
  since_at_least: boolean;
  certainty: 'sure' | 'guessed';
  detail: string | null;
  /** What the session or the seat recommends. Null: it gave none, and nobody writes one for it. */
  recommend: string | null;
  /** The session where Dave answers. Two fields: the mask can take a handle for a listed number, and then the name must stay whole. */
  answer_in: { name: string | null; handle: string } | null;
  when: 'now' | 'later' | null;
  condition: string | null;
  source: string;
  /** The time of the read, or the time of the data when another program wrote the file. */
  source_at: string | null;
  /** What the page opens. Null: nothing, for example when the mask changed the id. The page builds the address. */
  opens: { section: HomeSectionKey; ref: string | null } | null;
};

export type HomeGroup = {
  key: HomeGroupKey;
  /** ok: all its sources were read whole. part: something is missing. failed: no source that gives items was read. */
  state: 'ok' | 'part' | 'failed';
  /**
   * The time of the data: the oldest one of the sources that give items to this group. When a source failed, its last good read. Null: not since the
   * server started.
   */
  last_ok: string | null;
  /** The number of `items`, and null when the state is failed. Never 0 for "not known". */
  count: number | null;
  items: HomeItem[];
  /** Only in an old list (home-old.ts), where no group is `ok`: this one was read whole at `read_at`. */
  whole_then?: true;
};

export type HomeSection = {
  key: HomeSectionKey;
  /** One fact. "not checked since 15:10" or "not checked yet" when it was not read. */
  line: string;
  state: 'not_checked' | 'question' | 'merge' | 'stall' | 'plain';
  /** What the numbers cover, for example "3 boards". Null: nothing to add. */
  scope: string | null;
  at: string | null;
  more: string[];
  /** The ids of the items of this section, all groups. Each one stands in `groups`. */
  items: string[];
};

export type HomeView = {
  read_at: string;
  groups: HomeGroup[];
  sections: HomeSection[];
  sentence: string;
  sources: { total: number; ok: number };
  /** One row for each source that was not read whole. Fixed words: no path, no text of an error. */
  problems: { name: string; text: string }[];
  /** What does not report at all, for example the sessions of another account. */
  silent: string[];
};

/**
 * The answer that leaves the server. `masked_since`: since when the present list of protected ids is in use. A new time tells the page that a text which it
 * kept has passed an older mask only. It is a time and nothing else: it says nothing about the list.
 *
 * `reading_again`: true when this is the list of `read_at` and not one of now, because the new read is not there yet (home-old.ts). Then no group is `ok`.
 * `age_ms`: the time from the start of its read to this answer, by the clock of the server. The clock of a phone can be another one.
 */
export type HomeAnswer = HomeView & { masked_since: string; reading_again: boolean; age_ms: number };

// ---------------------------------------------------------------- the sources

/** One read. `partial`: it was read, but something is missing, so its rows are "at least" and an empty list proves nothing. */
export type HomeRead<T> = { ok: true; value: T; atMs: number; partial: boolean } | { ok: false; lastOkMs: number | null };

/** An open ask of a session (the brief of its state file). One row for each open ask, not one for each session. */
export type HomeAsk = {
  sid8: string;
  /** The name of the session, without its handle. Null: it has none. */
  session: string | null;
  project: string | null;
  text: string;
  recommend: string | null;
  sinceMs: number | null;
  /** The last sign of life of the session. Over 24 hours ago: the ask is old, never gone. */
  lastSignMs: number;
};

/** The flag "a dialog is open", which holds no text. `questions`: how many questions the dialog holds, 1 to 4. Null: not known. */
export type HomeDialog = { sid8: string; session: string | null; project: string | null; certainty: 'sure' | 'guessed'; sinceMs: number | null; questions: number | null };

/** A lane in the column Waiting on Dave, on any board. */
export type HomeLaneAsk = {
  board: string;
  lane: string;
  title: string;
  ask: string;
  sinceMs: number | null;
  atLeast: boolean;
  holderSid8: string | null;
};

/** A row that the seat typed (WaitingItem of the group open-taps). `untilMs` comes from code only. */
export type HomeTyped = {
  id: string;
  text: string;
  recommend: string | null;
  kind: 'question' | 'todo' | null;
  when: 'now' | 'later' | null;
  condition: string | null;
  untilMs: number | null;
};

/** A Finish Line entry with no decision. */
export type HomeFinish = { id: string; question: string; recommend: string | null };

/** An open pull request of the feed. */
export type HomePull = {
  pr: number;
  /** The head of the feed, lower case. Null when the feed has none. */
  head: string | null;
  draft: boolean;
  ready: boolean | null;
  /** The lane, only when the join is sure (exactly one). */
  lane: { id: string; title: string } | null;
  branch: string | null;
};

/** The newest open Land question per repo and number, at most 7 days old. Repo and full head in lower case. */
export type HomeLandAsk = { repo: string; pr: number; head: string; atMs: number };

/** A tap from the log or a Land yes from the store. Each has the full head (40 hex, lower case). */
export type TapAnswer = { step: string; repo: string; pr: number; head: string; label: string; atMs: number };

/** A lane reminder that is due. */
export type HomeReminder = { board: string; lane: string; title: string; dueMs: number | null };

export type HomeStall = {
  kind: 'ci-failed' | 'lease-ran-out' | 'waits-on-seat' | 'start-no-end' | 'pr-green';
  subject: string;
  /** The board of the lane, or null for a pull request stall or when not known. */
  board: string | null;
  sentence: string;
  certainty: 'sure' | 'guessed';
  sinceMs: number | null;
};

/** The numbers behind the seven lines. Each one fails alone. */
export type HomeFacts = {
  lanes: HomeRead<{ boards: number; inProgress: number; next: number; blocked: number; later: number }>;
  sessions: HomeRead<{ live: number; working: number; quiet: number }>;
  pulls: HomeRead<{ open: number; landedToday: number | null }>;
  seat: HomeRead<{ live: boolean; unread: number | null; compactsIn24h: number }>;
  projects: HomeRead<{ total: number; open: number; done: number; noEnd: number }>;
  spend: HomeRead<{ weekPct: number; resetsAtMs: number | null }>;
  clock: HomeRead<{ kind: 'park-end' | 'reminder' | 'job' | 'lease-end' | 'feed-refresh'; label: string; atMs: number }[]>;
};

export type HomeSources = {
  nowMs: number;
  /** The repo of the feed in lower case ("owner/name"). An answer closes rows of its own repo only. */
  feedRepo: string;
  asks: HomeRead<HomeAsk[]>;
  dialogs: HomeRead<HomeDialog[]>;
  laneAsks: HomeRead<HomeLaneAsk[]>;
  typed: HomeRead<HomeTyped[]>;
  /** The rows of the seat from an earlier day ("2026-12-24"), when there are none of today. `typed` is a failed read then, and these rows are old marks. */
  olderTyped: { day: string; rows: HomeTyped[] } | null;
  finish: HomeRead<HomeFinish[]>;
  pulls: HomeRead<HomePull[]>;
  landAsks: HomeRead<HomeLandAsk[]>;
  /** The list of the feed is fresh, not cut and has a time: a number that it does not hold is not open any more. */
  pullListWhole: boolean;
  /** `pulls.atMs` is the time of the feed. False: the feed gave no time, or one in the future, and `atMs` is only the time of the read. */
  pullTimeKnown: boolean;
  taps: HomeRead<TapAnswer[]>;
  reminders: HomeRead<HomeReminder[]>;
  stalls: HomeRead<HomeStall[]>;
  facts: HomeFacts;
  silent: string[];
};
