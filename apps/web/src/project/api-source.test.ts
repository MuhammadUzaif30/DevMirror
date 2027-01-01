// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonalItem } from "@devmirror/shared";
import { CSRF_HEADER, UNAUTHENTICATED_EVENT, setCsrfToken } from "../api";
import { apiSource } from "./api-source";
import { inOrder } from "./order";
import { sampleSource } from "./sample";
import { SourceError } from "./source";

const RUN = "0b0e7a52-6f7b-4c38-9d5e-0d3b2f1c4a10";
const REPOSITORY = "1b0e7a52-6f7b-4c38-9d5e-0d3b2f1c4a10";
const BASE = `/api/v1/analysis/${RUN}`;
const PERSONAL = `/api/v1/repositories/${REPOSITORY}/personalization?analysis=${RUN}`;

type Answer = Response | Error;
let asked: { path: string; init: RequestInit }[];
let answers: Record<string, () => Answer>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const problem = (code: string, status: number, more = {}) =>
  json({ error: { code, ...more } }, status);
const source = () => apiSource({ id: RUN, name: "octo/hello", repositoryId: REPOSITORY });
const errorOf = async (answer: Promise<unknown>) => {
  const error: unknown = await answer.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SourceError);
  return error as SourceError;
};

beforeEach(() => {
  asked = [];
  answers = {};
  setCsrfToken("csrf-value");
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    asked.push({ path, init });
    const answer = answers[path]?.() ?? problem("NOT_FOUND", 404);
    if (answer instanceof Error) throw answer;
    return answer;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
  window.history.replaceState(null, "", "/");
});

describe("a real analysis", () => {
  it("gives the overview, the loose ends and where to start, without any written text", async () => {
    const { overview } = (await sampleSource("medislot")!.load())!;
    answers = {
      [`${BASE}/overview`]: () => json(overview),
      [`${BASE}/loose-ends`]: () => json({ looseEnds: [{ id: "l1" }], note: "One was not read." }),
      [`${BASE}/start-here`]: () => json({ files: [], rule: "By use." }),
    };
    const data = await source().load();
    expect(data).toEqual({
      overview: inOrder(overview),
      flows: [],
      looseEnds: [{ id: "l1" }],
      looseEndsNote: "One was not read.",
      startHere: { files: [], rule: "By use." },
      about: null,
      purposes: [],
      pages: [],
      actions: [],
      routes: [],
      steps: [],
    });
    expect(asked.map(({ path }) => path).sort()).toEqual(Object.keys(answers).sort());
  });

  it("asks for the texts with the version it has, and takes 304 as nothing new", async () => {
    const TEXTS = `${BASE}/explanations`;
    const { explanations } = source();
    answers = {
      [TEXTS]: () =>
        new Response(JSON.stringify({ state: "running" }), { headers: { ETag: '"one"' } }),
    };
    const signal = new AbortController().signal;
    expect(await explanations?.(undefined, signal)).toEqual({
      answer: { state: "running" },
      version: '"one"',
    });
    expect(new Headers(asked.at(-1)?.init?.headers).has("If-None-Match")).toBe(false);
    answers[TEXTS] = () => new Response(null, { status: 304 });
    expect(await explanations?.('"one"', signal)).toBeNull();
    expect(new Headers(asked.at(-1)?.init?.headers).get("If-None-Match")).toBe('"one"');
  });

  it("stops the texts, and knows when there is nothing to stop", async () => {
    const CANCEL = `${BASE}/explanations/cancel`;
    setCsrfToken("csrf-value");
    answers[CANCEL] = () => json({ id: "1" });
    expect(await source().stopExplanations?.()).toBe(true);
    const { init } = asked.at(-1) ?? {};
    expect(init).toMatchObject({ method: "POST", body: "{}" });
    expect(new Headers(init?.headers).get(CSRF_HEADER)).toBe("csrf-value");
    answers[CANCEL] = () => problem("EXPLANATIONS_FINISHED", 409);
    expect(await source().stopExplanations?.()).toBe(false);
    answers[CANCEL] = () => problem("INTERNAL_ERROR", 500);
    await expect(source().stopExplanations?.()).rejects.toThrow();
  });

  it("hides a text, keeps a note about it and takes it back", async () => {
    const REPORTS = `${BASE}/explanations/reports`;
    const text = { kind: "about", text: "A shop.", writtenBy: "ai" } as const;
    const report = { id: "r1", texts: [text], note: null };
    answers[REPORTS] = () => json(report, 201);
    answers[`${REPORTS}/r1`] = () => json({ id: "r1" });
    const { reports } = source();
    expect(await reports?.add([text])).toEqual(report);
    await reports?.note("r1", "No <b>shop</b>.");
    await reports?.remove("r1");
    expect(asked.map(({ init, path }) => [init.method, path, init.body])).toEqual([
      ["POST", REPORTS, JSON.stringify({ texts: [text] })],
      ["PUT", `${REPORTS}/r1`, JSON.stringify({ note: "No <b>shop</b>." })],
      ["DELETE", `${REPORTS}/r1`, "{}"],
    ]);
    // Also if the page is closed right after the click.
    expect(asked.every(({ init }) => init.keepalive === true)).toBe(true);
    answers[REPORTS] = () => problem("TEXT_UNKNOWN", 409);
    expect(await errorOf(source().reports!.add([text]))).toMatchObject({ code: "TEXT_UNKNOWN" });
  });

  it("says which code the API gave", async () => {
    answers[`${BASE}/overview`] = () => problem("FLOWS_NOT_SUPPORTED", 409);
    expect(await errorOf(source().load())).toMatchObject({
      code: "FLOWS_NOT_SUPPORTED",
      isOffline: false,
    });
  });

  it("tells a lost connection from an answer that makes no sense", async () => {
    answers[`${BASE}/flows/f1`] = () => new TypeError("Failed to fetch");
    const signal = new AbortController().signal;
    const flow = () => source().flow?.("f1", signal) ?? Promise.resolve();
    expect(await errorOf(flow())).toMatchObject({ code: undefined, isOffline: true });
    answers[`${BASE}/flows/f1`] = () => new Response("<h1>Bad gateway</h1>", { status: 502 });
    expect(await errorOf(flow())).toMatchObject({ code: undefined, isOffline: false });
  });

  it("goes to the sign-in page when the session is over", async () => {
    const onSignedOut = vi.fn();
    window.addEventListener(UNAUTHENTICATED_EVENT, onSignedOut);
    answers[`${BASE}/overview`] = () => problem("UNAUTHENTICATED", 401);
    await errorOf(source().load());
    window.removeEventListener(UNAUTHENTICATED_EVENT, onSignedOut);
    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe("/sign-in");
  });

  it("asks what a change affects, for a file or for a name in it", async () => {
    answers[`${BASE}/change-check?file=file-1`] = () => json({ sentence: "whole" });
    answers[`${BASE}/change-check?file=file-1&symbol=a%26b`] = () => json({ sentence: "one" });
    expect(await source().changeCheck("file-1", null)).toEqual({ sentence: "whole" });
    expect(await source().changeCheck("file-1", "a&b")).toEqual({ sentence: "one" });
    // The analysis does not know the name: no answer, and no error.
    expect(await source().changeCheck("file-1", "gone")).toBeNull();
    answers[`${BASE}/change-check?file=file-1`] = () => problem("INVALID_CHANGE_QUERY", 400);
    await errorOf(source().changeCheck("file-1", null));
  });

  it("loads a file once, and again only if that failed", async () => {
    const own = source();
    const place = { fileId: "file-1", path: "a.ts" };
    const path = `${BASE}/source?file=file-1`;
    answers[path] = () => problem("SOURCE_LIMIT_REACHED", 429, { retryAt: "2026-12-27T10:00:00Z" });
    expect(await errorOf(own.code(place))).toMatchObject({
      code: "SOURCE_LIMIT_REACHED",
      retryAt: "2026-12-27T10:00:00Z",
    });
    answers[path] = () => json({ text: "let a;", matches: false, path: "a.ts" });
    expect(await own.code(place)).toEqual({ text: "let a;", matches: false });
    await own.code(place);
    expect(asked).toHaveLength(2);
  });
});

describe("what a user changed", () => {
  const item: PersonalItem = {
    path: "a.ts",
    role: "page",
    position: { x: 1, y: 2 },
    size: null,
    color: "blue",
    hidden: false,
    note: "hello",
  };

  it("is read with its version, and saved with it and the CSRF header", async () => {
    const saved = { repositoryId: REPOSITORY, version: 3, items: [{ ...item, missing: true }] };
    answers[PERSONAL] = () => json(saved);
    expect(await source().loadPersonal()).toEqual({ version: 3, items: saved.items });
    answers[PERSONAL] = () => json({ ...saved, version: 4 });
    // `missing` is of the answer: the API would not accept it.
    expect(await source().savePersonal(3, saved.items)).toBe(4);
    const { init } = asked.at(-1) ?? {};
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get(CSRF_HEADER)).toBe("csrf-value");
    expect(JSON.parse(init?.body as string)).toEqual({ version: 3, items: [item] });
  });

  it("knows a whole territory by its empty path, and by the way it was saved before", async () => {
    const land = { ...item, path: "" };
    answers[PERSONAL] = () => json({ version: 1, items: [{ ...land, path: "/", missing: true }] });
    await source().savePersonal(0, [land]);
    const { init } = asked.at(-1) ?? {};
    expect(JSON.parse(init?.body as string)).toMatchObject({ items: [{ path: "" }] });
    expect((await source().loadPersonal()).items).toMatchObject([{ path: "", note: "hello" }]);
  });

  it("says what was sent just before, if the page goes away without its answer", async () => {
    answers[PERSONAL] = () => json({ version: 2, items: [] });
    const newer = { ...item, note: "newer" };
    await source().savePersonal(0, [newer], true, [item]);
    const { init } = asked.at(-1) ?? {};
    expect(init?.keepalive).toBe(true);
    expect(JSON.parse(init?.body as string)).toEqual({
      version: 0,
      items: [newer],
      previous: [item],
    });
    // Too long for both: the last change alone.
    const long = { ...item, note: "x".repeat(1_900) };
    const many = Array.from({ length: 20 }, (_, n) => ({ ...long, path: `${n}.ts` }));
    await source().savePersonal(0, many, true, many);
    expect(JSON.parse(asked.at(-1)?.init?.body as string)).not.toHaveProperty("previous");
    expect(asked.at(-1)?.init?.keepalive).toBe(true);
  });

  it("is not saved over the change of somebody else", async () => {
    answers[PERSONAL] = () => problem("PERSONALIZATION_CHANGED", 409);
    expect(await errorOf(source().savePersonal(3, [item]))).toMatchObject({
      code: "PERSONALIZATION_CHANGED",
    });
  });

  it("of a sample never leaves the browser", async () => {
    const sample = sampleSource("thumbify");
    await sample?.load();
    await sample?.savePersonal(0, [item]);
    expect((await sample?.loadPersonal())?.items).toMatchObject([{ note: "hello" }]);
    expect(asked).toEqual([]);
    localStorage.clear();
  });
});
