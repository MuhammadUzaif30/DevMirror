import { describe, expect, it } from "vitest";
import { startOf } from "./flow-start";
import { damageFrom } from "./breaking";
import { shortOf } from "./explain";
import { buildMap } from "./model";
import { namesOf, routeWords } from "./naming";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";

const load = (name: string) => (sampleSource(name) as ProjectSource).load();
const without = (data: ProjectData): ProjectData => ({
  ...data,
  purposes: [],
  pages: [],
  actions: [],
  routes: [],
  steps: [],
});
const entriesOf = (data: ProjectData) =>
  [...startOf(data).values()].flatMap((all) => all.flatMap(({ entries }) => entries));

describe("one name everywhere", () => {
  it.each(["medislot", "thumbify"])(
    "is the same on the map and in the Request flow: %s",
    async (project) => {
      for (const data of [await load(project), without(await load(project))]) {
        const names = namesOf(data);
        for (const { flow, start, label } of entriesOf(data)) {
          expect(label).toBe(names.action(flow.id, start.id));
        }
        const map = buildMap(data);
        const pages = new Set(data.overview.pages.map(({ id }) => names.page(id)));
        for (const { land, name } of map.items.values()) {
          // Two with the same name say in brackets which one is meant.
          if (land === "pages") expect(pages).toContain(name.replace(/ \([^()]+\)$/, ""));
        }
      }
    },
  );

  it("is a readable one, also where nobody has written any", async () => {
    const data = without(await load("medislot"));
    const all = [
      ...data.overview.pages.map(({ id }) => namesOf(data).page(id)),
      ...entriesOf(data).map(({ label }) => label),
    ];
    for (const name of all) {
      expect(name).not.toMatch(/[a-z][A-Z]|Page$|\(\w+s\)$|^Landing$|_/);
      expect(name).toMatch(/^[A-Z]/);
    }
    expect(all).not.toContain("Update me (users)");
  });
});

describe("what a list says about each item", () => {
  it.each(["medislot", "thumbify"])("is not the same on every line: %s", async (project) => {
    for (const data of [await load(project), without(await load(project))]) {
      const map = buildMap(data);
      for (const land of ["checks", "controllers", "services"] as const) {
        const items = [...map.items.values()].filter((one) => one.land === land);
        const said = items.map((item) => shortOf(data, map, item));
        expect(said.join(" ")).not.toContain("Runs before the controller");
        expect(new Set(said).size).toBeGreaterThan(items.length / 2);
      }
    }
  });
});

describe("the parts that could be affected", () => {
  it("say in brackets which of two is meant", async () => {
    const data = await load("medislot");
    const map = buildMap(data);
    const check = [...map.items.values()].find(({ name }) => name === "validate.js");
    if (!check) throw new Error("The sample has changed.");
    const names = damageFrom(map, check, null).parts.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Create an account (API)");
  });
});

describe("a name that is made from the code", () => {
  const things = new Set(["product", "student", "teacher", "ride", "appointment"]);
  const people = ["admin", "teacher", "student"];
  it.each([
    // Words that are written together.
    ["GET /products/allproducts", undefined, "List all products"],
    ["PATCH /admin/approvestudent/:id", "approveStudent", "Approve student"],
    // Which ones of them.
    ["GET /products/top", "fetchTopProducts", "List top products"],
    ["GET /rides/pending", undefined, "List pending rides"],
    // A search is sent with POST and adds nothing.
    ["POST /products/filtered-products", "filterProducts", "List filtered products"],
    // The address names who does it, the function what it is about.
    ["DELETE /admin/:id", "deleteTeacher", "Delete teacher"],
    ["DELETE /teachers/reschedule/:id", "deleteAppointment", "Delete appointment"],
    ["POST /teachers/schedule", "createAppointment", "Create appointment"],
    ["DELETE /thumbnail/delete/:id", "deleteThumbnail", "Delete a thumbnail"],
    // Nobody resumes or schedules anything by reading it.
    ["GET /applications/:id/resume", undefined, "See the resume of an application"],
    ["GET /teachers/schedule", "getAllAppointments", "See schedule"],
    ["POST /subscriptions/:id/resume", undefined, "Resume a subscription"],
    ["PUT /orders/:id/pay", "markOrderAsPaid", "Pay for an order"],
    ["PUT /orders/:id/deliver", "markOrderAsDelivered", "Deliver an order"],
    ["POST /upload", "", "Upload a file"],
    // A function without a name, and a word that only repeats the method.
    ["POST /student/post", "", "Add a student"],
    ["POST /products/:id/reviews", undefined, "Add a review for a product"],
  ])("%s, %s: %s", (address, controller, name) => {
    const [method = "", path = ""] = address.split(" ");
    expect(routeWords(method, path, { controller, people, things })).toBe(name);
  });
});
