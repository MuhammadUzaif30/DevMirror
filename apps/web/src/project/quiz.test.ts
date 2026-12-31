import { beforeAll, describe, expect, it } from "vitest";
import type { FlowDetail, FlowTarget } from "@devmirror/shared";
import { type ProjectMap, buildMap } from "./model";
import { QUIZ_LENGTH, type Question, type QuestionKind, questionsOf, quizOf } from "./quiz";
import { previewSource, sampleSource } from "./sample";
import type { ProjectData } from "./source";

/** The same numbers in every run. */
const seeded = (seed: number) => () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;

const all: { data: ProjectData; map: ProjectMap; name: string }[] = [];
beforeAll(async () => {
  for (const name of ["medislot", "thumbify"]) {
    const data = await sampleSource(name)?.load();
    if (!data) throw new Error(`No sample ${name}`);
    const { sites } = buildMap(data);
    for (const site of sites) {
      all.push({ data, map: buildMap(data, site.id), name: `${name} ${site.name}` });
    }
  }
});

/** Many quizzes: what is chosen by chance is checked in all its forms. */
const everything = () =>
  all.flatMap(({ data, map, name }) =>
    [1, 2, 3, 4, 5, 6].flatMap((seed) =>
      questionsOf(data, map, seeded(seed)).map((question) => ({ data, map, name, question })),
    ),
  );
const right = ({ choices }: Question) => choices.find(({ isRight }) => isRight)?.text ?? "";
const wrong = ({ choices }: Question) => choices.filter(({ isRight }) => !isRight);
const of = (kind: QuestionKind) => {
  const found = everything().filter(({ question }) => question.kind === kind);
  expect(found.length).toBeGreaterThan(0);
  return found;
};

/** All requests that go to this route, from the facts themselves and not from the map. */
function requestsTo({ overview, flows }: ProjectData, address: string) {
  const route = overview.routes.find(({ method, path }) => `${method} ${path}` === address);
  return flows.flatMap((flow) =>
    flow.targets
      .filter(({ routeId }) => routeId === route?.id)
      .map((target): { flow: FlowDetail; target: FlowTarget } => ({ flow, target })),
  );
}
const stepsOf = (data: ProjectData, address: string) =>
  requestsTo(data, address).flatMap(({ target }) => target.steps);
/** The pages behind a choice: by its address, or by the name in the code. */
const pagesOf = ({ overview }: ProjectData, map: ProjectMap, detail: string | null, text: string) =>
  overview.pages.filter(
    ({ appId, name, path }) =>
      appId === map.site &&
      (detail === path ||
        detail === name ||
        (detail === "Any other URL" && path === "*") ||
        (detail === null && name === text)),
  );

describe("every question", () => {
  it("has one right answer and two or three others that read differently", () => {
    for (const { name, question } of everything()) {
      const { choices } = question;
      expect(
        choices.filter(({ isRight }) => isRight),
        name,
      ).toHaveLength(1);
      expect(choices.length).toBeGreaterThanOrEqual(3);
      expect(choices.length).toBeLessThanOrEqual(4);
      expect(new Set(choices.map((one) => `${one.text} ${one.detail}`)).size).toBe(choices.length);
      expect(question.why).not.toBe("");
    }
  });

  it("lights up the thing that it is about, on the map that is shown", () => {
    for (const { map, question } of everything()) {
      expect(map.items.has(question.item)).toBe(true);
      expect(question.lit.items.get(question.item)).toBe(0);
      for (const key of question.lit.items.keys()) expect(map.items.has(key)).toBe(true);
    }
  });

  it("does not always have its answer at the same place", () => {
    const places = everything().map(({ question: { choices } }) =>
      choices.findIndex(({ isRight }) => isRight),
    );
    for (const at of [0, 1, 2, 3]) expect(places).toContain(at);
  });
});

describe("the right answer is a fact, and no other choice can be right", () => {
  it("about the page that starts a request", () => {
    for (const { data, map, question } of of("page")) {
      const requests = requestsTo(data, question.about.detail);
      const starting = new Set(requests.flatMap(({ flow }) => flow.starts.map((s) => s.pageId)));
      for (const { detail, isRight, text } of question.choices) {
        const pages = pagesOf(data, map, detail, text);
        expect(pages.length, text).toBeGreaterThan(0);
        expect(
          pages.some(({ id }) => starting.has(id)),
          `${question.about.detail}: ${text}`,
        ).toBe(isRight);
      }
    }
  });

  it("about the check before the database", () => {
    for (const { data, question } of of("check")) {
      const steps = stepsOf(data, question.about.detail);
      const first = steps.findIndex(({ kind }) => kind === "database");
      const before = steps.slice(0, first);
      expect(before.some(({ kind, name }) => kind === "check" && name === right(question))).toBe(
        true,
      );
      for (const { text } of wrong(question)) {
        expect(steps.map(({ name }) => name)).not.toContain(text);
      }
    }
  });

  it("about the controller", () => {
    for (const { data, question } of of("controller")) {
      const files = stepsOf(data, question.about.detail)
        .filter(({ kind }) => kind === "controller")
        .map(({ place }) => place?.path.split("/").at(-1));
      expect(files).toContain(right(question));
      for (const { text } of wrong(question)) expect(files).not.toContain(text);
    }
  });

  it("about the model that is saved", () => {
    for (const { data, question } of of("model")) {
      const changed = stepsOf(data, question.about.detail)
        .filter(({ kind }) => kind === "database")
        .map(({ name }) => name)
        .filter((name) => /\.(create|save|insert|update|replace|delete|findOneAnd)/.test(name))
        .map((name) => name.split(".")[0]);
      expect(changed).toContain(right(question));
      for (const { text } of wrong(question)) expect(changed).not.toContain(text);
    }
  });

  it("about what can stop a request", () => {
    for (const { data, question } of of("stop")) {
      const endings = requestsTo(data, question.about.detail).flatMap(
        ({ target }) => target.endings,
      );
      expect(endings.some(({ otherMessages }) => otherMessages)).toBe(false);
      const messages = endings.flatMap((one) => one.messages.map((text) => `“${text}”`));
      expect(messages).toContain(right(question));
      for (const { text } of wrong(question)) {
        expect(messages).not.toContain(text);
        // An answer for every error that nobody expected could come from here, too.
        const elsewhere = data.flows
          .flatMap(({ targets }) => targets)
          .flatMap((target) => target.endings)
          .filter((one) => one.messages.some((message) => `“${message}”` === text));
        expect(elsewhere.some(({ errorHandler }) => errorHandler === null)).toBe(true);
      }
    }
  });

  it("about the pages that could be affected", () => {
    for (const { data, map, question } of of("affected")) {
      const { detail: file, name } = question.about;
      const through = data.flows.filter(({ targets }) =>
        targets.some(({ steps }) =>
          steps.some((step) => step.name === name && step.place?.path === file),
        ),
      );
      const starting = new Set(through.flatMap(({ starts }) => starts.map((s) => s.pageId)));
      for (const { detail, isRight, text } of question.choices) {
        const pages = pagesOf(data, map, detail, text);
        expect(pages.some(({ id }) => starting.has(id))).toBe(isRight);
        // Whoever cannot log in any more does not get there.
        if (!isRight) expect(pages.every(({ lock }) => lock.login === "not_required")).toBe(true);
      }
    }
  });

  it("about the login: only pages for which the code names a role", () => {
    for (const { data, map, question } of of("login")) {
      const pages = pagesOf(data, map, question.about.detail, question.about.name);
      expect(pages.map(({ lock: { login, role } }) => `${login}: Yes, as ${role}`)).toEqual([
        `required: ${right(question)}`,
      ]);
    }
  });

  it("and no choice shares a role with the right one", () => {
    const { data, map } = all.find(({ name }) => name.endsWith("admin")) as (typeof all)[number];
    const [one] = questionsOf(data, map, seeded(1)).filter(({ kind }) => kind === "login");
    const pages = data.overview.pages.map((page) =>
      page.path === one?.about.detail
        ? { ...page, lock: { ...page.lock, role: "admin or editor" } }
        : page,
    );
    const changed = { ...data, overview: { ...data.overview, pages } };
    const asked = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((seed) =>
      questionsOf(changed, buildMap(changed, map.site), seeded(seed)).filter(
        ({ kind }) => kind === "login",
      ),
    );
    expect(asked.map(right)).toContain("Yes, as admin or editor");
    for (const question of asked) {
      const roles = right(question).slice(9).split(" or ");
      for (const { text } of wrong(question)) {
        expect(
          roles.some((role) => text.split(" ").includes(role)),
          text,
        ).toBe(false);
      }
    }
  });
});

describe("what is not certain", () => {
  const thumbify = () => all.at(-1) as (typeof all)[number];
  const change = (what: (flow: FlowDetail) => FlowDetail) => {
    const { data } = thumbify();
    return { ...data, flows: data.flows.map(what) };
  };
  const ask = (data: ProjectData) => questionsOf(data, buildMap(data), seeded(1));
  const gap = { code: "dynamic_code", sentence: "", place: null } as const;

  it("is never asked: possible routes, gaps and unknown starts", () => {
    const cases: ((flow: FlowDetail) => FlowDetail)[] = [
      (flow) => ({
        ...flow,
        targets: flow.targets.map((one) => ({ ...one, certainty: "possible" as const })),
      }),
      (flow) => ({ ...flow, targets: flow.targets.map((one) => ({ ...one, gap })) }),
      (flow) => ({ ...flow, targets: [...flow.targets, ...flow.targets] }),
      (flow) => ({
        ...flow,
        targets: flow.targets.map((one) => ({
          ...one,
          steps: one.steps.map((step) => ({ ...step, gap })),
        })),
      }),
      (flow) => ({ ...flow, starts: [] }),
    ];
    for (const what of cases) {
      const data = change(what);
      expect(ask(data)).toEqual([]);
      expect(quizOf(data, buildMap(data))).toBeNull();
    }
  });

  it("does not call a page open to everybody: a check may not have been recognised", () => {
    for (const { data, map } of all) {
      for (const { kind, choices } of questionsOf(data, map, seeded(1))) {
        if (kind !== "login") continue;
        const open = choices.filter(({ text }) => /^No,|any account/.test(text));
        expect(open.some(({ isRight }) => isRight)).toBe(false);
      }
    }
  });

  it("offers no message that differs only in its full stop", () => {
    const { data } = thumbify();
    const plain = (text: string) => text.toLowerCase().replace(/[^a-z ]/g, "");
    const saidBy = ({ targets }: FlowDetail) =>
      targets.flatMap(({ endings }) => endings.flatMap(({ messages }) => messages));
    const about = ask(data).find(({ kind }) => kind === "stop")?.about.detail ?? "";
    const [own] = requestsTo(data, about);
    const last = own?.target.endings.findLast(({ messages }) => messages.length > 0);
    if (!own || !last) throw new Error("No question about a message");
    // Everything else can end with the same words, written a little differently.
    const other = last.messages.map((text) => `${text.toUpperCase()}.`);
    const changed = change((flow) =>
      flow.id === own.flow.id
        ? flow
        : {
            ...flow,
            targets: flow.targets.map((target) => ({
              ...target,
              endings: target.endings.map((ending) =>
                ending.kind === "answer" && ending.outcome === "failure"
                  ? { ...ending, status: 418, messages: other, errorHandler: null }
                  : ending,
              ),
            })),
          },
    );
    const said = new Set(saidBy(own.flow).map(plain));
    expect(said.has(plain(other[0] ?? ""))).toBe(true);
    // And some other messages, so that there is something to choose from.
    const flows = changed.flows.map((flow, at) => ({
      ...flow,
      targets: flow.targets.map((target) => ({
        ...target,
        endings:
          flow.id === own.flow.id
            ? target.endings
            : target.endings.map((ending, n) =>
                ending.status === 418 && n % 2 === 0
                  ? { ...ending, messages: [`Something else ${at}`] }
                  : ending,
              ),
      })),
    }));
    const again = { ...changed, flows };
    const asked = Array.from({ length: 20 }, (_, seed) =>
      questionsOf(again, buildMap(again), seeded(seed + 1)),
    )
      .flat()
      .filter((one) => one.kind === "stop" && one.about.detail === about);
    expect(asked.length).toBeGreaterThan(0);
    for (const question of asked) {
      for (const { text } of wrong(question)) expect(said).not.toContain(plain(text));
    }
  });

  it("makes a page no choice if one of its requests is not certain", () => {
    const { data } = thumbify();
    const login = data.overview.pages.find(({ path }) => path === "/login");
    const [lost] = login?.flowIds ?? [];
    const changed = change((flow) =>
      flow.id === lost ? { ...flow, targets: flow.targets.map((one) => ({ ...one, gap })) } : flow,
    );
    const asked = ask(changed).filter(({ kind }) => kind === "page" || kind === "affected");
    expect(asked.length).toBeGreaterThan(0);
    for (const one of asked) expect(wrong(one).map(({ text }) => text)).not.toContain("Login");
  });

  it("leaves no questions if something was left out, or is not loaded yet", () => {
    const { data } = thumbify();
    const { overview } = data;
    const limit = { list: "pages", shown: 1, total: 2 } as const;
    for (const less of [
      { ...data, overview: { ...overview, state: "partial" as const } },
      { ...data, overview: { ...overview, limits: [limit] } },
      { ...data, flows: data.flows.slice(1) },
    ]) {
      expect(ask(less)).toEqual([]);
      expect(quizOf(less, buildMap(less))).toBeNull();
    }
  });
});

describe("a quiz", () => {
  it("has five questions of at least three kinds, and never the same one twice", () => {
    for (const { data, map, name } of all) {
      for (let seed = 1; seed < 30; seed += 1) {
        const quiz = quizOf(data, map, map, seeded(seed)) ?? [];
        expect(quiz, name).toHaveLength(QUIZ_LENGTH);
        expect(new Set(quiz.map(({ kind }) => kind)).size).toBeGreaterThanOrEqual(3);
        const asked = quiz.map(({ about, kind }) => `${kind} ${about.name} ${about.detail}`);
        expect(new Set(asked).size).toBe(QUIZ_LENGTH);
      }
    }
  });

  it("does not ask the same twice if two requests do the same", () => {
    // A small project: one request to save something, sent from two places in the code.
    const { data, map } = all.at(-1) as (typeof all)[number];
    const { overview } = data;
    const first = data.flows.find(({ paths }) => paths[0] === "/api/auth/register");
    const summary = overview.flows.find(({ id }) => id === first?.id);
    if (!first || !summary) throw new Error("No request");
    const both = (ids: string[]) => (ids.includes(first.id) ? [first.id, "twin"] : []);
    const small: ProjectData = {
      ...data,
      flows: [first, { ...first, id: "twin" }],
      overview: {
        ...overview,
        flows: [summary, { ...summary, id: "twin" }],
        pages: overview.pages.map((page) => ({ ...page, flowIds: both(page.flowIds) })),
        shared: overview.shared.map((part) => ({ ...part, flowIds: both(part.flowIds) })),
        routes: overview.routes.map((route) => ({ ...route, flowIds: both(route.flowIds) })),
      },
    };
    const own = buildMap(small, map.site);
    expect(questionsOf(small, own, seeded(1)).length).toBeGreaterThanOrEqual(QUIZ_LENGTH);
    for (let seed = 1; seed < 20; seed += 1) {
      const asked = (quizOf(small, own, own, seeded(seed)) ?? []).map(
        ({ about, kind }) => `${kind} ${about.name} ${about.detail}`,
      );
      expect(new Set(asked).size).toBe(asked.length);
    }
  });

  it("asks nothing about what the user has hidden", () => {
    const { data, map } = all[0] as (typeof all)[number];
    const items = new Map([...map.items].filter(([key]) => !key.startsWith("controllers:")));
    for (let seed = 1; seed < 20; seed += 1) {
      for (const { item } of quizOf(data, map, { items }, seeded(seed)) ?? []) {
        expect(items.has(item)).toBe(true);
      }
    }
  });

  it("is the same with the words of an AI: none of them is in it", async () => {
    const source = previewSource("ready");
    const plain = await source.load();
    const found = await source.explanations?.(undefined, new AbortController().signal);
    if (!found) throw new Error("No texts");
    const { about, actions, pages, purposes, routes, steps } = found.answer;
    const written = { ...plain, about, actions, pages, purposes, routes, steps };
    const map = buildMap(written);
    expect([...map.items.values()].some(({ isNamedByAi }) => isNamedByAi)).toBe(true);
    expect(questionsOf(written, map, seeded(3))).toEqual(
      questionsOf(plain, buildMap(plain), seeded(3)),
    );
  });
});
