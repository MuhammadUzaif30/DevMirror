import { expect, it } from "vitest";
import { lockWords } from "./words";

const place = { path: "server/auth.js", startLine: 3, endLine: 9, fileId: "f" };
const lock = { role: null, sentence: "", place } as const;

it("says in a few words who can use something", () => {
  expect(lockWords({ ...lock, login: "required" })).toBe("Login needed");
  expect(lockWords({ ...lock, login: "required", role: "admin" })).toBe("Only admin");
  expect(lockWords({ ...lock, login: "partly" })).toBe("Login for some parts");
  expect(lockWords({ ...lock, login: "not_required" })).toBeNull();
});

it("tells a check that lets some people through from one that nobody could follow", () => {
  expect(lockWords({ ...lock, login: "unknown" })).toBe("Login not always needed");
  expect(lockWords({ ...lock, login: "unknown", place: null })).toBe("Login unknown");
});
