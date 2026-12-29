import { describe, expect, it } from "vitest";
import {
  problemsOf,
  problemsOfName,
  shownPartsOf,
  type TextFacts,
} from "../src/explanations/plain-check.js";

const facts = (known: Partial<TextFacts> = {}): TextFacts => ({
  given: "route POST /loans const LIMIT = 5; windowMs: 15 * 60 * 1000, max: 300",
  serverSteps: null,
  requests: null,
  role: null,
  projectRoles: ["admin", "teacher", "student"],
  ...known,
});

describe("topics that the AI must not write about", () => {
  it.each([
    ["Lists the books of the logged-in reader.", "login"],
    ["Logs the person in and opens the front page.", "login"],
    ["Signs the reader out.", "login"],
    ["Compares the typed password with the stored one.", "login"],
    ["Starts a new session.", "login"],
    ["Checks the token of the request.", "login"],
    ["Lists all teachers for the administrator.", "permission"],
    ["Only members can borrow a book.", "permission"],
    ["Allows anyone to write to the library.", "permission"],
    ["The address is shared with the doctor.", "permission"],
    ["Checks if the person has the right role.", "permission"],
    ["Marks the visit as paid.", "payment"],
    ["Cancels the visit and refunds the fee.", "payment"],
    ["Asks Stripe if the payment went through.", "payment"],
    ["Sends the person to a secure page.", "security"],
    ["Scrambles the text, so that nobody can read it.", "security"],
    ["Stops people who guess again and again.", "security"],
  ])("%s", (text, problem) => {
    expect(problemsOf(text, facts())).toContain(problem);
  });

  it.each([
    "Reserves a book for a reader, unless somebody else has it already.",
    "Opens the payment page of Stripe for the plan that the person chose.",
    "Starts a checkout session for a paid plan.",
    "Creates an account with a name and an email address.",
    "Shows how many books the reader may still borrow.",
    "Signs of wear are listed in the notes.",
  ])("lets through: %s", (text) => {
    expect(
      problemsOf(text, facts({ serverSteps: ["Loan.create"], requests: 2, role: "" })),
    ).toEqual([]);
  });

  // Found by a reviewer: other letters, other signs and other words for the same.
  it.each([
    ["Onl\u0443 \u0430dmins see the l\u043eans.", "other_script"],
    ["The p\u0430yment succeeded.", "other_script"],
    ["\u00c1dmins see the loans.", "permission"],
    ["Nobody else can\u2019t read it.", "security"],
    ["Opens the sign\u2011in form.", "login"],
    ["Checks the JWT.", "login"],
    ["Checks the one-time code.", "login"],
    ["Verifies the identity of the reader.", "login"],
    ["Other people cannot see the notes.", "permission"],
    ["Nobody else can open the loan.", "permission"],
    ["The owner can change the loan.", "permission"],
    ["Teachers have rights to edit.", "permission"],
    ["Payment accepted.", "payment"],
    ["The payment has been made.", "payment"],
    ["The card is debited.", "payment"],
    ["Gives at most twenty books.", "unknown_number"],
  ])("finds %s (%s)", (text, problem) => {
    expect(problemsOf(text, facts())).toContain(problem);
  });

  it("understands doesn\u2019t like doesn't", () => {
    const steps = facts({ serverSteps: ["Loan.create"] });
    expect(problemsOf("It doesn\u2019t send an email.", steps)).toEqual([]);
  });

  it("lets a name say what a thing is called, but claim nothing", () => {
    expect(problemsOfName("Log in", facts())).toEqual([]);
    expect(problemsOfName("Secure login", facts())).toEqual(["security"]);
    expect(problemsOfName("Admin login", facts())).toEqual(["permission"]);
  });
});

describe("texts that the facts contradict", () => {
  it("knows every number that was given to the AI", () => {
    expect(problemsOf("At most five books, 300 requests in 15 minutes.", facts())).toEqual([]);
    expect(problemsOf("At most seven books.", facts())).toEqual(["unknown_number"]);
    expect(problemsOf("At most 3,000 requests.", facts())).toEqual(["unknown_number"]);
    // Small words such as "one" and "two" are not counts.
    expect(problemsOf("One loan of one of the two libraries.", facts())).toEqual([]);
  });

  it("knows if the server sends an email", () => {
    const text = "Books the room and sends an email to the teacher.";
    expect(problemsOf(text, facts({ serverSteps: ["Room.create"] }))).toEqual(["no_email_sent"]);
    expect(problemsOf(text, facts({ serverSteps: ["transporter.sendMail"] }))).toEqual([]);
    expect(problemsOf(text, facts({ serverSteps: null }))).toEqual([]);
    const form = "Sends the name and email address of the reader.";
    expect(problemsOf(form, facts({ serverSteps: [] }))).toEqual([]);
  });

  it("knows if something is deleted", () => {
    const steps = (...serverSteps: string[]) => facts({ serverSteps });
    expect(problemsOf("Deletes the loan.", steps("Loan.find"))).toEqual(["nothing_deleted"]);
    expect(problemsOf("Deletes the loan.", steps("Loan.deleteOne"))).toEqual([]);
    expect(problemsOf("Deletes the loan for good.", steps("Loan.save"))).toEqual([
      "nothing_deleted",
    ]);
  });

  it("knows a page that sends nothing", () => {
    const text = "A form to send a message to the library.";
    expect(problemsOf(text, facts({ requests: 0 }))).toEqual(["nothing_sent"]);
    expect(problemsOf(text, facts({ requests: 1 }))).toEqual([]);
    expect(problemsOf(text, facts({ requests: null }))).toEqual([]);
    const honest = "A form for a message. It says thank you, but the message is not sent.";
    expect(problemsOf(honest, facts({ requests: 0 }))).toEqual([]);
  });

  it("knows a role that the lock does not ask for", () => {
    const text = "Lets teachers write to a student.";
    expect(problemsOf(text, facts({ role: "student" }))).toEqual(["other_role"]);
    expect(problemsOf(text, facts({ role: "" }))).toEqual(["other_role"]);
    expect(problemsOf(text, facts({ role: "teacher or admin" }))).toEqual([]);
    expect(problemsOf(text, facts({ role: null }))).toEqual([]);
  });
});

describe("the code of the whole question", () => {
  it("counts for numbers like what is known about one thing", () => {
    const code = "const limit = 7;\n// at most twelve";
    expect(problemsOf("At most seven books.", facts({ code }))).toEqual([]);
    expect(problemsOf("At most 12 books.", facts({ code }))).toEqual(["unknown_number"]);
    expect(problemsOf("At most twelve books.", facts({ code }))).toEqual([]);
    // Another question: nothing is left from the one before.
    expect(problemsOf("At most seven books.", facts({ code: "limit = 8" }))).toEqual([
      "unknown_number",
    ]);
    expect(problemsOf("At most seven books.", facts())).toEqual(["unknown_number"]);
  });

  it("needs no long time for a whole answer about code that was made to take long", () => {
    const code = Array.from({ length: 40_000 }, (_, at) => 1_000 + at).join(" ");
    const text = "99999 twenty ".repeat(20);
    const start = performance.now();

    for (let item = 0; item < 60; item += 1) {
      const known = facts({ given: `item ${item}`, code });
      shownPartsOf({ kind: "action", name: text.slice(0, 40), text, about: text }, known);
    }

    // It took 1,400 ms when the code was read for every text.
    expect(performance.now() - start).toBeLessThan(400);
  });
});

describe("what stays of a text", () => {
  const right = { name: "Borrow a book", text: "Reserves a book.", about: null };

  it("keeps a text without problems", () => {
    expect(shownPartsOf({ kind: "thing", ...right }, facts())).toEqual({ ...right, problems: [] });
  });

  it("keeps the name of a thing if only its text is dropped, or empty", () => {
    const dropped = shownPartsOf(
      { kind: "thing", name: "Log in", text: "Checks the password.", about: null },
      facts(),
    );
    expect(dropped).toEqual({ name: "Log in", text: null, about: null, problems: ["login"] });
    const empty = shownPartsOf({ kind: "thing", name: "Log in", text: "", about: null }, facts());
    expect(empty).toEqual({ name: "Log in", text: null, about: null, problems: [] });
  });

  it.each(["action", "step"] as const)("drops all of an %s if a part it needs is wrong", (kind) => {
    const none = { name: null, text: null, about: null };
    expect(
      shownPartsOf({ kind, ...right, text: "Sends the password.", about: "Fine." }, facts()),
    ).toEqual({ ...none, problems: ["login"] });
    expect(shownPartsOf({ kind, ...right, name: "Safe loan" }, facts())).toEqual({
      ...none,
      problems: ["security"],
    });
  });

  it("drops only the explanation of an action if only that is wrong", () => {
    expect(
      shownPartsOf({ kind: "action", ...right, about: "The fee is refunded." }, facts()),
    ).toEqual({ ...right, problems: ["payment"] });
  });
});
