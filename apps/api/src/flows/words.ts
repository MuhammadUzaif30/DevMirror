import type {
  AppFact,
  EffectFact,
  EndingFact,
  GapCode,
  LockFact,
  ReasonFact,
  RoleFact,
  StartFact,
  StepFact,
} from "../scanner/facts.js";

/**
 * Every sentence of the flows, made from templates. No text is written by an
 * AI, and nothing is claimed that the facts do not say. Anything that comes
 * from the repository is a name, a path or an allowed message.
 */

export const quoted = (text: string) => `“${text}”`;

/** Ends a sentence, unless the quote at its end already does. */
const ended = (text: string) => (/[.!?…]”$/.test(text) ? text : `${text}.`);

export function listed(items: readonly string[], last = "and"): string {
  if (items.length <= 1) {
    return items[0] ?? "";
  }

  return `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`;
}

/** At most `limit` names, then "and 3 more". */
export function someOf(items: readonly string[], limit = 6): string {
  return items.length <= limit
    ? listed(items)
    : `${items.slice(0, limit).join(", ")} and ${items.length - limit} more`;
}

export const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "createPortalSession" becomes "Create portal session". */
export function readable(name: string): string {
  const words = name
    .replace(/[_$-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words === "" ? "" : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/* -------------------------------------------------------------------- Gaps */

const GAPS: Record<GapCode, string> = {
  unsupported_backend: "This backend is not supported yet, so the trace stops at the server.",
  unsupported_framework: "This framework is not supported yet.",
  no_backend: "This repository has no server that could answer, so the trace stops here.",
  path_unknown: "The address of this request is only known when the app runs.",
  outside_request: "This request goes to another website, so the trace stops here.",
  no_matching_route: "No route answers this, as far as the code shows.",
  start_unknown: "DevMirror could not see which page starts this request.",
  handler_unknown: "DevMirror could not find the function that handles this route.",
  check_unknown:
    "This check could not be followed, so it may stop the request in ways not shown here.",
  no_answer: "At least one way through this code sends no answer.",
  error_not_caught:
    "An error here is not caught. In Express 4 the browser then gets no answer and keeps waiting.",
  screen_unknown: "DevMirror could not see what the page does with this answer.",
  checked_before:
    "This page always sends what the server asks for here, so it does not get this answer.",
  dynamic_code: "This part depends on values that are only known when the app runs.",
  limit_reached: "This part is too large to trace completely.",
};

const LIMITS: Record<string, string> = {
  code: "The project is too large to read all of its code for flows.",
  trace: "Following the code took too much time or memory, so flows are missing.",
  time: "The time for tracing flows was over before everything was followed.",
  steps: "Some code was too complex to follow completely.",
  pages: "There are more pages than DevMirror stores.",
  routes: "There are more routes than DevMirror stores.",
  flows: "There are more flows than DevMirror stores.",
  models: "There are more models than DevMirror stores.",
  roles: "There are more files than DevMirror stores roles for.",
  uses: "There are more connections than DevMirror stores.",
};

/** `detail` is what the project facts say about it: a technology or a limit. */
export function gapSentence(code: GapCode, detail = ""): string {
  if (code === "unsupported_backend" && detail !== "") {
    return `${detail} backend, not supported yet. The trace stops at the server.`;
  }

  if (code === "unsupported_framework" && detail !== "") {
    return `${detail} is not supported yet, so pages, routes and flows are not shown. The folder map works as usual.`;
  }

  if (code === "limit_reached" && detail !== "") {
    return LIMITS[detail] ?? GAPS.limit_reached;
  }

  return GAPS[code];
}

/* ----------------------------------------------------------------- Project */

export function projectSentence(
  state: "ready" | "partial" | "unsupported" | "empty",
  apps: readonly AppFact[],
  reasons: readonly ReasonFact[],
): string {
  if (state === "empty") {
    return "No JavaScript or TypeScript code was found, so there is nothing to trace.";
  }

  if (state === "unsupported") {
    const reason = reasons.find(({ code }) => code !== "limit_reached");
    return reason === undefined
      ? "DevMirror found no React pages and no Express routes in this project."
      : gapSentence(reason.code, reason.detail);
  }

  const frontends = apps.filter(({ kind }) => kind === "frontend");
  const backends = apps.filter(({ kind }) => kind === "backend");
  const technologies = [...new Set(apps.flatMap((app) => app.technologies))];
  const isMern = ["React", "Express", "Mongoose"].every((name) => technologies.includes(name));
  const parts = [
    frontends.length > 0 ? counted(frontends.length, "website") : "",
    backends.length > 0 ? counted(backends.length, "server") : "",
  ].filter((part) => part !== "");
  return `${isMern ? "A MERN project" : "A project"} with ${listed(technologies)}: ${listed(parts)}.`;
}

export const evidenceSentence = (technology: string, path: string | undefined) =>
  path === undefined ? `Found ${technology}.` : `Found ${technology} in ${path}.`;

export function appSentence(app: AppFact): string {
  const what = app.kind === "frontend" ? "The part people see in the browser" : "The server";
  const where = app.folder === "" ? "" : ` in ${app.folder}`;
  const uses = app.technologies.length === 0 ? "" : `, made with ${listed(app.technologies)}`;
  return `${what}${where}${uses}.${app.supported ? "" : " Not supported yet."}`;
}

/* ------------------------------------------------------------------- Locks */

export function lockSentence(lock: LockFact, partly = 0, unsure = 0): string {
  switch (lock.login) {
    case "required":
      return lock.role === null ? "Needs a login." : `Needs a login as ${lock.role}.`;
    case "unknown":
      return lock.place === null
        ? "DevMirror could not see whether this needs a login."
        : "Some requests get through without a login.";
    case "not_required":
      return partly > 0
        ? `Opens without a login, but ${counted(partly, "of its requests needs", "of its requests need")} one.`
        : unsure > 0
          ? "Opens without a login, but some of its requests may need one."
          : "Open to everyone.";
  }
}

/* ------------------------------------------------------------------- Roles */

export function roleReason({ reason, about }: Pick<RoleFact, "reason" | "about">): string {
  switch (reason) {
    case "shown_at":
      return `React Router shows it at ${about}.`;
    case "registers_routes":
      return `It registers ${about === "1" ? "1 route" : `${about} routes`}.`;
    case "runs_before_route":
      return `${about} runs before the controller and can stop a request.`;
    case "handles_errors":
      return `${about} turns errors into answers.`;
    case "answers_route":
      return `It answers ${about}.`;
    case "called_by_controller":
      return `${about} calls it to do the work of a request.`;
    case "database_work":
      return "It works with the database.";
    case "defines_model":
      return `It defines the ${about} model.`;
    case "on_every_page":
      return "It is on every page.";
    case "used_by_pages":
      return `${about} pages use it.`;
    case "test_name":
      return "Its name or folder says that it is a test.";
    case "test_library":
      return `It uses ${about}, a library for tests.`;
    case "starts_app":
      return "The app starts here.";
    case "component":
      return "It is a part of a page.";
    case "hook":
      return "It is a React hook that components use.";
    case "sends_requests":
      return "It sends requests to the server.";
    case "schema":
      return "It describes how valid data looks.";
    case "settings":
      return "It holds settings.";
    case "helper":
      return "Other files use it.";
    case "not_reached":
      return "DevMirror did not see it being used by a page or a route.";
  }
}

export function roleDetail(reason: RoleFact["reason"]): string | null {
  switch (reason) {
    case "handles_errors":
      return "error handler";
    case "starts_app":
      return "start of the app";
    case "component":
    case "hook":
    case "schema":
    case "settings":
    case "helper":
      return reason;
    case "sends_requests":
      return "request helper";
    default:
      return null;
  }
}

/* ------------------------------------------------------------------- Steps */

const DATABASE: readonly (readonly [RegExp, (model: string) => string])[] = [
  [
    /^(findOneAndUpdate|findByIdAndUpdate|updateOne|update|replaceOne|findOneAndReplace)$/,
    (m) => `Changes one ${m} in the database.`,
  ],
  [/^(updateMany|bulkWrite)$/, (m) => `Changes several ${m} entries in the database.`],
  [
    /^(findOneAndDelete|findByIdAndDelete|findByIdAndRemove|deleteOne|remove)$/,
    (m) => `Deletes one ${m} from the database.`,
  ],
  [/^deleteMany$/, (m) => `Deletes ${m} entries from the database.`],
  [/^(findOne|findById)$/, (m) => `Looks for one ${m} in the database.`],
  [/^find$/, (m) => `Gets the matching ${m} entries from the database.`],
  [/^(create|save|insertMany)$/, (m) => `Saves a ${m} in the database.`],
  [
    /^(countDocuments|estimatedDocumentCount|count)$/,
    (m) => `Counts ${m} entries in the database.`,
  ],
  [/^distinct$/, (m) => `Lists different values from the ${m} entries in the database.`],
  [/^aggregate$/, (m) => `Works out figures from the ${m} entries in the database.`],
  [/^exists$/, (m) => `Checks if a ${m} exists in the database.`],
];

const LIBRARY: readonly (readonly [RegExp, string])[] = [
  [/^bcrypt(js)?\.compare(Sync)?$/i, "Compares the password with the stored, scrambled one."],
  [/^bcrypt(js)?\.hash(Sync)?$/i, "Scrambles the password, so that it is never stored as text."],
  [/^bcrypt(js)?\.genSalt(Sync)?$/i, "Prepares random data for scrambling the password."],
  [/^(jwt|jsonwebtoken)\.sign$/i, "Creates the token that proves the login."],
  [/^(jwt|jsonwebtoken)\.verify$/i, "Checks that the login token is real and not expired."],
  [/\bsession\.regenerate$/, "Starts a new session for the user."],
  [/\bsession\.destroy$/, "Ends the session of the user."],
  [/\bsession\.save$/, "Saves the session of the user."],
  [
    /^fs\b.*\.(writeFile|writeFileSync|createWriteStream)$|^writeFile$/,
    "Writes a file on the server.",
  ],
  [/^fs\b.*\.(unlink|unlinkSync|rm|rmSync)$|^unlink$/, "Deletes a file on the server."],
  [/^fs\b.*\.(mkdir|mkdirSync)$|^mkdir$/, "Makes sure that a folder exists on the server."],
];

const withFields = (sentence: string, fields: readonly string[]) =>
  fields.length === 0 ? sentence : `${sentence.slice(0, -1)}, using ${someOf(fields)}.`;

function databaseSentence(name: string): string {
  const at = name.lastIndexOf(".");
  const model = at < 0 ? name : name.slice(0, at);
  const operation = name.slice(at + 1);
  const words = DATABASE.find(([pattern]) => pattern.test(operation));
  return words?.[1](model) ?? `Uses the ${model} entries in the database.`;
}

export function stepSentence(step: StepFact): string {
  const name = step.name === "" ? "The function of this route" : step.name;

  switch (step.kind) {
    case "page":
      return `The ${name} page is open.`;
    case "shared_part":
      return `${name} is on every page.`;
    case "component":
      return `${name} is a part of the page.`;
    case "browser_function":
      return `${step.name === "" ? "A function" : step.name} runs in the browser.`;
    case "check":
      return `${step.name === "" ? "A check" : step.name} looks at the request first and can stop it.`;
    case "controller":
      return withFields(`${name} handles the request.`, step.fields);
    case "service":
      return withFields(
        `${step.name === "" ? "A function" : step.name} does a part of the work.`,
        step.fields,
      );
    case "database":
      return withFields(databaseSentence(step.name), step.fields);
    case "library":
      return (
        LIBRARY.find(([pattern]) => pattern.test(step.name))?.[1] ??
        `Calls ${step.name} from an installed package.`
      );
    case "outside":
      return step.name === "fetch" || step.name.startsWith("axios")
        ? "Asks another service on the internet and waits for its answer."
        : `Calls an outside service with ${step.name}.`;
  }
}

/** "401 “Log in to continue.”" */
export function answerWords(ending: Pick<EndingFact, "status" | "messages" | "more">): string {
  const status =
    ending.status === null ? "an answer whose status is only known at runtime" : `${ending.status}`;
  const messages = ending.messages.slice(0, 3).map(quoted);

  if (messages.length === 0) {
    return ending.more ? `${status} with a message that depends on the request` : status;
  }

  return `${status} ${listed(messages, "or")}${ending.more ? " or another message" : ""}`;
}

export function failureSentence(endings: readonly EndingFact[]): string {
  if (endings.length === 0) {
    return "If this fails, the code goes on without it.";
  }

  const answers = [...new Set(endings.map(answerWords))];
  const shown = answers.slice(0, 3);
  const rest = answers.length - shown.length;
  return ended(
    `If this goes wrong, the server could answer ${listed(shown, "or")}${rest > 0 ? `, or in ${rest} more ${rest === 1 ? "way" : "ways"}` : ""}`,
  );
}

export function endingSentence(ending: EndingFact): string {
  const fields = ending.fields.filter((field) => !["success", "message"].includes(field));
  const sent = ending.ok && fields.length > 0 ? ` It sends back ${someOf(fields)}.` : "";
  // Without a status, nobody can say that it worked.
  const isUnknown = ending.ok && ending.status === null;
  const start = isUnknown ? "The" : ending.ok ? "It worked: the" : "It stops here: the";
  return `${ended(`${start} server answers ${answerWords(ending)}`)}${sent}`;
}

export const OFFLINE = "The server could not be reached, so there is no answer.";

/* ------------------------------------------------------------------ Screen */

export function effectSentence(effect: EffectFact): string {
  switch (effect.kind) {
    case "message":
      return effect.text === null
        ? effect.certain
          ? "The user sees a message."
          : "The user could see a message."
        : ended(`The user ${effect.certain ? "sees" : "could see"} ${quoted(effect.text)}`);
    case "go_to":
      return effect.text === null
        ? `${effect.certain ? "Another page opens" : "Another page can open"}. Which one is only known at runtime.`
        : `${effect.certain ? "The app goes to" : "The app can go to"} ${effect.text}.`;
    case "update":
      return effect.names.length === 0
        ? "The data on the page changes."
        : `The page updates ${someOf(effect.names)}.`;
    case "reload":
      return "The page asks the server again for fresh data.";
  }
}

export const NOT_TOLD = "The page does not tell the user about it.";

/* ------------------------------------------------------------------ Starts */

const TRIGGERS: Record<StartFact["trigger"], string> = {
  load: "when it opens",
  click: "when the user clicks",
  submit: "when the user sends the form",
  change: "when the user changes something",
  timer: "again and again, on a timer",
  other: "after something happens on the page",
};

export function startSentence(
  trigger: StartFact["trigger"],
  page: { name: string; path: string } | undefined,
  shared: { name: string } | undefined,
): string {
  const who =
    page !== undefined
      ? `The ${page.name} page (${page.path})`
      : shared !== undefined
        ? `${shared.name}, which is on every page,`
        : "Something DevMirror could not see";
  return page === undefined && shared === undefined
    ? `${who} starts this request.`
    : `${who} starts this request ${TRIGGERS[trigger]}.`;
}

export function requestSentence(
  method: string,
  paths: readonly string[],
  fields: readonly string[],
  more: boolean,
): string {
  const to =
    paths.length === 0
      ? "to an address that is only known at runtime"
      : `to ${listed(paths, "or")}`;
  const data =
    fields.length > 0
      ? ` It sends ${someOf(fields)}${more ? " and possibly more" : ""}.`
      : more
        ? " It sends data whose names are only known at runtime."
        : "";
  return `The browser sends a ${method} request ${to}.${data}`;
}
