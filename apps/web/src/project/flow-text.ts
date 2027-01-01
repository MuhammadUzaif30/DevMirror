import { endWords, listed } from "./explain";
import type {
  FlowDetail,
  FlowEnding,
  FlowGroupKind,
  FlowStep,
  FlowStepKind,
  ScreenEffect,
  WrittenText,
} from "@devmirror/shared";
import type { Closed } from "./closed";
import { messageOf, othersOf } from "./flow-choices";
import { type AreaKey, type Journey, type Place, type View, type Visit, type Way } from "./journey";
import type { ProjectData, StepText } from "./source";

/** Everything the story says, in sentences that somebody without any code understands. */

export const AREA_TEXT: Record<AreaKey, { name: string; meaning: string }> = {
  browser: { name: "Browser", meaning: "What the user sees" },
  server: { name: "Server", meaning: "Where decisions are made" },
  database: { name: "Database", meaning: "What gets saved" },
  outside: { name: "Outside service", meaning: "Another company helps" },
};

const KIND_WORDS: Record<FlowStepKind, string> = {
  page: "page",
  shared_part: "on every page",
  component: "part of the page",
  browser_function: "runs in the browser",
  request: "request",
  route: "address on the server",
  check: "check",
  controller: "leads the work",
  service: "does a part of the work",
  database: "database",
  library: "ready-made tool",
  outside: "another company",
};

/** What an area is there for. Who only reads saves nothing. */
export const areaMeaning = (area: AreaKey, flow: Pick<FlowDetail, "method"> | undefined) =>
  area === "database" && flow?.method === "GET" ? "Where data is kept" : AREA_TEXT[area].meaning;

/** The same for a server that nobody can look into: its name, and why. */
export const areaWords = (
  area: AreaKey,
  flow: Pick<FlowDetail, "method"> | undefined,
  closed: Closed | null | undefined,
) =>
  area === "server" && closed
    ? { name: closed.name, meaning: closed.why }
    : { name: AREA_TEXT[area].name, meaning: areaMeaning(area, flow) };

/** The texts of a project, found by the place of a step. */
export type Texts = ReadonlyMap<string, StepText>;
const textKey = (path: string, line: number, name: string) => `${path}:${line} ${name}`;
export const textsOf = ({ steps }: ProjectData): Texts =>
  new Map(steps.map((one) => [textKey(one.path, one.line, one.name), one]));
export const textFor = (texts: Texts, { place, name }: FlowStep) =>
  place ? texts.get(textKey(place.path, place.startLine, name)) : undefined;

/** "sessions.create" for "stripe.checkout.sessions.create": the end says what it does. */
export const shortName = (name: string) => name.split(".").slice(-2).join(".");

export interface PlaceWords {
  /** What it is in plain words. */
  name: string;
  /** Under it, smaller. */
  detail: string;
}

/** `page` is what the page is called for people: its name in the code says less. */
export function placeWords(
  place: Place,
  texts: Texts,
  ending: FlowEnding | null,
  page?: string,
): PlaceWords {
  const { box, kind, step } = place;
  if (box) {
    const isPage = box.group.kind === "page" && page !== undefined && page !== "";
    return {
      name: BOX_NAMES[box.group.kind],
      detail: isPage ? page : boxDetail(place, ending),
    };
  }
  if (step) {
    const text = textFor(texts, step);
    const name = kind === "request" ? step.name : shortName(step.name);
    return text ? { name: text.label, detail: name } : { name, detail: KIND_WORDS[step.kind] };
  }
  switch (kind) {
    case "answer":
      return { name: "The answer", detail: answerWords(ending) };
    case "handler":
      return { name: "Error handler", detail: "turns errors into answers" };
    case "screen":
      return { name: "The screen", detail: "what the user sees now" };
    case "lost":
      return { name: "Lost", detail: "" };
    case "gap":
      return place.area === null
        ? { name: place.name, detail: "" }
        : { name: "What happens here", detail: "is not known" };
    default:
      return { name: "Not known", detail: "" };
  }
}

const BOX_NAMES: Record<FlowGroupKind, string> = {
  page: "The page",
  request: "The request",
  checks: "Checks",
  work: "Server work",
  database: "Database",
  answer: "The answer",
  screen: "Back on the page",
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function boxDetail({ box }: Place, ending: FlowEnding | null): string {
  if (!box) return "";
  const { group, steps } = box;
  switch (group.kind) {
    case "page":
      return steps[0]?.name ?? "";
    case "request":
      return steps[0]?.name ?? "";
    case "checks":
      return plural(steps.filter(({ kind }) => kind === "check").length || steps.length, "check");
    case "work":
      return plural(steps.length, "step");
    case "database":
      return steps.length === 1 ? "used once" : `used ${steps.length} times`;
    case "answer":
      return answerWords(ending);
    case "screen":
      return "what the user sees now";
  }
}

/* -------------------------------------------------------------- The message */

export interface MessageText {
  /** The status, or nothing before there is an answer. */
  status: string | null;
  text: string;
  more: string | null;
  tone: "way" | "good" | "bad";
}

/** Three of them, and how many more there are. */
export function fieldWords(fields: readonly string[], hasOthers = false): string {
  const rest = fields.length - 3;
  return [...fields.slice(0, 3), ...(rest > 0 ? [`+${rest}`] : hasOthers ? ["and more"] : [])].join(
    ", ",
  );
}

const comesBack = ({ fields }: FlowEnding) => {
  const names = fields
    .filter((field) => field !== "message" && field !== "success")
    .map((field) => field.slice(field.lastIndexOf(".") + 1));
  return [...new Set(names)];
};

/** What the message carries at this stop. */
export function messageAt({ flow, ending }: Way, journey: Journey, at: number): MessageText {
  const visit = journey.visits[at];
  const hasAnswer =
    ending !== null &&
    (visit?.fate === "back" || (journey.failsAt !== -1 && at >= journey.failsAt));
  if (!hasAnswer) {
    const text = fieldWords(flow.fields, flow.otherFields);
    return { status: null, text: text === "" ? "just asking" : text, more: null, tone: "way" };
  }
  const isGood = ending.outcome === "success";
  if (ending.kind === "no_answer") {
    return { status: null, text: "No answer", more: null, tone: "bad" };
  }
  return {
    status: ending.status === null ? null : String(ending.status),
    text: messageOf(ending) ?? (isGood ? "It works" : "It failed"),
    more: othersOf(ending),
    tone: isGood ? "good" : "bad",
  };
}

const STATUS: Record<number, string> = {
  200: "it worked",
  201: "something new was saved",
  204: "it worked",
  400: "something sent was not right",
  401: "it is not clear who is asking",
  403: "this account may not do that",
  404: "it does not exist",
  409: "it clashes with what is there",
  413: "too large",
  422: "something sent was not right",
  429: "too many tries",
  500: "something broke on the server",
  502: "another service did not help",
  503: "this is not available",
};

/** In a few words, with the number at the end. */
function answerWords(ending: FlowEnding | null): string {
  if (!ending || ending.kind === "no_answer") return "";
  const words = ending.outcome === "success" ? "it works" : "it is a no";
  return ending.status === null ? words : `${words} (${ending.status})`;
}

/** What the number of an answer means. */
export function statusWords(ending: FlowEnding | null): string {
  if (!ending || ending.kind === "no_answer") return "";
  if (ending.status === null) return "the number is not known";
  const meaning =
    STATUS[ending.status] ?? (ending.outcome === "success" ? "it worked" : "it did not work");
  return `${ending.status}: ${meaning}`;
}

/* ---------------------------------------------------------------- The notes */

export interface NoteText {
  title: string;
  /** The name in the code, if the title is another one. */
  code: string | null;
  lines: string[];
  isByAi: boolean;
  /** What is said with the words of somebody, or would be if they were not hidden. */
  texts: readonly StepText[];
  /** What went wrong, or where the known part ends. */
  alarm: string[];
  tone: "plain" | "bad" | "gap";
}

export const sentenceOf = (step: FlowStep) =>
  step.kind === "request" && step.fields.length === 0
    ? step.sentence
    : // "An order", but "a user" and "a unit".
      step.sentence.replace(/^Saves a (?=[AEIO]|U(?!s|ni))/, "Saves an ");

export const ONLY_POSSIBLE = "It is not certain that the request arrives at this address.";
const ONLY_SOMETIMES = "This happens only sometimes.";

function failureLines(journey: Journey, visit: Visit): string[] {
  const { ending, never, others, places, unsure } = journey;
  const dark = [...never].filter((key) => {
    const place = places.get(key);
    return place?.step !== null || place.box !== null;
  });
  const hidden = new Set(unsure.map(({ id }) => id));
  const isAnyDark = dark.some((key) => !hidden.has(key)) && dark.length > 0;
  // The message carries the words of the answer: once is enough.
  const outcome =
    ending?.status != null && ending.messages.length > 0
      ? "The server answers with a no."
      : (ending?.sentence.replace(/^It stops here: t/, "T") ?? "");
  return [
    visit.isAgain ? `Now it is clear: this cannot go on. ${outcome}` : `It stops here. ${outcome}`,
    ...(isAnyDark ? ["Everything after this never happened."] : []),
    ...(unsure.length > 0 && journey.view === "detailed"
      ? [
          `The code does not tell if ${listed(unsure.map(({ name }) => shortName(name)))} ran before.`,
        ]
      : []),
    ...(others > 0 ? [`This can also happen at ${plural(others, "other step")}.`] : []),
  ];
}

type BoxLines = Pick<NoteText, "isByAi" | "lines" | "texts">;

/**
 * What a group does: the best texts of its steps, or its own sentence. `texts` are all of them:
 * if the one for this group is hidden, the group has its own sentence, and not the next best text.
 */
function boxLines(place: Place, texts: Texts, isShown: (text: StepText) => boolean): BoxLines {
  const { box } = place;
  if (!box) return { lines: [], isByAi: false, texts: [] };
  const { group, steps } = box;
  const plain = { lines: [group.sentence], isByAi: false };
  const known = steps.flatMap((step) => {
    const text = textFor(texts, step);
    return text ? [{ step, text }] : [];
  });
  const main =
    group.kind === "page" || group.kind === "request"
      ? known[0]
      : group.kind === "work"
        ? (known.find(({ step }) => step.kind === "service") ?? known[0])
        : group.kind === "database"
          ? (known.find(({ step }) => /\.(create|save|find\w+Update|update)/.test(step.name)) ??
            known[0])
          : undefined;
  if (group.kind === "checks") {
    const checks = steps.filter(({ kind }) => kind === "check");
    const own = checks.flatMap((step) => textFor(texts, step) ?? []);
    const labels = own.map(({ label }) => label);
    if (checks.length > 0 && labels.length === checks.length) {
      if (!own.every(isShown)) return { ...plain, texts: own };
      return {
        texts: own,
        lines: [
          `Before anything happens, the server asks: ${labels.join(" ")}`,
          "Each check can stop the request. That keeps bad requests away from the real work.",
        ],
        isByAi: own.some(({ writtenBy }) => writtenBy === "ai"),
      };
    }
  }
  if (main) {
    if (!isShown(main.text)) return { ...plain, texts: [main.text] };
    const rest = steps.length - 1;
    return {
      texts: [main.text],
      lines: [
        main.text.text,
        ...(rest > 0 && (group.kind === "work" || group.kind === "database")
          ? [`${plural(steps.length, "step")} in all: “Detailed” shows them.`]
          : []),
      ],
      isByAi: main.text.writtenBy === "ai",
    };
  }
  return { ...plain, texts: [] };
}

/** What the browser shows at the end. */
export interface ScreenText {
  message: string | null;
  /** Instead of a message: the user is not told. */
  lines: string[];
  goesTo: string | null;
  gap: string | null;
}

/** "chosenTime" is a word for people who write code. */
function effectLine(
  effect: ScreenEffect,
  view: View,
  { messages: said, otherMessages }: Pick<FlowEnding, "messages" | "otherMessages">,
): string | null {
  const { certain, fields, kind, sentence, text } = effect;
  const can = certain ? "" : "can ";
  switch (kind) {
    case "message":
      if (text !== null) return null;
      return [
        `A message ${certain ? "appears" : "can appear"}.`,
        // Traced, too. That the page shows the same words would be a guess.
        said.length === 1 || said.length === 2
          ? `The server answers ${said.map((one) => `“${one}”`).join(" or ")}${otherMessages ? " or another message" : ""}. Whether the page uses the same words is not known.`
          : "Its words are not known from the code.",
      ].join(" ");
    case "go_to":
      return text === null
        ? `Another page ${can}open${certain ? "s" : ""}.`
        : `The app ${certain ? "goes" : "can go"} to ${text}.`;
    case "reload":
      return `The page ${certain ? "gets" : "can get"} fresh data from the server.`;
    case "nothing":
      return "The user is not told about it.";
    case "update":
      return view === "detailed" ? sentence : fields.length === 0 ? "The page changes." : null;
  }
}

export function screenText(ending: FlowEnding, view: View): ScreenText {
  const { screen } = ending;
  const message = screen.effects.find(({ kind, text }) => kind === "message" && text !== null);
  // What is seen first, then where it leads.
  const rank = ({ kind }: ScreenEffect) => ["message", "go_to", "reload"].indexOf(kind) + 1 || 9;
  const lines = [...screen.effects]
    .sort((a, b) => rank(a) - rank(b))
    .flatMap((effect) => effectLine(effect, view, ending) ?? []);
  const isUpdateOnly = lines.length === 0 && !message && screen.effects.length > 0;
  return {
    message: message?.text ?? null,
    lines: [
      ...new Set([
        ...(message && !message.certain
          ? ["This message can appear, or another one, or none."]
          : []),
        ...(isUpdateOnly ? ["The page shows what came back."] : []),
        ...lines,
      ]),
    ],
    goesTo: screen.effects.find(({ kind }) => kind === "go_to")?.text ?? null,
    gap: screen.gap?.sentence ?? null,
  };
}

/** Only what the AI wrote, as it can be reported. */
export const byAiOnly = (texts: readonly (StepText | undefined)[]): WrittenText[] =>
  texts.flatMap((text) => (text?.writtenBy === "ai" ? [{ kind: "step", ...text }] : []));

/** `all` has the texts that are hidden, too. */
export function noteAt(
  way: Way,
  journey: Journey,
  at: number,
  texts: Texts,
  all: Texts = texts,
): NoteText {
  const visit = journey.visits[at];
  const place = visit && journey.places.get(visit.place);
  const note: NoteText = {
    title: "",
    code: null,
    lines: [],
    isByAi: false,
    texts: [],
    alarm: [],
    tone: "plain",
  };
  if (!visit || !place) return note;
  const { ending } = journey;
  const words = placeWords(place, texts, ending);
  note.title = words.name;

  if (visit.fate === "fail") {
    note.alarm = failureLines(journey, visit);
    note.tone = "bad";
  }
  if (place.kind === "gap") {
    note.title = "The known part ends here";
    note.tone = "gap";
    if (journey.closed) {
      note.lines = [endWords(journey.closed)];
      return note;
    }
    note.alarm = [journey.gap ?? "What follows is not known."];
    return note;
  }
  if (place.kind === "lost") {
    note.title = "It never arrives";
    note.alarm = ["The server could not be reached, so no answer comes back."];
    note.lines = [
      "Maybe the internet is gone, or the server is switched off. Nothing on the server ran.",
    ];
    note.tone = "bad";
    return note;
  }
  if (place.kind === "answer") {
    if (!ending) return note;
    note.title = ending.outcome === "success" ? "The server answers" : "The answer is a no";
    const names = comesBack(ending);
    note.lines = [
      ...(ending.status === null
        ? ["The number of this answer is only known when the app runs."]
        : [`${statusWords(ending).replace(": ", " means: ")}.`]),
      ...(names.length > 0 ? [`It brings back: ${fieldWords(names)}.`] : []),
    ];
    return note;
  }
  if (place.kind === "handler") {
    note.lines = [
      "This one place catches every error on the server. It turns the error into an answer that people can read.",
    ];
    return note;
  }
  if (place.kind === "screen") {
    note.title = "What the user sees";
    return note;
  }
  if (visit.isAgain) {
    note.code = journey.view === "detailed" && words.detail !== words.name ? words.detail : null;
    return note;
  }
  if (place.box) {
    const isShown = ({ line, name, path }: StepText) => texts.has(textKey(path, line, name));
    return { ...note, ...boxLines(place, all, isShown) };
  }
  if (place.step) {
    const text = textFor(texts, place.step);
    note.code = text ? place.step.name : null;
    note.title = text?.label ?? place.step.name;
    note.lines = [text?.text ?? sentenceOf(place.step)];
    note.isByAi = text?.writtenBy === "ai";
    note.texts = [text ?? textFor(all, place.step)].flatMap((one) => one ?? []);
    if (place.sometimes) note.lines.push(ONLY_SOMETIMES);
  }
  void way;
  return note;
}

/** Long enough to be read: 2.2 seconds, and more for more text. */
export function readingTime(note: NoteText, screen?: ScreenText | null): number {
  const text = [...note.lines, ...note.alarm, ...(screen?.lines ?? []), screen?.message ?? ""];
  const { length } = text.join(" ");
  return 2200 + 50 * Math.max(0, length - 40);
}

const AREA_SPOKEN: Record<AreaKey, string> = {
  browser: "browser",
  server: "server",
  database: "database",
  outside: "outside service",
};

/** "Step 5 of 17, server: Right account? ..." */
export function spoken(journey: Journey, at: number, note: NoteText, screen: ScreenText | null) {
  const place = journey.places.get(journey.visits[at]?.place ?? "");
  const where = place?.area ? `, ${AREA_SPOKEN[place.area]}` : "";
  const said = [
    note.title,
    ...note.lines,
    ...note.alarm,
    ...(screen?.message ? [`“${screen.message}”`] : []),
    ...(screen?.lines ?? []),
    ...(screen?.gap ? [screen.gap] : []),
    ...(note.isByAi ? ["Written by AI"] : []),
  ];
  return `Step ${at + 1} of ${journey.visits.length}${where}: ${said
    .map((one) => (/[.!?…”]$/.test(one) ? one : `${one}.`))
    .join(" ")}`;
}
