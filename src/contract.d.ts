/**
 * The boundary between the extension process (src/server) and the canvas (src/ui).
 * All paths are workspace-relative with "/" separators. All lines are 1-based and inclusive.
 * Every URL lives under an unguessable prefix: http://127.0.0.1:<port>/<token>/
 * Errors are { error: { code: ErrorCode, message: string } } with a 4xx or 5xx status.
 */
export type Lang = "ja" | "en";
export type ErrorCode = "not_found" | "outside_workspace" | "bad_request" | "send_failed" | "internal"
  | "not_git" | "gh_missing" | "gh_auth" | "gh_no_access" | "azdo_auth" | "azdo_no_access" | "revision_missing" | "comment_failed";

export interface LineRange { start: number; end: number }
export interface Selection extends LineRange { path: string }
export type FileFocus = Selection | { path: string; start?: never; end?: never };

/** POST api/scope Scope -> Workspace. */
export type Scope = { kind: "all" } | { kind: "pr"; number: number } | { kind: "commit"; sha: string };
export type Change = {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  from?: string;
};
export type View =
  | { kind: "all" }
  | { kind: "pr"; number: number; title: string; base: string; head: string; changes: Change[] }
  | { kind: "commit"; title: string; base: string | null; head: string; changes: Change[] };

/** GET api/scopes?kind=pr|commit -> ScopeOption[]. */
export type ScopeOption =
  | { kind: "pr"; number: number; title: string; author: string; date: string }
  | { kind: "commit"; sha: string; title: string; author: string; date: string };

/** A removed mark sits after start (0 = before line 1), with end === start. */
export interface Mark extends LineRange { kind: "added" | "modified" | "removed" }

/** GET api/comments. Empty for { kind: "all" }. */
export interface CommentList {
  threads: CommentThread[];
  /** Head lines cannot be placed in the open revision. */
  moved: boolean;
}
export interface CommentThread {
  id: string;
  url: string | null;
  path: string | null;
  file: string | null;
  range: LineRange | null;
  side: "head" | "base";
  resolved: boolean | null;
  outdated: boolean;
  canReply: boolean;
  canResolve: boolean;
  comments: { author: string; date: string; html: string }[];
}
/** POST api/comments/reply { id, text } -> { ok: true }
 * POST api/comments/resolve { id, resolved } -> { ok: true } */

/** GET api/workspace, and the response of POST api/workspace { root: string } (absolute path). */
export interface Workspace {
  root: string;
  name: string;
  isGit: boolean;
  /** In a revision, includes head files and deleted paths. Changed paths are never capped. */
  files: string[];
  view: View;
  /** True when the file list hit its cap. */
  truncated: boolean;
  /** What open_canvas or open_file asked to show, if anything. */
  focus: FileFocus | null;
}

/** GET api/file?path= */
export type FileView =
  | { kind: "code"; path: string; language: string; languageLabel: string; bytes: number;
      /** False when the file was too large to tokenize; every token then uses style 0. */
      highlighted: boolean;
      styles: TokenStyle[];
      /** lines[i] is a list of [styleIndex, text]. Concatenated text is the exact source line without its newline. */
      lines: [number, string][][];
      marks: Mark[];
      deleted: boolean;
      /** Sanitized Markdown HTML, or null when unavailable. */
      preview: string | null;
      /** False for data languages such as JSON, YAML and HCL. */
      hasCallGraph: boolean }
  | { kind: "binary" | "too-large"; path: string; bytes: number };

export interface TokenStyle { light: string; dark: string; italic?: true; bold?: true }

/** GET api/links?path= -> CodeLink[], sorted by position. Names without exactly one known definition are absent. */
export interface CodeLink {
  line: number;
  /** 0-based UTF-16 columns within the line; end is exclusive. */
  start: number;
  end: number;
  target: { path: string; line: number; name: string; kind: "function" | "method" | "class" | "type" };
  certainty: CallEdge["certainty"];
}

/** GET api/callgraph?path= */
export type CallGraph =
  | { kind: "unsupported"; path: string; language: string }
  | { kind: "graph"; path: string; language: string;
      center: FileCard;
      /** Other files that call into center, and other files center calls. A file may be in both. */
      callers: FileCard[];
      callees: FileCard[];
      edges: CallEdge[];
      /** Calls in center with no definition in the workspace: libraries, builtins, or ambiguous names. */
      unresolvedCalls: number;
      /** Files parsed for this graph; truncated when the index hit its cap. */
      indexedFiles: number;
      truncated: boolean };

/** Functions sorted by line. Outer cards list only functions connected to center. */
export interface FileCard { path: string; functions: FunctionNode[] }
export interface FunctionNode {
  /** `${path}#${name}@${line}` */
  id: string;
  name: string;
  /** "module" is the pseudo-function that owns top-level calls. */
  kind: "function" | "method" | "class" | "module";
  line: number;
  endLine: number;
}
export interface CallEdge {
  from: string;
  to: string;
  /** Call-site lines, in the file of `from`. */
  lines: number[];
  /** "resolved": same file or an imported file. "name-match": the only definition with that name in the workspace. */
  certainty: "resolved" | "name-match";
}

/** POST api/ask -> { ok: true } once the message is accepted by the session. */
export interface AskRequest { selection: Selection; question: Question; lang: Lang }
export type Question = { kind: "preset"; id: string } | { kind: "free"; text: string };

/** POST api/selection { selection: Selection | null } -> { ok: true }. Lets the agent read what the user selected. */

/** GET api/prefs, POST api/prefs (Partial<Prefs>) -> Prefs. Stored on disk: the port, and so localStorage, changes per launch. */
export interface Prefs { lang: Lang | null; sidebarPinned: boolean; sidebarWidth: number; askMinimized: boolean }

/** GET events: Server-Sent Events, each `data:` is a ServerEvent. */
export type ServerEvent = { type: "focus"; selection: FileFocus } | { type: "workspace-changed" };
