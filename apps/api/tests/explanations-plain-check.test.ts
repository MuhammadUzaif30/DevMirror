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
    "types an email address and a password",
    "Asks for the code from the email and a new password.",
    "A form with fields for name, address and password.",
    "The reader enters the old password and a new password.",
    "Takes a name, an email address and a password, and saves a new reader.",
    "Collects a name, an email address and a password.",
    "Reads the name, email address and password from the form.",
    "Takes the name, email address and password for a new account.",
    "New readers put in their name and a password.",
    "Shows a form for an email address and a password.",
    "filling in a name and a password",
    "changes the name and types a password",
    "An email address and a password are typed in here.",
    "Teachers fill in their name, subject and password, and find a list of students next.",
    "Takes the email address and password and opens the list of loans.",
    "Creates a new reader with a name, email, and password.",
    "New readers type in a name and a password. They see the list of books next.",
    "types a name and a password and clicks Create account",
    "Takes the name, email address and password that a new reader has typed in.",
    "People can change their name here. They type a password first.",
  ])("lets a password be typed in: %s", (text) => {
    expect(problemsOf(text, facts({ projectRoles: ["admin"] }))).toEqual([]);
  });

  // Found by a reviewer: a list of what is forbidden let most of these through.
  it.each([
    "Takes an email address and a password and opens the account if they fit.",
    "Takes the email address and password and lets the reader in.",
    "Takes the email address and password and opens the account.",
    "Takes the email address and password, and the reader stays signed on for a week.",
    "Takes a password and turns it into unreadable text.",
    "Takes a password and saves only a coded form of it.",
    "Takes a name and a password and writes them to the database.",
    "Takes a name and a password and puts both into the database.",
    "Takes a name and password and records them.",
    "Takes a password and sends it by email.",
    "Takes a password and sends it to the server in plain text.",
    "Takes a password and shows it on the page.",
    "Takes a password. It is stored as plain text.",
    "Takes a password. It is saved with the account.",
    "Takes a password. Nobody else ever sees it.",
    "Takes an email address and a password. They are compared with the saved ones.",
    "Takes an email address and a password. Only if both fit does the page open.",
    "Takes an email address and a password. It opens the account when both are right.",
    "Asks for a password, so strangers stay out.",
    "Asks for a password so that nobody else opens the loans.",
    "Asks for a password to keep strangers out.",
    "Asks for a password before it opens the list of loans.",
    "Needs a password to open the list.",
    "Needs a password of at least eight letters.",
    "Asks for a strong password.",
    "Takes a password that is long enough.",
    "Takes a password, mixes it with random letters and saves the result.",
    "Gives every reader a new password.",
    "Gives the reader a password by post.",
    "Chooses a random password for the reader.",
    "Makes a reader with a random password.",
    "Sends an email with a new password.",
    "Sends a letter with the password.",
    "Works with a password.",
    "Opens the loans with a password.",
    "Opens the account with the email address and password.",
    "Lets the reader in with an email address and a password.",
    "Takes no name and no password.",
    "Takes a name but never a password.",
    "Needs no password.",
    "Does not ask for a password.",
    "Never asks for a password.",
    "Takes the email address and password and refuses strangers.",
    "Takes the email address and password and rejects bad ones.",
    "Takes an email address and password and tests them.",
    "Takes an email address and a password, and looks for the reader.",
    "Takes an email address and password and sees whether they fit.",
    "Takes the email address and password and confirms who the reader is.",
    "Takes the email address and password and recognises the reader.",
    "Takes the email address and password and makes a cookie.",
    "Takes the email address and password and gives back a key that lasts a week.",
    "Takes the email address and password and the browser holds a key for seven days.",
    "Takes a password and deletes the account.",
    "Takes a password and removes it before the answer.",
    "Leaves out the password and gives the name.",
    "Gives back the reader and leaves the password out.",
    "Gives back the reader and hides the password.",
    "Gives the name of the reader, not the password.",
    "Gives the reader, including the password.",
    "Takes the new password and updates the account.",
    "Takes the new password and overwrites the old one.",
    "Takes the new password and the old one stops working.",
    "Asks for the password again to be sure.",
    "Asks for the password twice and stops when they differ.",
    "Asks for the password again, and both must be equal.",
    "Takes an email address and a password; a bad one shows a message.",
    "Takes an email address and a password and shows an error after a typo.",
    "Takes an email address and a password and blocks the reader after many tries.",
    "Takes a password and does not store it.",
    "Takes an email address and a password and hands them to Google.",
    "Takes a password and logs it.",
    "Takes a password; then it is stored.",
    "Someone with the password can read every loan.",
    "Readers with a password can borrow books.",
    "Types a password. The page then opens the account.",
    "Takes a password, then passes it on to the database unchanged.",
    "Takes a password and stores a copy.",
    "Takes a password and stores the name and a scrambled copy.",
    "Saves a new reader with a name, and takes a password.",
    "Takes a name, an email address and a password, and saves them.",
    "Takes a name, an email address and a password, and saves all of it.",
    "Takes a name, an email address and a password, and saves everything.",
    "Takes a name and a password and saves these.",
    "Takes a name and a password and stores all three.",
    "The server keeps the plain text and reads the password.",
    "The server writes the name and the password.",
    "Unlocks the account for whoever enters the password.",
    "The owner reads their passwords.",
    "The app writes the password and a plain copy.",
    "Enters a name and a password. The server keeps it in plain text.",
    "Enters a name and a password. The server mixes it up before saving.",
    "Enters a name and a password. The browser keeps them.",
    "Enters a name and a password. The dashboard opens if they fit.",
    "Enters a name and a password. The page remembers the person for a week.",
    "Compares the email address and password with the saved ones.",
    "Takes an email address and a password, and finds the matching reader.",
    "Goes on if the reader enters the correct password.",
    "Saves a new reader with a name and a password.",
    "Types an email address and a password. They see their loans once verified.",
    "Creates a reader with the name from the card, with no password.",
    "Resets the password.",
    "Passwords have at least 6 letters.",
  ])("and nothing else about it: %s", (text) => {
    expect(problemsOf(text, facts())).not.toEqual([]);
  });

  it("needs no time, also for a text that was made to take some", () => {
    const start = "takes a password and clicks ";
    for (const text of [
      `${start}${"a'".repeat(145)}!x`,
      `${start}${"a ".repeat(145)}!`,
      `Takes ${"a name, ".repeat(36)}and a password and?`,
      `${"new ".repeat(75)}types a password!x`,
      `Enters a password. ${"then ".repeat(60)}`,
      `takes the ${"a-".repeat(140)} and a password x!`,
    ]) {
      const from = performance.now();
      problemsOf(text, facts());
      expect(performance.now() - from, text.slice(0, 60)).toBeLessThan(100);
    }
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
