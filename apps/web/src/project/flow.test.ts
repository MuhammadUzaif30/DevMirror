import { describe, expect, it, vi } from "vitest";
import { flowAddress, flowSearch, tabOf } from "./address";
import { PROBLEMS, endingsOf, pagesOf, siteOf, usualEnding } from "./flow-choices";
import {
  DETAILED,
  SIMPLE,
  columnsFor,
  crossings,
  edgesOf,
  layoutOf,
  noteSpace,
  placeSteps,
} from "./flow-layout";
import {
  areaMeaning,
  messageAt,
  noteAt,
  placeWords,
  readingTime,
  screenText,
  textsOf,
} from "./flow-text";
import type { FlowDetail, FlowEnding } from "@devmirror/shared";
import { type Journey, type View, type Way, journeyOf, lastShared, sameStop } from "./journey";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";

// Every ending of every request takes its time on a busy computer.
vi.setConfig({ testTimeout: 30_000 });

const source = (name: string) => sampleSource(name) as ProjectSource;
const load = (name: string): Promise<ProjectData> => source(name).load();
const [thumbify, medislot, gap] = await Promise.all(["thumbify", "medislot", "java"].map(load));
if (!thumbify || !medislot || !gap) throw new Error("no samples");

const BOOK = "fb17f0a92121b";
const PAY = "fba93c52c57d1";
const LOGIN = "f96f237e5f97c";
const DOWNLOAD = "ff2e55aa25e15";

function wayOf(data: ProjectData, flowId: string, wanted?: string, failing?: string): Way {
  const flow = data.flows.find(({ id }) => id === flowId);
  const start = flow?.starts[0];
  const target = flow?.targets[0];
  if (!flow || !start || !target) throw new Error("no such request");
  const ending =
    wanted === undefined
      ? usualEnding(target)
      : (target.endings.find(
          ({ messages, id }) => id === wanted || messages[0]?.includes(wanted),
        ) ?? null);
  return { flow, start, target, ending, failing };
}
const namesOf = ({ places, visits }: Journey) =>
  visits.map(({ place }) => places.get(place)?.name ?? "");

/** Every ending of every request, in both views. */
const all = [thumbify, medislot].flatMap((data) =>
  data.flows.flatMap((flow) =>
    flow.targets.flatMap((target) =>
      (target.endings.length > 0 ? target.endings : [null]).flatMap((ending: FlowEnding | null) =>
        (["simple", "detailed"] as const).map((view: View) => {
          const start = flow.starts[0] as (typeof flow.starts)[number];
          const way: Way = { flow, start, target, ending, failing: undefined };
          return { way, journey: journeyOf(way, view) };
        }),
      ),
    ),
  ),
);

describe("a message without known words", () => {
  const effect = { kind: "message", text: null, fields: [], certain: true, sentence: "" };
  const ending = (messages: string[], otherMessages = false) =>
    ({
      messages,
      otherMessages,
      screen: { sentence: "", effects: [effect], gap: null },
    }) as unknown as FlowEnding;

  it("names what the server answers, and claims nothing about the page", () => {
    expect(screenText(ending(["Invalid request"]), "simple").lines).toEqual([
      "A message appears. The server answers “Invalid request”. Whether the page uses the same words is not known.",
    ]);
    expect(screenText(ending(["A", "B"]), "simple").lines[0]).toContain("“A” or “B”.");
    expect(screenText(ending(["A"], true), "simple").lines[0]).toContain("“A” or another message.");
    for (const messages of [[], ["A", "B", "C"]]) {
      expect(screenText(ending(messages), "simple").lines).toEqual([
        "A message appears. Its words are not known from the code.",
      ]);
    }
  });
});

describe("the way of a request", () => {
  it("goes through every step of a success in the order of the code", () => {
    const journey = journeyOf(wayOf(medislot, BOOK), "detailed");
    expect(namesOf(journey).slice(0, 2)).toEqual(["DoctorDetail", "BookingPanel"]);
    expect(namesOf(journey).slice(3, 15)).toEqual([
      "rejectOperators",
      "requireRole",
      "verifyToken",
      "jwt.verify",
      "User.findById",
      "validate",
      "book",
      "bookAppointment",
      "assertDateOpen",
      "findDoctor",
      "Doctor.findById",
      "Appointment.create",
    ]);
    expect(journey.visits.map(({ place }) => place).slice(-2)).toEqual(["answer", "screen"]);
    expect(journey.visits).toHaveLength(17);
    expect(journey.never.size).toBe(0);
  });

  it("turns back where a failure happens, and leaves the rest dark", () => {
    const journey = journeyOf(wayOf(medislot, BOOK, "This doctor isn’t taking"), "detailed");
    const dark = [...journey.never].map((key) => journey.places.get(key)?.name);
    expect(dark).toContain("Appointment.create");
    expect(namesOf(journey)).not.toContain("Appointment.create");
    expect(journey.visits[journey.failsAt]?.fate).toBe("fail");
    const texts = textsOf(medislot);
    const way = wayOf(medislot, BOOK, "This doctor isn’t taking");
    expect(noteAt(way, journey, journey.failsAt, texts).alarm).toContain(
      "Everything after this never happened.",
    );
  });

  it("reaches the last step before it fails there", () => {
    const way = wayOf(medislot, BOOK, "Someone just booked");
    const journey = journeyOf(way, "detailed");
    const failed = journey.visits[journey.failsAt];
    expect(journey.places.get(failed?.place ?? "")?.name).toBe("Appointment.create");
    expect(messageAt(way, journey, journey.failsAt)).toMatchObject({
      status: "409",
      text: "Someone just booked that slot. Please choose another time.",
      tone: "bad",
    });
    expect(screenText(way.ending as FlowEnding, "simple").message).toBe(
      "Someone just booked that slot. Please choose another time.",
    );
  });

  it("passes the error handler on its way back", () => {
    const journey = journeyOf(wayOf(medislot, BOOK, "Someone just booked"), "detailed");
    const kinds = journey.visits.map(({ place }) => journey.places.get(place)?.kind);
    expect(kinds.slice(-3)).toEqual(["handler", "answer", "screen"]);
  });

  it("breaks between browser and server when nobody answers", () => {
    const journey = journeyOf(wayOf(medislot, BOOK, "t1.e14"), "detailed");
    expect(journey.visits.map(({ fate }) => fate)).toContain("lost");
    expect(namesOf(journey)).not.toContain("rejectOperators");
    expect(journey.visits.at(-1)?.place).toBe("screen");
  });

  it("passes the steps that happen only sometimes, and says so", () => {
    const way = wayOf(medislot, PAY);
    const journey = journeyOf(way, "detailed");
    const at = journey.visits.findIndex(({ place }) => journey.places.get(place)?.sometimes);
    expect(at).toBeGreaterThan(0);
    expect(noteAt(way, journey, at, textsOf(medislot)).lines).toContain(
      "This happens only sometimes.",
    );
  });

  it("stops at a gap, with its sentence and nothing behind it", () => {
    const way = wayOf(thumbify, DOWNLOAD);
    const journey = journeyOf(way, "detailed");
    expect(journey.visits.at(-1)?.fate).toBe("gap");
    expect(journey.places.has("answer")).toBe(false);
    expect(noteAt(way, journey, journey.visits.length - 1, textsOf(thumbify)).alarm).toEqual([
      way.target.gap?.sentence,
    ]);
    for (const flow of gap.flows) {
      const own = journeyOf(wayOf(gap, flow.id), "detailed");
      if (flow.targets[0]?.gap) expect(own.visits.at(-1)?.fate).toBe("gap");
    }
  });

  it("has the groups in the order of the contract", () => {
    const way = wayOf(medislot, BOOK);
    const journey = journeyOf(way, "simple");
    expect(journey.visits.map(({ place }) => place)).toEqual([
      "group:page",
      "group:request",
      "group:checks",
      "group:work",
      "group:database",
      "answer",
      "screen",
    ]);
  });
});

describe("changing the view or the ending", () => {
  it("stays at the same point at every step, and comes back to its group", () => {
    for (const { journey, way } of all) {
      const other = journeyOf(way, journey.view === "simple" ? "detailed" : "simple");
      for (const at of journey.visits.keys()) {
        const there = sameStop(journey, at, other);
        expect(other.visits[there]).toBeTruthy();
        if (journey.view === "simple") expect(sameStop(other, there, journey)).toBe(at);
      }
    }
  });

  it("goes back to the last step that both endings share", () => {
    const [good, bad] = [undefined, "Someone just booked"].map((ending) =>
      journeyOf(wayOf(medislot, BOOK, ending), "detailed"),
    ) as [Journey, Journey];
    const at = lastShared(good, bad);
    expect(good.visits[at]?.place).toBe(bad.visits[at]?.place);
    expect(namesOf(good)[at]).toMatch(/Doctor\.findById|Appointment\.create/);
    const lost = journeyOf(wayOf(medislot, BOOK, "t1.e14"), "detailed");
    expect(namesOf(good)[lastShared(good, lost)]).not.toBe("rejectOperators");
  });
});

describe("the page of a request", () => {
  it("is the one where this start is, not the first one", () => {
    const flow = thumbify.flows.find(({ id }) => id === "fcf7bd10ed496") as FlowDetail;
    const start = flow.starts.find(({ id }) => id === "a6") as FlowDetail["starts"][number];
    const target = flow.targets[0] as FlowDetail["targets"][number];
    const way = { flow, start, target, ending: usualEnding(target) };
    const note = noteAt(way, journeyOf(way, "simple"), 0, new Map());
    expect(note.lines).toEqual([start.sentence]);
  });
});

describe("the choices", () => {
  it("has one page list for each website", () => {
    const siteOfFlow = (id: string) =>
      siteOf(medislot, medislot.flows.find((flow) => flow.id === id)?.starts[0]);
    const [patient, admin] = [siteOfFlow(BOOK), siteOfFlow("f118f8873468b")];
    expect(pagesOf(medislot, patient).map(({ name }) => name)).toContain("One doctor");
    expect(pagesOf(medislot, admin).map(({ name }) => name)).toContain("Add a doctor");
    expect(pagesOf(medislot, admin).map(({ name }) => name)).not.toContain("One doctor");
  });

  it("has a text for every action of both samples", () => {
    for (const data of [thumbify, medislot]) {
      for (const flow of data.flows) {
        for (const start of flow.starts) {
          const own = data.actions.find(
            (one) => one.flowId === flow.id && one.startId === start.id,
          );
          expect(own?.text).toBeTruthy();
        }
      }
    }
  });

  it("puts the success first and the common problems last", () => {
    const { target } = wayOf(medislot, BOOK);
    const list = endingsOf(medislot.flows, target);
    expect(list[0]?.ending.outcome).toBe("success");
    const common = list.flatMap(({ problem }) => (problem === null ? [] : [PROBLEMS[problem]]));
    expect(common).toEqual(
      expect.arrayContaining(["Not logged in", "Session expired", "Server not reachable"]),
    );
    expect(list.find(({ label }) => label.startsWith("Someone just booked"))?.problem).toBeNull();
  });

  it("does not choose between two possible targets", () => {
    const flow = medislot.flows.find(({ id }) => id === LOGIN);
    expect(flow?.targets.map(({ certainty, path }) => `${certainty} ${path}`)).toEqual([
      "possible /api/admin/login",
      "possible /api/doctor/login",
    ]);
  });
});

describe("the picture", () => {
  it("lays no step over another and gives every line its way", () => {
    for (const { journey } of all) {
      const metrics =
        journey.view === "simple"
          ? SIMPLE
          : { ...DETAILED, columns: columnsFor(journey, 1320, 390) };
      const layout = layoutOf(journey, metrics);
      const cells = [...layout.cells.values()];
      cells.forEach((a, i) =>
        cells.slice(i + 1).forEach((b) => {
          const isOver = a.row === b.row && a.x < b.x + b.w && b.x < a.x + a.w;
          expect(isOver).toBe(false);
        }),
      );
      const lost = journey.visits.filter(({ fate }) => fate === "lost").length;
      const taken = edgesOf(journey, layout).filter(({ key }) =>
        journey.visits.some((visit) => visit.key === key),
      );
      expect(taken).toHaveLength(journey.visits.length - 1 - lost);
    }
  });

  it("keeps every note in the area of its step, and clear of the lines", () => {
    for (const { journey } of all) {
      const metrics = journey.view === "simple" ? SIMPLE : DETAILED;
      const layout = layoutOf(journey, metrics);
      const edges = edgesOf(journey, layout);
      for (const { place: key } of journey.visits) {
        const place = journey.places.get(key);
        const cell = layout.cells.get(key);
        if (!place || !cell) throw new Error("no place");
        const { from, to } = noteSpace(layout, edges, place);
        const area = layout.areas.find((one) => one.key === (place.area ?? "browser"));
        if (!area) throw new Error("no area");
        expect(from).toBeGreaterThan(area.x);
        expect(to).toBeLessThan(area.x + area.w);
        expect(to - from).toBeGreaterThanOrEqual(150);
        for (const x of crossings(edges, cell.row)) expect(x <= from || x >= to).toBe(true);
      }
    }
  });

  it("puts each step next to the one before it", () => {
    for (const columns of [1, 2, 3, 4]) {
      const lanes = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0].map(Boolean);
      const spots = placeSteps(lanes, columns);
      expect(spots).toHaveLength(lanes.length);
      spots.slice(1).forEach((spot, at) => {
        const before = spots[at];
        if (!before) return;
        const down = spot.row - before.row;
        expect([0, 1]).toContain(down);
        // On the server: to the side or down, never both.
        if (spot.column !== null && before.column !== null) {
          expect(Math.abs(spot.column - before.column) + down).toBe(1);
        }
        // From the database back to the nearest place.
        if (spot.column !== null && before.column === null) {
          expect(spot).toEqual({ row: before.row + 1, column: columns - 1 });
        }
      });
    }
  });

  it("says that it works, not OK, and that reading saves nothing", () => {
    const way = wayOf(medislot, "f96f237e5f97c");
    const okay = medislot.flows.find(({ targets: [target] }) =>
      target?.endings.some(
        ({ messages, outcome }) => outcome === "success" && messages[0] === "OK",
      ),
    );
    if (!okay) throw new Error("no such request");
    const reading = wayOf(medislot, okay.id);
    const journey = journeyOf(reading, "simple");
    expect(messageAt(reading, journey, journey.visits.length - 1)).toMatchObject({
      text: "It works",
      status: "200",
    });
    const [target] = okay.targets;
    if (!target) throw new Error("no target");
    expect(endingsOf(medislot.flows, target)[0]?.label).toBe("It works");
    expect(areaMeaning("database", okay)).toBe("Where data is kept");
    expect(areaMeaning("database", way.flow)).toBe("What gets saved");
  });

  it("names every step, and gives time to read", () => {
    const texts = { thumbify: textsOf(thumbify), medislot: textsOf(medislot) };
    for (const { journey, way } of all) {
      const own = thumbify.flows.includes(way.flow) ? texts.thumbify : texts.medislot;
      for (const place of journey.places.values()) {
        if (place.kind === "lost" || place.kind === "gap") continue;
        expect(placeWords(place, own, way.ending).name).not.toBe("");
      }
      for (const at of journey.visits.keys()) {
        const note = noteAt(way, journey, at, own);
        expect(note.title).not.toBe("");
        expect(readingTime(note)).toBeGreaterThanOrEqual(2200);
        expect(JSON.stringify(note)).not.toMatch(/\blive\b/i);
      }
    }
  });
});

describe("the address", () => {
  it("keeps everything that was chosen", () => {
    const search =
      "?tab=flow&flow=f1&start=a1&target=t1&ending=t1.e2&fails=t1.s3&view=detailed&step=4";
    expect(tabOf(search)).toBe("flow");
    expect(flowAddress(search)).toEqual({
      flow: "f1",
      start: "a1",
      target: "t1",
      ending: "t1.e2",
      failing: "t1.s3",
      view: "detailed",
      step: 3,
    });
    expect(flowAddress(flowSearch(flowAddress(search)))).toEqual(flowAddress(search));
  });

  it("does not trust what somebody typed", () => {
    expect(tabOf("?tab=nothing")).toBe("overview");
    // A tab that existed once.
    expect(tabOf("?tab=change&path=a.ts&symbol=x")).toBe("overview");
    expect(flowAddress("?tab=flow&flow=f1&step=-7&view=huge")).toMatchObject({
      step: 0,
      view: "simple",
    });
  });
});
