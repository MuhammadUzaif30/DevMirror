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

  it.each([
    "New readers fill in their name, birthday and a password here.",
    "Takes the email address and password of a reader and opens the list of loans.",
    "types an email address and a password",
    "Asks for the code from the email and a new password.",
    "A form with fields for name, address and password.",
    "The reader enters the old password and a new password.",
    "Takes a name, an email address and a password, and saves a new reader.",
  ])("lets a password be typed in: %s", (text) => {
    expect(problemsOf(text, facts())).toEqual([]);
  });

  it.each([
    "Compares the email address and password with the saved ones.",
    "Takes the email address and password and checks them.",
    "Takes the email address and password and compares them with the saved ones.",
    "Takes an email address and a password, and finds the matching reader.",
    "Takes a password and stores it.",
    "Takes a password and saves it.",
    "Asks for a password and keeps it for next time.",
    "Continues with the right password.",
    "Goes on if the reader enters the correct password.",
    "The password is saved with the account.",
    "Changes the password of the reader.",
    "Resets the password.",
    "Creates a new password for the reader.",
    "Sends the password by post.",
    "Passwords have at least 6 letters.",
    "Takes a name and a password. The password never leaves the server.",
    "Takes the email address and password, and logs the reader in.",
    "Takes the email address and password and starts a session.",
    "Takes the email address and password and gives back a token.",
    "Enters without a password.",
    "Creates a reader with the name from the card, with no password.",
    "Saves a new reader with a name and a password.",
    "Types an email address and a password to get into the library.",
    "Types an email address and a password. They see their loans once verified.",
    "Needs a password-like word.",
  ])("and nothing else about it: %s", (text) => {
    expect(problemsOf(text, facts())).toContain("login");
  });

  it("does not hide another forbidden topic behind it", () => {
    for (const [text, problem] of [
      ["Takes an email address and a password and hashes it.", "security"],
      ["Takes the password of an admin.", "permission"],
      ["Takes a card number and a password, and the payment succeeds.", "payment"],
    ] as const) {
      expect(problemsOf(text, facts())).toContain(problem);
    }
  });

  it("lets a name say what a thing is called, but claim nothing", () => {
    expect(problemsOfName("Log in", facts())).toEqual([]);
    expect(problemsOfName("Secure login", facts())).toEqual(["security"]);
    expect(problemsOfName("Admin login", facts())).toEqual(["permission"]);
  });
});

// Each right text that the check dropped in the final test of v4, next to the ones it must still stop.
describe("words that only look like a forbidden topic", () => {
  const steps = (...serverSteps: string[]) => facts({ serverSteps });

  it("knows an address of somebody from an email that is sent", () => {
    for (const text of [
      "Finds the account of the reader, or links it by email, or creates a new one.",
      "Removes the reader with every note that was sent to or from their email.",
    ]) {
      expect(problemsOf(text, steps("Reader.deleteOne"))).toEqual([]);
    }

    for (const text of [
      "Reminds the reader by email.",
      "Finds the late loans and tells the readers by email.",
      "Matches the loan by email and sends an email to the reader.",
      "Sends a note to their email.",
      "The answer is sent to the email of the reader.",
      // The nouns "link" and "match" find nobody.
      "Sends a link by email.",
      "Sends a new link to the reader by email.",
      "Sends a link to every reader by email.",
      "Notifies the reader of a match by email.",
      "Sends a note to or from their email.",
    ]) {
      expect(problemsOf(text, steps("Reader.deleteOne"))).toEqual(["no_email_sent"]);
    }
  });

  it("knows that something works well for everyone from something that everyone may do", () => {
    expect(problemsOf("Keeps the library fast for everyone.", facts())).toEqual([]);

    for (const text of [
      "A list for everyone.",
      "Open for everyone.",
      "Available for anyone.",
      "Keeps the library fast, and open to everyone.",
      "Opens the page fast for anyone with the address.",
      "Opens every book, quick for everyone who knows the address.",
    ]) {
      expect(problemsOf(text, facts())).toEqual(["permission"]);
    }
  });

  it("knows the end of a thing from a rule about people", () => {
    const end = "Closes the order page, so nobody can use it after the book is gone.";
    expect(problemsOf(end, facts())).toEqual([]);

    for (const text of [
      "Nobody can use it without a card.",
      "Nobody can use it.",
      "Nobody else can use it after closing time.",
      "Only one person can order, and others cannot use it any more.",
      "Nobody can change it after the book is gone.",
      "Nobody can open it after the reader makes it private.",
      "Nobody can open it any longer without an invitation.",
      "Closes the account, so nobody can use it any more.",
      "Blocks the reader: nobody can use it after that.",
      "Ends the link, so nobody can use it any longer.",
      "Marks the code as used, so nobody can use it any more.",
      "Closes the order page, so nobody can use it after the check except the library.",
      "Closes the order page, so nobody can use it after the owner says so.",
    ]) {
      expect(problemsOf(text, facts())).toContain("permission");
    }
  });

  it("lets a traced check of something genuine be named, but promises nothing", () => {
    const text = "Asks the publisher to check that the message is genuine.";
    const checked = facts({ given: "step publisher.webhooks.constructEvent (library)" });
    expect(problemsOf(text, checked)).toEqual([]);
    expect(problemsOf(text, facts({ serverSteps: ["Card.find"] }))).toEqual(["security"]);

    // A name that the project has chosen proves nothing.
    const named = facts({ given: "Checks: verifyReader. Runs: verifyMessage. signature" });
    expect(problemsOf(text, named)).toEqual(["security"]);

    for (const claim of [
      "The message is genuine.",
      "Makes sure that every message is genuine.",
      "Checks that the reader is genuine.",
      "Checks that the person is genuine.",
      "Checks if the order is genuine.",
    ]) {
      expect(problemsOf(claim, checked)).toEqual(["security"]);
    }
    expect(problemsOf("Checks that the payment is genuine.", checked)).toContain("security");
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
