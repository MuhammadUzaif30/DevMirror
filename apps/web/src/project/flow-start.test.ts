import { beforeAll, describe, expect, it, vi } from "vitest";
import { type Found, findActions } from "./flow-search";
import { type Entry, BY_ITSELF, EVERYWHERE, ON_PURPOSE, factsOf, startOf } from "./flow-start";
import { isOnPurpose } from "./importance";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";

vi.setConfig({ testTimeout: 30_000 });

let thumbify: ProjectData;
let medislot: ProjectData;

beforeAll(async () => {
  thumbify = await (sampleSource("thumbify") as ProjectSource).load();
  medislot = await (sampleSource("medislot") as ProjectSource).load();
});

const groupsOf = (data: ProjectData) => [...startOf(data).values()];
const entriesOf = (data: ProjectData) =>
  groupsOf(data).flatMap((groups) => groups.flatMap(({ entries }) => entries));
const pagesOf = (data: ProjectData) => new Set(entriesOf(data).flatMap(({ pages }) => pages));

async function find(data: ProjectData, query: string) {
  const entries = entriesOf(data);
  const wordsOf = (keys: readonly string[]) =>
    keys.map((key) => (entries.find((entry) => entry.key === key) as Entry).words);
  const { closest, keys }: Found = await findActions(query, entries);
  return { found: wordsOf(keys), closest: wordsOf(closest) };
}

describe("the list of actions", () => {
  it("begins with what people do on purpose, the most important first", () => {
    for (const groups of [...groupsOf(thumbify), ...groupsOf(medislot)]) {
      expect(groups.map(({ name }) => name)).toEqual([ON_PURPOSE, BY_ITSELF]);
      expect(groups[0]?.entries.every(({ start }) => isOnPurpose(start))).toBe(true);
      expect(groups[1]?.entries.some(({ start }) => isOnPurpose(start))).toBe(false);
    }
    const first = (data: ProjectData) =>
      groupsOf(data)[0]?.[0]?.entries.map(({ label }) => label) ?? [];
    expect(first(medislot)[0]).toBe("Book an appointment");
    expect(first(thumbify)[0]).toBe("Generate a thumbnail");
    expect(first(thumbify).at(-1)).toBe("Log out");
  });

  it("has readable page names, and names the pages of an action that is on several", () => {
    expect(pagesOf(thumbify)).toEqual(
      new Set([
        ...["Home page", "Make a thumbnail", "My thumbnails", "Login", "Prices", "My plan"],
        EVERYWHERE,
      ]),
    );
    const buy = entriesOf(thumbify).find(({ label }) => label === "Buy a plan");
    expect(buy?.page).toBe("Home page and Prices");
    const limit = entriesOf(thumbify).find(({ label }) => label === "See today's limit");
    expect(limit?.page).toBe("Home page and 3 more pages");
  });

  it("splits the name of a page that nobody has named", () => {
    expect(pagesOf({ ...thumbify, pages: [] })).toContain("My generation");
  });

  it("leaves out no request, and none is there twice on a website", () => {
    for (const data of [thumbify, medislot]) {
      const flows = new Set(entriesOf(data).map(({ flow }) => flow.id));
      expect([...flows].sort()).toEqual(data.flows.map(({ id }) => id).sort());
      for (const groups of groupsOf(data)) {
        const own = groups.flatMap(({ entries }) =>
          entries.map(({ flow, label }) => `${flow.id} ${label}`),
        );
        expect(new Set(own).size).toBe(own.length);
      }
    }
  });

  it("has a short name for every action, and says in a few sentences what it is for", () => {
    for (const { about, isByAi, label } of [...entriesOf(thumbify), ...entriesOf(medislot)]) {
      expect(label.split(" ").length, label).toBeLessThanOrEqual(6);
      const sentences = (about ?? "").split(/[.!?](?:\s|$)/).filter(Boolean).length;
      expect(sentences, about ?? "").toBeGreaterThanOrEqual(1);
      expect(sentences, about ?? "").toBeLessThanOrEqual(5);
      expect(isByAi).toBe(true);
    }
    // Without them: the sentences of the contract, and nobody is named as their writer.
    const [plain] = entriesOf({ ...thumbify, actions: [] });
    expect(plain?.about).toBeNull();
    expect(plain?.sentence).toContain(plain?.flow.sentence);
    expect(plain?.isByAi).toBe(false);
  });

  it("has the same thing only once, whichever way it is started", () => {
    const own = entriesOf(thumbify).filter(({ label }) => label === "Generate a thumbnail");
    expect(own).toHaveLength(1);
    // The click and Ctrl + Enter.
    expect(own[0]?.keys.length).toBeGreaterThan(1);
  });

  it("counts how it can end, and says what is not known", () => {
    const by = (data: ProjectData, words: string) =>
      factsOf(entriesOf(data).find((entry) => entry.words === words) as Entry);
    expect(by(medislot, "clicks Book an appointment")).toMatchObject({
      login: "Needs a login as patient",
      good: "1 way to succeed",
      bad: "13 ways to fail",
    });
    expect(by(medislot, "creates an account").login).toBe("No login needed");
    expect(by(medislot, "sends the login form of the panel").targets).toBe(2);
    expect(by(thumbify, "clicks Download")).toMatchObject({
      login: "Not known if a login is needed",
      good: "How it succeeds is not known",
      isGoodKnown: false,
    });
  });
});

describe("the search", () => {
  it("finds an action by its name, page, sentence, route and message", async () => {
    expect((await find(thumbify, "delete my picture")).found[0]).toBe(
      "clicks Delete on a thumbnail",
    );
    expect((await find(thumbify, "my plan")).found).toContain("clicks Manage subscription");
    expect((await find(thumbify, "shared computer")).found).toContain("clicks Log out");
    expect((await find(medislot, "/api/payments/verify")).found[0]).toBe("comes back from paying");
    expect((await find(medislot, "someone just booked that time")).found).toContain(
      "clicks Book an appointment",
    );
  });

  it("knows the forms of a word, and forgets the small ones", async () => {
    const cancelled = await find(medislot, "show me what happens when a visit gets cancelled");
    expect(cancelled.found).toContain("cancels an appointment");
    expect((await find(medislot, "what happens when")).found).toHaveLength(
      entriesOf(medislot).length,
    );
  });

  it("does not take one word of two for the whole wish", async () => {
    // Thumbnails can be deleted, and accounts created: nobody can delete an account.
    expect((await find(thumbify, "delete my account")).found).toEqual([]);
  });

  it("names the three closest when nothing fits", async () => {
    const { closest, found } = await find(thumbify, "dowload pictre");
    expect(found).toEqual([]);
    expect(closest).toHaveLength(3);
    expect(closest).toContain("clicks Download");
  });
});
