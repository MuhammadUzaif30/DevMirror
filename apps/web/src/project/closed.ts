import type { FlowGap, FlowGapCode, ProjectOverview } from "@devmirror/shared";

/**
 * A server that DevMirror cannot look into: it is written in another language, or it is not in
 * the repository. What the pages ask it for is known. What it does with that is not, and the
 * page says so in the same words everywhere.
 */
export interface Closed {
  /** "Java server" */
  name: string;
  /** Why nothing of it is shown: "DevMirror can't read Java yet". */
  why: string;
  isHere: boolean;
  /** Where it is, and what it is made with. Empty: it is not known. */
  about: string;
}

type Reason = Pick<FlowGap, "code" | "sentence">;

/** The requests that end at such a server. Others go to another website, or nobody knows where. */
const ENDS: ReadonlySet<FlowGapCode> = new Set(["unsupported_backend", "no_backend"]);
export const isEnd = (gap: Pick<FlowGap, "code"> | null | undefined) =>
  gap != null && ENDS.has(gap.code);

/** What the reason says: "Java backend, not supported yet. The trace stops at the server." */
const languageIn = ({ sentence }: Reason) => /^(\S.{0,40}?) backend, /.exec(sentence)?.[1];

export function closedBy(reason: Reason, language = languageIn(reason)): Closed | null {
  switch (reason.code) {
    case "unsupported_backend":
      return {
        name: language === undefined ? "Server" : `${language} server`,
        why: `DevMirror can't read ${language ?? "this server"} yet`,
        isHere: true,
        about: "",
      };
    case "no_backend":
      return { name: "Server", why: "Not in this repository", isHere: false, about: "" };
    default:
      return null;
  }
}

/**
 * The one of a project. Null: its server can be read, or there is none and nobody asks for one.
 */
export function closedOf({ apps, flows, reasons, routes }: ProjectOverview): Closed | null {
  if (routes.length > 0) return null;
  const app = apps.find(({ kind, supported }) => kind === "backend" && !supported);
  const reason =
    reasons.find(({ code }) => ENDS.has(code)) ??
    flows.flatMap(({ gap }) => (gap && ENDS.has(gap.code) ? [gap] : []))[0];
  if (!reason) return null;
  if (reason.code === "no_backend" && !flows.some(({ gap }) => isEnd(gap))) return null;
  const closed = closedBy(reason, languageIn(reason) ?? app?.technologies[0]);
  if (!closed || !app) return closed;
  const { folder, technologies } = app;
  const made = technologies.length > 0 ? `made with ${technologies.join(" and ")}` : "";
  const where = folder === "" ? "" : `in the folder ${folder}`;
  return { ...closed, about: [where, made].filter((one) => one !== "").join(", ") };
}
