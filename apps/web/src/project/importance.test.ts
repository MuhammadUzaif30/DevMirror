import { describe, expect, it } from "vitest";
import type { FlowDetail, FlowStart } from "@devmirror/shared";
import { byImportance, isOnPurpose } from "./importance";

const flow = (method: string, path: string, title: string, steps = 1) =>
  ({ method, paths: [path], title, targets: [{ steps: Array(steps).fill({}) }] }) as never;
const by = (trigger: FlowStart["trigger"], own: FlowDetail) => ({
  flow: own,
  start: { trigger } as FlowStart,
});

describe("the order of the actions", () => {
  it("is: what the app is for, getting in, paying, changing, removing, looking, leaving", () => {
    const all = [
      by("timer", flow("GET", "/usage", "Get usage")),
      by("click", flow("POST", "/auth/logout", "Logout")),
      by("load", flow("GET", "/doctors", "List doctors")),
      by("click", flow("GET", "/doctors", "List doctors")),
      by("click", flow("DELETE", "/doctors/:id", "Delete doctor")),
      by("submit", flow("PUT", "/users/me", "Update me")),
      by("click", flow("POST", "/payments/checkout", "Checkout")),
      by("submit", flow("POST", "/users/login", "Login user")),
      by("click", flow("POST", "/notes", "Create note", 2)),
      by("click", flow("POST", "/appointments", "Book appointment", 9)),
    ];
    expect([...all].sort(byImportance).map(({ flow: { title } }) => title)).toEqual([
      "Book appointment",
      "Create note",
      "Login user",
      "Checkout",
      "Update me",
      "Delete doctor",
      "List doctors",
      "Logout",
      "List doctors",
      "Get usage",
    ]);
  });

  it("knows what happens by itself", () => {
    expect(isOnPurpose({ trigger: "submit" } as FlowStart)).toBe(true);
    expect(isOnPurpose({ trigger: "load" } as FlowStart)).toBe(false);
    expect(isOnPurpose({ trigger: "timer" } as FlowStart)).toBe(false);
  });
});
