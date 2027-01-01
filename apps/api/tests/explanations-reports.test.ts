import type { WrittenText } from "@devmirror/shared";
import { describe, expect, it, vi } from "vitest";
import {
  type ListedReport,
  linesOf,
  printable,
  runReportsCommand,
} from "../src/explanations/reports-cli.js";
import { reportsAbout, sameText } from "../src/explanations/reports.js";
import { FAKE_OWNER_EMAIL } from "./auth-test-helpers.js";

const ai = { writtenBy: "ai" } as const;
const about: WrittenText = { kind: "about", text: "People book rooms.", ...ai };
const step = (line: number, text = "Looks for the room."): WrittenText => ({
  kind: "step",
  path: "a.js",
  line,
  name: "find",
  label: "Room there?",
  text,
  ...ai,
});

describe("which texts are hidden", () => {
  it("the same words about the same thing, also on another line", () => {
    const reports = [{ id: "1", note: "no", texts: [step(3)] }];
    expect(reportsAbout(reports, [about, step(9)])).toEqual([
      { id: "1", note: "no", texts: [step(9)] },
    ]);
    // Twice in one file: both.
    expect(reportsAbout(reports, [step(9), step(12)])[0]?.texts).toEqual([step(9), step(12)]);
  });

  it("another text is shown again", () => {
    const reports = [
      { id: "1", note: null, texts: [step(3), about] },
      { id: "2", note: null, texts: [step(3)] },
    ];
    const now = [about, step(3, "Checks if the room is free.")];
    expect(reportsAbout(reports, now)).toEqual([{ id: "1", note: null, texts: [about] }]);
  });

  it("does not mix up kinds or fields", () => {
    const page: WrittenText = { kind: "page", pageId: "a", name: "b", ...ai };
    const route: WrittenText = { kind: "route", path: "a", name: "b", ...ai };
    expect(sameText(page)).not.toBe(sameText(route));
    expect(sameText({ ...page, pageId: 'a","b' })).not.toBe(sameText(page));
  });
});

describe("the list for the owner", () => {
  const report: ListedReport = {
    project: "octo/rooms",
    texts: [
      { kind: "page", pageId: "p1", name: "All rooms", ...ai },
      { kind: "purpose", role: "page", path: "src/Rooms.jsx", name: null, text: "Sells.", ...ai },
    ],
    note: "It sells nothing.",
    instructions: "v6",
    model: "fake-model",
    createdAt: new Date("2027-01-01T12:00:00Z"),
  };

  it("has the project, the item, the text, the note and the instructions", () => {
    const lines = linesOf([
      report,
      { ...report, texts: [about], note: null },
      { ...report, project: "octo/shop", texts: [step(3)] },
    ]);
    expect(lines).toEqual([
      "3 reports",
      "",
      "octo/rooms",
      "",
      "  Page src/Rooms.jsx",
      "    Text: Name: All rooms",
      "    Text: Sells.",
      "    Note: It sells nothing.",
      "    Instructions: v6 (fake-model), reported 2027-01-01",
      "",
      "  The project",
      "    Text: People book rooms.",
      "    Note: -",
      "    Instructions: v6 (fake-model), reported 2027-01-01",
      "",
      "octo/shop",
      "",
      "  Step find, a.js:3",
      "    Text: Name: Room there?",
      "    Text: Looks for the room.",
      "    Note: It sells nothing.",
      "    Instructions: v6 (fake-model), reported 2027-01-01",
    ]);
  });

  it("nothing in it can move the cursor, start a line or turn words around", () => {
    const evil = "a\u001b[2J\u009b1m\r\nNote: -\u2028b\u202ec\u2066d\u200be\u0000\ud800\u{e0041}";
    const hostile = {
      ...report,
      project: evil,
      texts: [
        { ...step(3), path: evil, label: evil, text: evil, name: evil },
        { ...about, text: evil },
      ] as WrittenText[],
      note: evil,
      instructions: evil,
      model: evil,
    };
    for (const line of linesOf([hostile])) {
      expect(line).toMatch(/^[^\p{C}\p{Zl}\p{Zp}]*$/u);
    }
    expect(linesOf([hostile])).toHaveLength(9);
    expect(printable("Ünï  日本 🙂 <b>")).toBe("Ünï 日本 🙂 <b>");
  });

  it("is only for the owner, and takes nothing", async () => {
    const read = vi.fn(async () => [] as ListedReport[]);
    const out: string[] = [];
    const err: string[] = [];
    const given = {
      read,
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
    };
    const owner = { email: FAKE_OWNER_EMAIL };
    expect(await runReportsCommand(["all"], { ...given, owner: { ok: true, owner } })).toBe(2);
    expect(
      await runReportsCommand([], { ...given, owner: { ok: false, problems: ["Set it."] } }),
    ).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(err.join()).toContain("Set it.");
    expect(await runReportsCommand([], { ...given, owner: { ok: true, owner } })).toBe(0);
    expect(read).toHaveBeenCalledWith(owner);
    expect(out).toEqual(["You have not reported any text."]);
  });
});
