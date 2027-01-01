import { beforeAll, describe, expect, it } from "vitest";
import type { FlowDetail, FlowTarget } from "@devmirror/shared";
import { type ProjectMap, buildMap } from "./model";
import {
  LEAST_LENGTH,
  QUIZ_LENGTH,
  type Question,
  type QuestionKind,
  keyOf,
  questionsOf,
  quizOf,
} from "./quiz";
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

const isRefusal = ({ status }: FlowTarget["endings"][number]) => status === 401 || status === 403;
/** The same project, with other facts about its requests. */
const withTargets = (
  data: ProjectData,
  change: (target: FlowTarget) => FlowTarget,
): ProjectData => ({
  ...data,
  flows: data.flows.map((flow) => ({ ...flow, targets: flow.targets.map(change) })),
});
const kindsOf = (data: ProjectData, site: string | undefined) =>
  [1, 2, 3, 4].flatMap((seed) =>
    questionsOf(data, buildMap(data, site), seeded(seed)).map(({ kind }) => kind),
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
      expect(question.light().items.get(question.item)).toBe(0);
      for (const key of question.light().items.keys()) expect(map.items.has(key)).toBe(true);
    }
  });

  it("does not always have its answer at the same place", () => {
    const places = everything().map(({ question: { choices } }) =>
      choices.findIndex(({ isRight }) => isRight),
    );
    for (const at of [0, 1, 2, 3]) expect(places).toContain(at);
  });
});

const READS = /\.(find|findOne|findById|count\w*|exists|distinct|aggregate)$/;
const changedBy = (data: ProjectData, address: string) =>
  new Set(
    stepsOf(data, address)
      .filter(({ kind, name }) => kind === "database" && !READS.test(name))
      .map(({ name }) => name.split(".")[0]),
  );
const locksOf = ({ overview }: ProjectData, address: string | null) =>
  overview.routes
    .filter(({ method, path }) => `${method} ${path}` === address)
    .map(({ lock }) => lock);
/** All requests that go through this function. */
const through = ({ flows }: ProjectData, { about: { detail } }: Question) => {
  const [name, file] = detail.split(" in ");
  return flows.filter(({ targets }) =>
    targets.some(({ steps }) =>
      steps.some((step) => step.name === name && step.place?.path.endsWith(`/${file}`)),
    ),
  );
};
const IN_OR_OUT = /log-?(in|out)|sign-?(in|out|up)|register|\bauth\b/i;

describe("the right answer is a fact, and no other choice can be right", () => {
  it("about whose request is accepted", () => {
    for (const { data, question } of of("who")) {
      const [lock] = locksOf(data, question.about.detail);
      expect(right(question)).toBe(
        lock?.login === "required"
          ? `Only ${lock.role} accounts`
          : "Everybody, also without a login",
      );
      // Who does not know that a check was found, is not told that there is none.
      expect(lock?.login).not.toBe("unknown");
      expect(wrong(question).map(({ text }) => text)).not.toContain(`Only ${lock?.role} accounts`);
    }
  });

  it("about an account of another kind", () => {
    for (const { data, question } of of("role")) {
      const role = locksOf(data, question.about.detail)[0]?.role?.split(" or ") ?? [];
      const who = /logged in as (\S+) sends/.exec(question.text)?.[1] ?? "";
      expect(role.length).toBeGreaterThan(0);
      expect(right(question)).toBe(
        role.includes(who)
          ? `It does the work: this is for ${role.join(" or ")} accounts`
          : `It stops: this is only for ${role.join(" or ")} accounts`,
      );
      for (const { text } of wrong(question)) {
        // Another reason for the same end would be half right.
        if (/^It stops/.test(text)) expect(role.some((one) => text.includes(one))).toBe(false);
      }
    }
  });

  it("about the check that stops whoever is not logged in", () => {
    for (const { data, question } of of("login")) {
      const [lock] = locksOf(data, question.about.detail);
      const steps = stepsOf(data, question.about.detail);
      const guard = steps.find(({ name }) => name === right(question));
      expect(lock?.login).toBe("required");
      expect(guard?.place).toEqual(lock?.place);
      const before = steps.slice(0, steps.indexOf(guard as (typeof steps)[number]));
      expect(before.some(({ kind }) => kind === "controller")).toBe(false);
      const checks = data.flows
        .flatMap(({ targets }) => targets.flatMap((one) => one.steps))
        .filter(({ kind }) => kind === "check")
        .map(({ name }) => name);
      const others = wrong(question).filter(({ detail }) => detail !== null);
      expect(others.length).toBeGreaterThan(0);
      for (const { text } of others) expect(checks).toContain(text);
    }
  });

  it("about what still works without a login", () => {
    // No route of the examples that changes something is open, so one of them forgets its check.
    const { data, map } = all.at(-1) as (typeof all)[number];
    const open = { login: "not_required", role: null, sentence: "", place: null } as const;
    const [forgotten, ...others] = data.overview.routes.filter(({ method }) => method === "DELETE");
    expect(others).toEqual([]);
    const changed: ProjectData = {
      ...data,
      flows: data.flows.map((flow) => ({
        ...flow,
        targets: flow.targets.map((one) =>
          one.routeId === forgotten?.id
            ? { ...one, lock: open, endings: one.endings.filter((end) => !isRefusal(end)) }
            : one,
        ),
      })),
      overview: {
        ...data.overview,
        routes: data.overview.routes.map((one) =>
          one === forgotten ? { ...one, lock: open } : one,
        ),
      },
    };
    const asked = [1, 2, 3, 4].flatMap((seed) =>
      questionsOf(changed, buildMap(changed, map.site), seeded(seed)).filter(
        ({ kind }) => kind === "open",
      ),
    );
    expect(asked).toHaveLength(4);
    for (const { choices } of asked) {
      for (const { detail, isRight } of choices) {
        expect(locksOf(changed, detail)[0]?.login).toBe(isRight ? "not_required" : "required");
        expect(detail === `DELETE ${forgotten?.path}`).toBe(isRight);
        // Reading among things that are changed would be the odd one out.
        expect(detail).not.toMatch(/^GET/);
      }
    }
    // Nor does any check stop it: that is the answer now and then.
    const about = [1, 2, 3, 4].flatMap((seed) =>
      questionsOf(changed, buildMap(changed, map.site), seeded(seed)).filter(
        ({ about: { detail }, kind }) => kind === "login" && detail === `DELETE ${forgotten?.path}`,
      ),
    );
    expect(about.map(right)).toEqual(Array(4).fill("None: the server does what was asked for"));
    // Where every choice would say in its name that it needs a login, nothing is asked.
    for (const { question } of everything()) expect(question.kind).not.toBe("open");
  });

  it("about what is saved", () => {
    for (const { data, map, question } of of("saved")) {
      const changed = [...changedBy(data, question.about.detail)].sort();
      const filesOf = (names: readonly (string | undefined)[]) =>
        names.map((name) => map.items.get(`models:${name}`)?.path.split("/").at(-1)).join(", ");
      const sorted = (text: string | null) => (text ?? "").split(", ").sort().join(", ");
      for (const { detail, isRight } of question.choices) {
        expect(sorted(detail) === sorted(filesOf(changed))).toBe(isRight);
      }
    }
  });

  it("about what comes after a check", () => {
    for (const { data, question } of of("next")) {
      const steps = stepsOf(data, question.about.detail).filter(({ depth }) => depth === 0);
      const named = [...question.why.matchAll(/“([^”]+)”/g)].map(([, name]) => name);
      const at = steps.findIndex(({ name }) => name === named[0]);
      const next = steps[at + 1];
      expect(next?.name).toBe(named[1]);
      expect(next?.kind === "controller").toBe(
        right(question) === "The server does what was asked for",
      );
    }
  });

  it("about what needs a part", () => {
    for (const { data, question } of of("actions")) {
      const paths = new Set(
        through(data, question).flatMap((flow) => flow.targets.map(({ routeId }) => routeId)),
      );
      for (const { detail, isRight } of question.choices) {
        const route = data.overview.routes.find(
          ({ method, path }) => `${method} ${path}` === detail,
        );
        expect(paths.has(route?.id ?? "")).toBe(isRight);
        expect(detail).not.toMatch(IN_OR_OUT);
      }
    }
  });

  it("about the pages where a request could fail", () => {
    for (const { data, map, question } of of("pages")) {
      const starting = new Set(
        through(data, question).flatMap(({ starts }) => starts.map(({ pageId }) => pageId)),
      );
      expect(question.choices).toHaveLength(4);
      for (const { detail, isRight, text } of question.choices) {
        const pages = pagesOf(data, map, detail, text);
        expect(pages.length, text).toBeGreaterThan(0);
        expect(pages.some(({ id }) => starting.has(id))).toBe(isRight);
        // Only pages that also send requests, and not only to get in.
        expect(pages.some(({ flowIds }) => flowIds.length > 0)).toBe(true);
        expect(text).not.toMatch(/not found|^log ?in$|^register$/i);
      }
    }
  });
});

describe("nothing can be guessed from the words", () => {
  const words = (text: string) =>
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((one) => one.length > 3);

  it("of a part and the answer", () => {
    for (const kind of ["actions", "pages"] as const) {
      for (const { question } of of(kind)) {
        const own = words(`${question.about.name} ${question.about.detail.split(" in ")[0]}`);
        expect(words(right(question)).filter((one) => own.includes(one))).toEqual([]);
      }
    }
  });

  it("of an address or a name that says the role", () => {
    for (const kind of ["who", "role"] as const) {
      for (const { data, question } of of(kind)) {
        const role = locksOf(data, question.about.detail)[0]?.role?.split(" or ") ?? [];
        for (const one of role) {
          expect(words(`${question.about.name} ${question.about.detail}`)).not.toContain(one);
        }
      }
    }
  });

  it("and what only runs after an error is no part of the way", () => {
    // A picture is only removed when the doctor could not be saved.
    for (const { question } of of("actions")) expect(question.about.name).not.toBe("Remove image");
    // A thumbnail is only deleted again when it could not be made.
    for (const { question } of of("saved")) expect(question.why).not.toMatch(/findByIdAndDelete/);
  });

  it("of one thing that is saved and named in the question, if nothing else is looked at", () => {
    for (const { data, question } of of("saved")) {
      const looked = stepsOf(data, question.about.detail).filter(({ kind }) => kind === "database");
      expect(new Set(looked.map(({ name }) => name.split(".")[0])).size).toBeGreaterThan(1);
    }
  });

  it("of the usual order of the checks", () => {
    for (const { question } of of("next")) {
      expect(right(question)).not.toBe("The server does what was asked for");
      expect(`${question.text} ${right(question)}`).not.toMatch(/logged in.*The check of what was/);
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

  it("does not say that a route is open if that is not known", () => {
    const { data } = all[0] as (typeof all)[number];
    const unknown = { login: "unknown", role: null, sentence: "", place: null } as const;
    const changed: ProjectData = {
      ...data,
      flows: data.flows.map((flow) => ({
        ...flow,
        targets: flow.targets.map((one) => ({ ...one, lock: unknown })),
      })),
      overview: {
        ...data.overview,
        routes: data.overview.routes.map((route) => ({ ...route, lock: unknown })),
      },
    };
    const kinds = questionsOf(changed, buildMap(changed), seeded(1)).map(({ kind }) => kind);
    for (const kind of ["who", "role", "login", "open"]) expect(kinds).not.toContain(kind);
  });

  it("asks nothing about a login that only some requests need, and calls nothing a login check", () => {
    for (const { data, map } of all) {
      const optional = <T extends { lock: FlowTarget["lock"] }>(one: T): T =>
        one.lock?.login === "required"
          ? { ...one, lock: { ...one.lock, login: "unknown", role: null, sentence: "Some." } }
          : one;
      const changed = withTargets(data, optional);
      const { overview } = changed;
      const routes = overview.routes.map(optional);
      const own = { ...changed, overview: { ...overview, routes } } as ProjectData;
      const asked = [1, 2, 3, 4].flatMap((seed) =>
        questionsOf(own, buildMap(own, map.site), seeded(seed)),
      );
      const kinds = asked.map(({ kind }) => kind);
      for (const kind of ["who", "role", "login", "open"]) expect(kinds).not.toContain(kind);
      const words = asked.flatMap(({ text, why, choices }) => [
        text,
        why,
        ...choices.map((c) => c.text),
      ]);
      expect(words.join(" ")).not.toMatch(/logged in|needs? a login|login check/i);
    }
  });

  it("asks nothing about an account that the work itself can still refuse", () => {
    for (const { data, map } of all) {
      const changed = withTargets(data, (target) => {
        const work = target.steps.find(({ kind }) => kind === "controller");
        const some = target.endings.find(({ kind }) => kind === "answer");
        if (!work || !some) return target;
        const end = { ...some, outcome: "failure" as const, status: 403, stepIds: [work.id] };
        return { ...target, endings: [...target.endings, end] };
      });
      const kinds = kindsOf(changed, map.site);
      expect(kinds.length).toBeGreaterThan(0);
      for (const kind of ["who", "role", "open"]) expect(kinds).not.toContain(kind);
    }
  });

  it("asks nothing about what is saved after a calculation: it can save its result", () => {
    expect(all.flatMap(({ data, map }) => kindsOf(data, map.site))).toContain("saved");
    for (const { data, map } of all) {
      const changed = withTargets(data, (target) => ({
        ...target,
        steps: target.steps.flatMap((step) =>
          step.kind === "database"
            ? [step, { ...step, id: `${step.id}+`, name: "Bill.aggregate" }]
            : [step],
        ),
      }));
      expect(kindsOf(changed, map.site)).not.toContain("saved");
    }
  });

  it("says nothing about a missing login in a project that has none", () => {
    const open = { login: "not_required", role: null, sentence: "", place: null } as const;
    for (const { data, map } of all) {
      const changed = withTargets(data, (target) => ({
        ...target,
        lock: open,
        endings: target.endings.filter((end) => !isRefusal(end)),
      }));
      const { overview } = changed;
      const routes = overview.routes.map((route) => ({ ...route, lock: open }));
      const kinds = kindsOf({ ...changed, overview: { ...overview, routes } }, map.site);
      for (const kind of ["who", "role", "login", "open"]) expect(kinds).not.toContain(kind);
    }
  });

  it("names the check that looks at the role, and not the one before it", () => {
    const { data, map } = all.find(
      ({ name }) => name === "medislot medislot-frontend",
    ) as (typeof all)[number];
    const changed = withTargets(data, (target) => {
      const at = target.steps.findIndex(({ kind, depth }) => kind === "check" && depth === 0);
      const guard = target.steps[at];
      if (!guard || target.lock?.login !== "required") return target;
      const steps = [...target.steps];
      steps.splice(at + 1, 0, { ...guard, id: "allow", name: "allow" });
      const some = target.endings.find(isRefusal);
      const refused = (status: number, id: string) =>
        some ? [{ ...some, status, stepIds: [id] }] : [];
      const endings = target.endings.filter((end) => !isRefusal(end));
      return {
        ...target,
        steps,
        endings: [...endings, ...refused(401, guard.id), ...refused(403, "allow")],
      };
    });
    const asked = [1, 2, 3, 4].flatMap((seed) =>
      questionsOf(changed, buildMap(changed, map.site), seeded(seed)).filter(({ kind }) =>
        ["who", "role"].includes(kind),
      ),
    );
    expect(asked.length).toBeGreaterThan(0);
    for (const { why } of asked) expect(why).toContain("“allow” in ");
  });

  it("makes a page no choice if one of its requests is not certain", () => {
    const { data, map } = all.find(({ name }) => name.endsWith("admin")) as (typeof all)[number];
    const asked = (own: ProjectData) =>
      [1, 2, 3].flatMap((seed) =>
        questionsOf(own, buildMap(own, map.site), seeded(seed)).filter(
          ({ kind }) => kind === "pages",
        ),
      );
    const [some] = asked(data).flatMap(wrong);
    const page = pagesOf(data, map, some?.detail ?? null, some?.text ?? "").find(
      ({ flowIds }) => flowIds.length > 0,
    );
    const [lost] = page?.flowIds ?? [];
    expect(lost).toBeDefined();
    const flows = data.flows.map((flow) =>
      flow.id === lost ? { ...flow, targets: flow.targets.map((one) => ({ ...one, gap })) } : flow,
    );
    for (const one of asked({ ...data, flows })) {
      expect(one.choices.map(({ detail }) => detail)).not.toContain(some?.detail);
    }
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
  it("has three to five questions of more than one kind, and never the same one twice", () => {
    for (const { data, map, name } of all) {
      for (let seed = 1; seed < 30; seed += 1) {
        const quiz = quizOf(data, map, map, seeded(seed)) ?? [];
        expect(quiz.length, name).toBeGreaterThanOrEqual(LEAST_LENGTH);
        expect(quiz.length, name).toBeLessThanOrEqual(QUIZ_LENGTH);
        expect(new Set(quiz.map(({ kind }) => kind)).size).toBeGreaterThanOrEqual(2);
        expect(new Set(quiz.map(keyOf)).size).toBe(quiz.length);
      }
    }
  });

  it("does not tell the answer of one question in another", () => {
    for (const { data, map } of all) {
      for (let seed = 1; seed < 30; seed += 1) {
        const touched = (quizOf(data, map, map, seeded(seed)) ?? []).flatMap((one) => one.touches);
        expect(new Set(touched).size).toBe(touched.length);
      }
    }
  });

  it("asks something else the next time, and starts again when nothing is left", () => {
    const { data, map } = all[0] as (typeof all)[number];
    const first = quizOf(data, map, map, seeded(1)) ?? [];
    const before = new Set(first.map(keyOf));
    const second = quizOf(data, map, map, seeded(2), before) ?? [];
    expect(second.length).toBeGreaterThanOrEqual(LEAST_LENGTH);
    expect(second.map(keyOf).filter((key) => !before.has(key)).length).toBeGreaterThan(0);
    const everythingAsked = new Set(
      [1, 2, 3, 4, 5, 6].flatMap((seed) => questionsOf(data, map, seeded(seed)).map(keyOf)),
    );
    expect(quizOf(data, map, map, seeded(3), everythingAsked)).not.toBeNull();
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
    const asked = (data: ProjectData) =>
      questionsOf(data, buildMap(data), seeded(3)).map((one) => ({ ...one, light: one.light() }));
    expect(asked(written)).toEqual(asked(plain));
  });
});
