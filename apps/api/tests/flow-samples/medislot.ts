import type { EffectFact, EndingFact, FlowFacts, ScreenFact } from "../../src/scanner/facts.js";
import { appKey } from "../../src/scanner/keys.js";
import {
  type Way,
  answer,
  browser,
  check,
  component,
  controller,
  database,
  effect,
  library,
  locked,
  open,
  outside,
  screen,
  service,
  spot,
  type Step,
  Trace,
} from "./trace.js";

/**
 * MuhammadUzaif30/medislot, traced by hand at this commit. Two React apps (the
 * website for patients in frontend/, the panel for staff in admin/) share one
 * Express 5 server in backend/.
 */
export const MEDISLOT_COMMIT = "98f5aa5c9d7a38d78bf397851e90128dd3aead5f";

const site = appKey("frontend", "frontend");
const panel = appKey("frontend", "admin");
const api = appKey("backend", "backend");

const B = "backend/src";
const APP = `${B}/app.js`;
const AUTH = `${B}/services/auth.js`;
const BOOKING = `${B}/services/appointments.js`;
const PAY = `${B}/services/payments.js`;
const IMAGES = `${B}/services/images.js`;
const STATS = `${B}/services/stats.js`;
const REQUIRE = `${B}/middleware/auth.js`;
const UPLOAD = `${B}/middleware/upload.js`;
const VALIDATE = `${B}/middleware/validate.js`;
const ERRORS = `${B}/middleware/errors.js`;
const HANDLER = `${ERRORS}:27-36`;
const SENT = `${ERRORS}:31-35`;

const BAD = ["success", "message"];
const BAD_FIELDS = ["success", "message", "errors"];
const good = (...fields: string[]) => ["success", "message", ...fields.map((f) => `data.${f}`)];

/* --------------------------------------------------------- Parts of routes */

/** An expected failure: thrown as an AppError and sent by the error handler. */
const refuse = (
  status: number,
  message: string | string[],
  place: string,
  labels: string[],
  options: { fields?: string[]; more?: boolean } = {},
) => answer(status, message, place, labels, { fields: BAD, handler: HANDLER, ...options });

const crash = (...labels: string[]) =>
  answer(500, "Something went wrong on our side. Please try again.", SENT, labels, {
    fields: BAD,
    handler: HANDLER,
  });

const rejectOperators = check("rejectOperators", `${B}/middleware/sanitize.js:9-14`, `${APP}:31`);
const operators = refuse(
  400,
  "The request contains characters that aren’t allowed.",
  `${B}/middleware/sanitize.js:11`,
  ["rejectOperators"],
);

const loginLimiter = (at: string) => check("loginLimiter", `${B}/middleware/rateLimit.js:5-15`, at);
const tooMany = answer(
  429,
  "Too many login attempts. Wait a minute, then try again.",
  `${B}/middleware/rateLimit.js:6-15`,
  ["loginLimiter"],
  { fields: BAD },
);

const validate = (at: string) => check("validate", `${VALIDATE}:8-33`, at);
const invalid = refuse(400, "Please fix the highlighted fields.", `${VALIDATE}:30`, ["validate"], {
  more: true,
  fields: BAD_FIELDS,
});

/** `requireRole` and what it calls. The admin has no account in the database. */
const requireRole = (at: string, model: "User" | "Doctor" | null) => [
  check("requireRole", `${REQUIRE}:10-27`, at),
  service("verifyToken", `${AUTH}:21-32`, `${REQUIRE}:16`, { fields: ["token"] }),
  library("jwt.verify", `${AUTH}:23`, { depth: 2 }),
  ...(model === null
    ? []
    : [database(`${model}.findById`, `${REQUIRE}:23`, { as: "account", fields: ["_id"] })]),
];
const refused = (hasAccount: boolean) => [
  refuse(401, "Log in to continue.", `${REQUIRE}:13`, ["requireRole"]),
  refuse(
    401,
    [
      "Your session has expired. Log in again to continue.",
      "Your session is not valid. Log in again to continue.",
    ],
    `${AUTH}:25-30`,
    ["jwt.verify"],
  ),
  refuse(403, "Your account doesn’t have access to this.", `${REQUIRE}:18`, [
    "requireRole",
    "jwt.verify",
  ]),
  ...(hasAccount
    ? [refuse(401, "This account no longer exists.", `${REQUIRE}:24`, ["requireRole", "account"])]
    : []),
];
const patient = locked(`${REQUIRE}:10-27`, "patient");
const doctor = locked(`${REQUIRE}:10-27`, "doctor");
const admin = locked(`${REQUIRE}:10-27`, "admin");

const upload = (at: string) => [
  check("parseImageForm", `${UPLOAD}:26-35`, at),
  library("parseForm", `${UPLOAD}:27-34`),
  check("rejectOperators", `${B}/middleware/sanitize.js:9-14`, at),
  check("checkImage", `${UPLOAD}:18-24`, at),
];
const badImage = [
  refuse(400, "Image must be 2 MB or smaller.", `${UPLOAD}:29`, ["parseForm"], {
    fields: BAD_FIELDS,
  }),
  refuse(400, "Upload a single image in the “image” field.", `${UPLOAD}:31`, ["parseForm"], {
    fields: BAD_FIELDS,
  }),
  refuse(400, "The form couldn’t be read. Check it and try again.", `${UPLOAD}:33`, ["parseForm"]),
  refuse(400, "Image must be 2 MB or smaller.", `${UPLOAD}:20`, ["checkImage"], {
    fields: BAD_FIELDS,
  }),
  refuse(400, "Image must be a JPG, PNG or WebP file.", `${UPLOAD}:21`, ["checkImage"], {
    fields: BAD_FIELDS,
  }),
];

const saveImage = (at: string, sometimes: boolean) => [
  service("saveImage", `${IMAGES}:44-50`, at, { sometimes, fields: ["file"] }),
  service("uploadToCloudinary", `${IMAGES}:33-41`, `${IMAGES}:45`, {
    depth: 2,
    sometimes: true,
    fields: ["buffer"],
  }),
  outside("cloudinary.uploader.upload_stream", `${IMAGES}:35-38`, { depth: 3, sometimes: true }),
  library("mkdir", `${IMAGES}:47`, { depth: 2, sometimes: true }),
  library("writeFile", `${IMAGES}:48`, { depth: 2, sometimes: true }),
];
const savingFails = ["cloudinary.uploader.upload_stream", "mkdir", "writeFile"];
const removeImage = (at: string) => [
  service("removeImage", `${IMAGES}:53-59`, at, { sometimes: true, fields: ["url"] }),
  library("unlink", `${IMAGES}:56`, { depth: 2, sometimes: true }),
];

const signToken = (at: string, depth = 1) => [
  service("signToken", `${AUTH}:14-18`, at, { depth, fields: ["sub", "role"] }),
  library("jwt.sign", `${AUTH}:15-18`, { depth: depth + 1 }),
];

const authenticate = (at: string, model: string) => [
  service("authenticate", `${AUTH}:38-43`, at, { fields: ["Model", "email", "password"] }),
  database(`${model}.findOne`, `${AUTH}:39`, { depth: 2, as: "lookup", fields: ["email"] }),
  library("bcrypt.compare", `${AUTH}:40`, { depth: 2 }),
];
const WRONG = "Email or password is incorrect. Check both and try again.";
const wrongPassword = refuse(401, WRONG, `${AUTH}:41`, [
  "authenticate",
  "lookup",
  "bcrypt.compare",
]);

const findDoctor = (at: string, depth = 1) => [
  service("findDoctor", `${BOOKING}:14-18`, at, { depth, fields: ["id"] }),
  database("Doctor.findById", `${BOOKING}:15`, {
    depth: depth + 1,
    as: "find doctor",
    fields: ["_id"],
  }),
];
const noDoctor = refuse(404, "We couldn’t find that doctor.", `${BOOKING}:16`, [
  "findDoctor",
  "find doctor",
]);

const closeCheckout = (at: string, depth: number) => [
  service("closeCheckout", `${PAY}:141-151`, at, { depth, sometimes: true, fields: ["sessionId"] }),
  outside("stripe.checkout.sessions.expire", `${PAY}:144`, { depth: depth + 1, sometimes: true }),
];

/** `owner`: the field that says whose appointment it is. Null for the admin. */
const closeAppointment = (
  wrapper: "cancelAppointment" | "completeAppointment",
  at: string,
  owner: "userId" | "docId" | null,
): Step[] => [
  service(
    wrapper,
    wrapper === "cancelAppointment" ? `${BOOKING}:99-100` : `${BOOKING}:102-103`,
    at,
    { fields: wrapper === "cancelAppointment" ? ["id", "cancelledBy", "owner"] : ["id", "owner"] },
  ),
  service(
    "closeAppointment",
    `${BOOKING}:78-97`,
    wrapper === "cancelAppointment" ? `${BOOKING}:100` : `${BOOKING}:103`,
    { depth: 2, fields: ["id", "owner", "changes"] },
  ),
  database("Appointment.findOneAndUpdate", `${BOOKING}:79-83`, {
    depth: 3,
    fields: [
      "_id",
      "status",
      ...(owner === null ? [] : [owner]),
      ...(wrapper === "cancelAppointment" ? ["cancelledBy"] : []),
    ],
  }),
  ...closeCheckout(`${BOOKING}:86`, 3),
  database("Appointment.findById", `${BOOKING}:90`, {
    depth: 3,
    sometimes: true,
    fields: ["_id"],
  }),
];
const cannotClose = (hasOwner: boolean) => [
  refuse(404, "We couldn’t find that appointment.", `${BOOKING}:91`, [
    "closeAppointment",
    "Appointment.findById",
  ]),
  ...(hasOwner
    ? [
        refuse(403, "This appointment belongs to someone else.", `${BOOKING}:94`, [
          "closeAppointment",
          "Appointment.findById",
        ]),
      ]
    : []),
  refuse(409, "This appointment is already … and can’t be changed.", `${BOOKING}:96`, [
    "closeAppointment",
  ]),
];
const closingFails = ["Appointment.findOneAndUpdate", "Appointment.findById"];

const recordPayment = (at: string, depth: number) => [
  service("recordPayment", `${PAY}:45-52`, at, { depth, sometimes: true, fields: ["session"] }),
  database("Appointment.updateOne", `${PAY}:47-50`, {
    depth: depth + 1,
    sometimes: true,
    as: "mark paid",
    fields: ["_id", "paymentStatus", "paidAt", "stripeSessionId"],
  }),
  database("Appointment.findById", `${PAY}:51`, {
    depth: depth + 1,
    sometimes: true,
    as: "read paid",
    fields: ["_id"],
  }),
];
const requireStripe = (at: string) => service("requireStripe", `${PAY}:22-26`, at);
const noStripe = refuse(
  503,
  "Online payment isn’t set up yet. Your appointment is still booked.",
  `${PAY}:24`,
  ["requireStripe"],
);
const stripeDown = (...labels: string[]) =>
  refuse(
    502,
    "We couldn’t reach the payment service. Please try again in a minute.",
    `${PAY}:36`,
    labels,
  );

const figures = (at: string, owner: "docId" | null) => {
  const fields = owner === null ? [] : [owner];
  return [
    service("appointmentStats", `${STATS}:16-61`, at, { fields: ["match"] }),
    database("Appointment.aggregate", `${STATS}:21-34`, { depth: 2 }),
    database("Appointment.aggregate", `${STATS}:35-38`, { depth: 2 }),
    database("Appointment.distinct", `${STATS}:39`, { depth: 2, fields: ["userId", ...fields] }),
    database("Appointment.find", `${STATS}:40`, { depth: 2, fields }),
  ];
};
const figuresFail = ["Appointment.aggregate", "Appointment.distinct", "Appointment.find"];

const EMAIL_TAKEN = "An account with this email already exists. Log in or use another email.";
const emailTaken = (label: string) =>
  answer(409, EMAIL_TAKEN, SENT, [label], { fields: BAD_FIELDS, handler: HANDLER });

function routes(trace: Trace): void {
  const ok = (
    status: number,
    message: string | string[],
    place: string,
    label: string,
    ...fields: string[]
  ) => answer(status, message, place, [label], { fields: good(...fields) });

  /* --------------------------------------------------- payments/webhook, app */

  const payments = `${B}/controllers/payments.js`;
  const paymentRoutes = `${B}/routes/payments.js`;
  trace.route(
    api,
    "POST",
    "/api/payments/webhook",
    `${paymentRoutes}:20-24`,
    open,
    [
      controller("webhook", `${payments}:14-17`, `${paymentRoutes}:23`),
      service("handleWebhook", `${PAY}:156-169`, `${payments}:15`, {
        fields: ["rawBody", "signature"],
      }),
      library("stripe.webhooks.constructEvent", `${PAY}:162`, { depth: 2 }),
      ...recordPayment(`${PAY}:167`, 2),
    ],
    [
      refuse(503, "The payment webhook isn’t set up.", `${PAY}:158`, ["handleWebhook"]),
      refuse(400, "The webhook signature is not valid.", `${PAY}:164`, [
        "stripe.webhooks.constructEvent",
      ]),
      ok(200, "OK", `${payments}:16`, "webhook", "received"),
      crash("mark paid", "read paid"),
    ],
    "webhook",
  );

  trace.route(
    api,
    "GET",
    "/api/health",
    `${APP}:33`,
    open,
    [rejectOperators, controller("", `${APP}:33`, null, { as: "health" })],
    [operators, ok(200, "OK", `${APP}:33`, "health", "status")],
    "health",
  );

  const stats = `${B}/controllers/stats.js`;
  trace.route(
    api,
    "GET",
    "/api/stats",
    `${APP}:34`,
    open,
    [
      rejectOperators,
      controller("publicStats", `${stats}:6-13`, `${APP}:34`),
      database("Doctor.countDocuments", `${stats}:8`),
      database("Doctor.distinct", `${stats}:9`, { fields: ["speciality"] }),
      database("Appointment.countDocuments", `${stats}:10`),
    ],
    [
      operators,
      ok(200, "OK", `${stats}:12`, "publicStats", "doctors", "specialities", "appointments"),
      crash("Doctor.countDocuments", "Doctor.distinct", "Appointment.countDocuments"),
    ],
  );

  /* ---------------------------------------------------------------- Users */

  const users = `${B}/controllers/users.js`;
  const userRoutes = `${B}/routes/users.js`;
  const session = (at: string) => [
    service("session", `${users}:7`, at, { fields: ["user"] }),
    ...signToken(`${users}:7`, 2),
  ];

  trace.route(
    api,
    "POST",
    "/api/users/register",
    `${userRoutes}:13`,
    open,
    [
      rejectOperators,
      validate(`${userRoutes}:13`),
      controller("register", `${users}:9-14`, `${userRoutes}:13`, {
        fields: ["name", "email", "password"],
      }),
      service("hashPassword", `${AUTH}:12`, `${users}:12`, { fields: ["password"] }),
      library("bcrypt.hash", `${AUTH}:12`, { depth: 2 }),
      database("User.create", `${users}:12`, { fields: ["name", "email", "password"] }),
      ...session(`${users}:13`),
    ],
    [
      operators,
      invalid,
      ok(201, "Your account is ready.", `${users}:13`, "register", "token", "user"),
      emailTaken("User.create"),
      crash("bcrypt.hash", "User.create", "jwt.sign"),
    ],
  );

  trace.route(
    api,
    "POST",
    "/api/users/login",
    `${userRoutes}:14`,
    open,
    [
      rejectOperators,
      loginLimiter(`${userRoutes}:14`),
      validate(`${userRoutes}:14`),
      controller("login", `${users}:16-19`, `${userRoutes}:14`, { fields: ["email", "password"] }),
      ...authenticate(`${users}:18`, "User"),
      ...session(`${users}:18`),
    ],
    [
      operators,
      tooMany,
      invalid,
      wrongPassword,
      ok(200, "Welcome back.", `${users}:18`, "login", "token", "user"),
      crash("lookup", "bcrypt.compare", "jwt.sign"),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/users/me",
    `${userRoutes}:15`,
    patient,
    [
      rejectOperators,
      ...requireRole(`${userRoutes}:15`, "User"),
      controller("getMe", `${users}:21-23`, `${userRoutes}:15`),
    ],
    [operators, ...refused(true), ok(200, "OK", `${users}:22`, "getMe", "user"), crash("account")],
  );

  trace.route(
    api,
    "PUT",
    "/api/users/me",
    `${userRoutes}:16`,
    patient,
    [
      rejectOperators,
      ...requireRole(`${userRoutes}:16`, "User"),
      ...upload(`${userRoutes}:16`),
      validate(`${userRoutes}:16`),
      controller("updateMe", `${users}:25-38`, `${userRoutes}:16`, { fields: ["address", "dob"] }),
      ...saveImage(`${users}:33`, true),
      database("User.save", `${users}:35`, { fields: ["address", "dob", "image"] }),
      ...removeImage(`${users}:36`),
    ],
    [
      operators,
      ...refused(true),
      ...badImage,
      invalid,
      ok(200, "Profile updated.", `${users}:37`, "updateMe", "user"),
      crash("account", "parseForm", ...savingFails, "User.save"),
    ],
  );

  /* -------------------------------------------------------------- Doctors */

  const doctors = `${B}/controllers/doctors.js`;
  const doctorRoutes = `${B}/routes/doctors.js`;
  trace.route(
    api,
    "GET",
    "/api/doctors",
    `${doctorRoutes}:7`,
    open,
    [
      rejectOperators,
      validate(`${doctorRoutes}:7`),
      controller("listDoctors", `${doctors}:12-15`, `${doctorRoutes}:7`),
      database("Doctor.find", `${doctors}:13`),
    ],
    [
      operators,
      invalid,
      ok(200, "OK", `${doctors}:14`, "listDoctors", "doctors"),
      crash("Doctor.find"),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/doctors/:id",
    `${doctorRoutes}:8`,
    open,
    [
      rejectOperators,
      validate(`${doctorRoutes}:8`),
      controller("getDoctor", `${doctors}:17-19`, `${doctorRoutes}:8`, { fields: ["id"] }),
      ...findDoctor(`${doctors}:18`),
    ],
    [
      operators,
      invalid,
      noDoctor,
      ok(200, "OK", `${doctors}:18`, "getDoctor", "doctor"),
      crash("find doctor"),
    ],
  );

  const DATES = [
    "That date has already passed. Choose today or a later date.",
    "Appointments open 7 days at a time. Choose a date within the next 6 days.",
  ];
  const assertDateOpen = (at: string) =>
    service("assertDateOpen", `${BOOKING}:9-12`, at, { depth: 2, fields: ["date", "field"] });
  const badDate = refuse(400, DATES, `${BOOKING}:11`, ["assertDateOpen"], { fields: BAD_FIELDS });

  trace.route(
    api,
    "GET",
    "/api/doctors/:id/slots",
    `${doctorRoutes}:9`,
    open,
    [
      rejectOperators,
      validate(`${doctorRoutes}:9`),
      controller("getSlots", `${doctors}:21-23`, `${doctorRoutes}:9`, { fields: ["id", "date"] }),
      service("freeSlots", `${BOOKING}:21-36`, `${doctors}:22`, { fields: ["docId", "date"] }),
      assertDateOpen(`${BOOKING}:22`),
      ...findDoctor(`${BOOKING}:23`, 2),
      database("Appointment.distinct", `${BOOKING}:26-30`, {
        depth: 2,
        sometimes: true,
        fields: ["slotTime", "docId", "slotDate", "status"],
      }),
    ],
    [
      operators,
      invalid,
      badDate,
      noDoctor,
      ok(200, "OK", `${doctors}:22`, "getSlots", "date", "available", "slots"),
      crash("find doctor", "Appointment.distinct"),
    ],
  );

  /* --------------------------------------------------------- Appointments */

  const booking = `${B}/controllers/appointments.js`;
  const bookingRoutes = `${B}/routes/appointments.js`;
  const asPatient = requireRole(`${bookingRoutes}:9`, "User");

  trace.route(
    api,
    "POST",
    "/api/appointments",
    `${bookingRoutes}:10`,
    patient,
    [
      rejectOperators,
      ...asPatient,
      validate(`${bookingRoutes}:10`),
      controller("book", `${booking}:5-8`, `${bookingRoutes}:10`),
      service("bookAppointment", `${BOOKING}:38-69`, `${booking}:6`, {
        fields: ["user", "docId", "slotDate", "slotTime"],
      }),
      assertDateOpen(`${BOOKING}:39`),
      ...findDoctor(`${BOOKING}:43`, 2),
      database("Appointment.create", `${BOOKING}:49-62`, {
        depth: 2,
        fields: ["userId", "docId", "userData", "docData", "slotDate", "slotTime", "amount"],
      }),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      badDate,
      refuse(
        400,
        [
          "Choose a half-hour slot between 10:00 and 20:30.",
          "That time has already passed. Choose a later slot.",
        ],
        `${BOOKING}:41`,
        ["bookAppointment"],
        { fields: BAD_FIELDS },
      ),
      noDoctor,
      refuse(
        400,
        "This doctor isn’t taking appointments right now. Try another doctor.",
        `${BOOKING}:45`,
        ["bookAppointment", "find doctor"],
      ),
      refuse(409, "Someone just booked that slot. Please choose another time.", `${BOOKING}:65`, [
        "Appointment.create",
      ]),
      ok(201, "Your appointment is booked.", `${booking}:7`, "book", "appointment"),
      crash("account", "find doctor", "Appointment.create"),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/appointments/mine",
    `${bookingRoutes}:11`,
    patient,
    [
      rejectOperators,
      ...asPatient,
      controller("listMine", `${booking}:10-16`, `${bookingRoutes}:11`),
      database("Appointment.find", `${booking}:11-14`, { fields: ["userId"] }),
    ],
    [
      operators,
      ...refused(true),
      ok(200, "OK", `${booking}:15`, "listMine", "appointments"),
      crash("account", "Appointment.find"),
    ],
  );

  trace.route(
    api,
    "PATCH",
    "/api/appointments/:id/cancel",
    `${bookingRoutes}:12`,
    patient,
    [
      rejectOperators,
      ...asPatient,
      validate(`${bookingRoutes}:12`),
      controller("cancelMine", `${booking}:18-23`, `${bookingRoutes}:12`, { fields: ["id"] }),
      ...closeAppointment("cancelAppointment", `${booking}:19-21`, "userId"),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      ...cannotClose(true),
      ok(200, "Appointment cancelled.", `${booking}:22`, "cancelMine", "appointment"),
      crash("account", ...closingFails),
    ],
  );

  /* ------------------------------------------------------------- Payments */

  const RETRIEVE = "stripe.checkout.sessions.retrieve";
  const CREATE = "stripe.checkout.sessions.create";
  const paid = "This appointment is already paid.";

  trace.route(
    api,
    "POST",
    "/api/payments/checkout/:appointmentId",
    `${paymentRoutes}:11-16`,
    patient,
    [
      rejectOperators,
      ...requireRole(`${paymentRoutes}:13`, "User"),
      validate(`${paymentRoutes}:14`),
      controller("checkout", `${payments}:4-7`, `${paymentRoutes}:15`, {
        fields: ["appointmentId"],
      }),
      service("startCheckout", `${PAY}:57-121`, `${payments}:5`, {
        fields: ["user", "appointmentId"],
      }),
      database("Appointment.findById", `${PAY}:58`, { depth: 2, fields: ["_id"] }),
      { ...requireStripe(`${PAY}:67`), depth: 2 },
      service("callStripe", `${PAY}:29-38`, `${PAY}:72`, {
        depth: 2,
        sometimes: true,
        fields: ["request"],
      }),
      outside(RETRIEVE, `${PAY}:72`, { depth: 3, sometimes: true }),
      ...recordPayment(`${PAY}:74`, 2),
      outside(CREATE, `${PAY}:84-108`, { depth: 3, sometimes: true }),
      database("Appointment.updateOne", `${PAY}:112-115`, {
        depth: 2,
        sometimes: true,
        fields: ["_id", "status", "stripeSessionId"],
      }),
      ...closeCheckout(`${PAY}:117`, 2),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      refuse(404, "We couldn’t find that appointment.", `${PAY}:59`, [
        "startCheckout",
        "Appointment.findById",
      ]),
      refuse(403, "This appointment belongs to someone else.", `${PAY}:61`, [
        "startCheckout",
        "Appointment.findById",
      ]),
      refuse(409, "This appointment is …, so it can’t be paid.", `${PAY}:64`, [
        "startCheckout",
        "Appointment.findById",
      ]),
      refuse(409, paid, `${PAY}:66`, ["startCheckout", "Appointment.findById"]),
      noStripe,
      stripeDown(RETRIEVE, CREATE),
      refuse(409, paid, `${PAY}:75`, ["startCheckout", "Appointment.findById", RETRIEVE]),
      refuse(
        409,
        "Your payment is still being processed. Check back in a little while.",
        `${PAY}:79`,
        ["startCheckout", "Appointment.findById", RETRIEVE],
      ),
      refuse(502, "The payment page couldn’t be opened. Please try again.", `${PAY}:110`, [
        "startCheckout",
        CREATE,
      ]),
      refuse(409, "This appointment was just changed, so it can’t be paid.", `${PAY}:118`, [
        "startCheckout",
        "Appointment.updateOne",
      ]),
      ok(200, "Continue to Stripe to pay.", `${payments}:6`, "checkout", "url"),
      crash(
        "account",
        "Appointment.findById",
        RETRIEVE,
        "mark paid",
        "read paid",
        CREATE,
        "Appointment.updateOne",
      ),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/payments/verify",
    `${paymentRoutes}:17`,
    patient,
    [
      rejectOperators,
      ...requireRole(`${paymentRoutes}:17`, "User"),
      validate(`${paymentRoutes}:17`),
      controller("verify", `${payments}:9-12`, `${paymentRoutes}:17`, { fields: ["session_id"] }),
      service("verifyCheckout", `${PAY}:124-138`, `${payments}:10`, {
        fields: ["user", "sessionId"],
      }),
      { ...requireStripe(`${PAY}:125`), depth: 2 },
      service("callStripe", `${PAY}:29-38`, `${PAY}:126`, { depth: 2, fields: ["request"] }),
      outside(RETRIEVE, `${PAY}:126`, { depth: 3 }),
      database("Appointment.findById", `${PAY}:128`, {
        depth: 2,
        sometimes: true,
        fields: ["_id"],
      }),
      ...recordPayment(`${PAY}:134`, 2),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      noStripe,
      stripeDown(RETRIEVE),
      refuse(404, "We couldn’t find that payment.", `${PAY}:129`, [
        "verifyCheckout",
        RETRIEVE,
        "Appointment.findById",
      ]),
      refuse(403, "This payment belongs to someone else.", `${PAY}:131`, [
        "verifyCheckout",
        "Appointment.findById",
      ]),
      ok(
        200,
        ["Payment received.", "This payment hasn’t been completed."],
        `${payments}:11`,
        "verify",
        "paid",
        "processing",
        "appointment",
      ),
      crash("account", RETRIEVE, "Appointment.findById", "mark paid", "read paid"),
    ],
  );

  /* -------------------------------------------------------- Doctor's panel */

  const desk = `${B}/controllers/doctorPanel.js`;
  const deskRoutes = `${B}/routes/doctorPanel.js`;
  const asDoctor = requireRole(`${deskRoutes}:11`, "Doctor");

  trace.route(
    api,
    "POST",
    "/api/doctor/login",
    `${deskRoutes}:10`,
    open,
    [
      rejectOperators,
      loginLimiter(`${deskRoutes}:10`),
      validate(`${deskRoutes}:10`),
      controller("login", `${desk}:9-13`, `${deskRoutes}:10`, { fields: ["email", "password"] }),
      ...authenticate(`${desk}:11`, "Doctor"),
      ...signToken(`${desk}:12`),
    ],
    [
      operators,
      tooMany,
      invalid,
      wrongPassword,
      ok(200, "Welcome back.", `${desk}:12`, "login", "token", "doctor"),
      crash("lookup", "bcrypt.compare", "jwt.sign"),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/doctor/appointments",
    `${deskRoutes}:12`,
    doctor,
    [
      rejectOperators,
      ...asDoctor,
      controller("listAppointments", `${desk}:15-21`, `${deskRoutes}:12`),
      database("Appointment.find", `${desk}:16-19`, { fields: ["docId"] }),
    ],
    [
      operators,
      ...refused(true),
      ok(200, "OK", `${desk}:20`, "listAppointments", "appointments"),
      crash("account", "Appointment.find"),
    ],
  );
  trace.route(
    api,
    "PATCH",
    "/api/doctor/appointments/:id/complete",
    `${deskRoutes}:13`,
    doctor,
    [
      rejectOperators,
      ...asDoctor,
      validate(`${deskRoutes}:13`),
      controller("complete", `${desk}:23-26`, `${deskRoutes}:13`, { fields: ["id"] }),
      ...closeAppointment("completeAppointment", `${desk}:24`, "docId"),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      ...cannotClose(true),
      ok(200, "Appointment marked as completed.", `${desk}:25`, "complete", "appointment"),
      crash("account", ...closingFails),
    ],
  );
  trace.route(
    api,
    "PATCH",
    "/api/doctor/appointments/:id/cancel",
    `${deskRoutes}:14`,
    doctor,
    [
      rejectOperators,
      ...asDoctor,
      validate(`${deskRoutes}:14`),
      controller("cancel", `${desk}:28-33`, `${deskRoutes}:14`, { fields: ["id"] }),
      ...closeAppointment("cancelAppointment", `${desk}:29-31`, "docId"),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      ...cannotClose(true),
      ok(200, "Appointment cancelled.", `${desk}:32`, "cancel", "appointment"),
      crash("account", ...closingFails),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/doctor/dashboard",
    `${deskRoutes}:15`,
    doctor,
    [
      rejectOperators,
      ...asDoctor,
      controller("dashboard", `${desk}:35-45`, `${deskRoutes}:15`),
      ...figures(`${desk}:36`, "docId"),
    ],
    [
      operators,
      ...refused(true),
      ok(
        200,
        "OK",
        `${desk}:37-44`,
        "dashboard",
        "earnings",
        "appointments",
        "patients",
        "byStatus",
        "trend",
        "latestAppointments",
      ),
      crash("account", ...figuresFail),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/doctor/me",
    `${deskRoutes}:16`,
    doctor,
    [rejectOperators, ...asDoctor, controller("getMe", `${desk}:47-49`, `${deskRoutes}:16`)],
    [operators, ...refused(true), ok(200, "OK", `${desk}:48`, "getMe", "doctor"), crash("account")],
  );
  trace.route(
    api,
    "PUT",
    "/api/doctor/me",
    `${deskRoutes}:17`,
    doctor,
    [
      rejectOperators,
      ...asDoctor,
      validate(`${deskRoutes}:17`),
      controller("updateMe", `${desk}:51-58`, `${deskRoutes}:17`, { fields: ["address"] }),
      database("Doctor.save", `${desk}:56`, { fields: ["address"] }),
    ],
    [
      operators,
      ...refused(true),
      invalid,
      ok(200, "Profile updated.", `${desk}:57`, "updateMe", "doctor"),
      crash("account", "Doctor.save"),
    ],
  );

  /* ---------------------------------------------------------------- Admin */

  const staff = `${B}/controllers/admin.js`;
  const staffRoutes = `${B}/routes/admin.js`;
  const asAdmin = requireRole(`${staffRoutes}:12`, null);

  trace.route(
    api,
    "POST",
    "/api/admin/login",
    `${staffRoutes}:11`,
    open,
    [
      rejectOperators,
      loginLimiter(`${staffRoutes}:11`),
      validate(`${staffRoutes}:11`),
      controller("login", `${staff}:11-15`, `${staffRoutes}:11`, {
        fields: ["email", "password"],
      }),
      service("authenticateAdmin", `${AUTH}:47-52`, `${staff}:13`, {
        fields: ["email", "password"],
      }),
      ...signToken(`${staff}:14`),
    ],
    [
      operators,
      tooMany,
      invalid,
      refuse(401, WRONG, `${AUTH}:50`, ["authenticateAdmin"]),
      ok(200, "Welcome back.", `${staff}:14`, "login", "token", "admin"),
      crash("jwt.sign"),
    ],
  );
  trace.route(
    api,
    "POST",
    "/api/admin/doctors",
    `${staffRoutes}:13-18`,
    admin,
    [
      rejectOperators,
      ...asAdmin,
      ...upload(`${staffRoutes}:15`),
      validate(`${staffRoutes}:16`),
      controller("addDoctor", `${staff}:17-28`, `${staffRoutes}:17`, { fields: ["password"] }),
      service("hashPassword", `${AUTH}:12`, `${staff}:19`, { fields: ["password"] }),
      library("bcrypt.hash", `${AUTH}:12`, { depth: 2 }),
      ...saveImage(`${staff}:20`, false),
      database("Doctor.create", `${staff}:22`, { fields: ["password", "image"] }),
      ...removeImage(`${staff}:25`),
    ],
    [
      operators,
      ...refused(false),
      ...badImage,
      refuse(
        400,
        ["Add a profile image.", "Please fix the highlighted fields."],
        `${VALIDATE}:30`,
        ["validate"],
        { more: true, fields: BAD_FIELDS },
      ),
      ok(201, "Doctor added.", `${staff}:23`, "addDoctor", "doctor"),
      emailTaken("Doctor.create"),
      crash("parseForm", "bcrypt.hash", ...savingFails, "Doctor.create"),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/admin/doctors",
    `${staffRoutes}:19`,
    admin,
    [
      rejectOperators,
      ...asAdmin,
      controller("listDoctors", `${staff}:30-32`, `${staffRoutes}:19`),
      database("Doctor.find", `${staff}:31`),
    ],
    [
      operators,
      ...refused(false),
      ok(200, "OK", `${staff}:31`, "listDoctors", "doctors"),
      crash("Doctor.find"),
    ],
  );
  trace.route(
    api,
    "PATCH",
    "/api/admin/doctors/:id/availability",
    `${staffRoutes}:20-24`,
    admin,
    [
      rejectOperators,
      ...asAdmin,
      validate(`${staffRoutes}:22`),
      controller("setAvailability", `${staff}:35-41`, `${staffRoutes}:23`, {
        fields: ["id", "available"],
      }),
      ...findDoctor(`${staff}:36`),
      database("Doctor.save", `${staff}:38`, { fields: ["available"] }),
    ],
    [
      operators,
      ...refused(false),
      invalid,
      noDoctor,
      ok(200, "… is now ….", `${staff}:40`, "setAvailability", "doctor"),
      crash("find doctor", "Doctor.save"),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/admin/appointments",
    `${staffRoutes}:25`,
    admin,
    [
      rejectOperators,
      ...asAdmin,
      controller("listAppointments", `${staff}:43-45`, `${staffRoutes}:25`),
      database("Appointment.find", `${staff}:44`),
    ],
    [
      operators,
      ...refused(false),
      ok(200, "OK", `${staff}:44`, "listAppointments", "appointments"),
      crash("Appointment.find"),
    ],
  );
  trace.route(
    api,
    "PATCH",
    "/api/admin/appointments/:id/cancel",
    `${staffRoutes}:26`,
    admin,
    [
      rejectOperators,
      ...asAdmin,
      validate(`${staffRoutes}:26`),
      controller("cancel", `${staff}:47-50`, `${staffRoutes}:26`, { fields: ["id"] }),
      ...closeAppointment("cancelAppointment", `${staff}:48`, null),
    ],
    [
      operators,
      ...refused(false),
      invalid,
      ...cannotClose(false),
      ok(200, "Appointment cancelled.", `${staff}:49`, "cancel", "appointment"),
      crash(...closingFails),
    ],
  );
  trace.route(
    api,
    "GET",
    "/api/admin/dashboard",
    `${staffRoutes}:27`,
    admin,
    [
      rejectOperators,
      ...asAdmin,
      controller("dashboard", `${staff}:52-67`, `${staffRoutes}:27`),
      database("Doctor.countDocuments", `${staff}:54`),
      database("User.countDocuments", `${staff}:55`),
      ...figures(`${staff}:56`, null),
    ],
    [
      operators,
      ...refused(false),
      ok(
        200,
        "OK",
        `${staff}:58-66`,
        "dashboard",
        "doctors",
        "patients",
        "appointments",
        "revenue",
        "byStatus",
        "trend",
        "latestAppointments",
      ),
      crash("Doctor.countDocuments", "User.countDocuments", ...figuresFail),
    ],
  );
}

/* ------------------------------------------------------------------- Flows */

const OFFLINE = "We couldn’t reach MediSlot. Check your connection and try again.";

/** The one text the user sees, or null if there can be several. */
const textOf = (ending: EndingFact) =>
  ending.messages.length === 1 && !ending.more ? (ending.messages[0] ?? null) : null;

const says = (place: string, ending: EndingFact, certain = true): EffectFact =>
  effect("message", place, { text: textOf(ending), certain });
/** The rules refuse several fields: each message stands next to its field. */
const saysAt = (file: string, root: number, fields: number[], ending: EndingFact): EffectFact[] =>
  ending.more
    ? [root, ...fields].map((line) => says(`${file}:${line}`, ending, false))
    : [says(`${file}:${root}`, ending)];
const offline = (place: string, ...more: EffectFact[]): ScreenFact =>
  screen(effect("message", place, { text: OFFLINE }), ...more);
const shows = (place: string) => effect("update", place);

function siteFlows(trace: Trace): void {
  const S = "frontend/src";
  const queries = `${S}/lib/queries.js`;
  const get = (at: string) => browser("get", `${queries}:7`, `${queries}:${at}`);
  /** A 401 ends the session, and the guard then opens the login page. */
  const toLogin = (ending: EndingFact) =>
    ending.status === 401
      ? [
          effect("go_to", `${S}/components/auth/RequireAuth.jsx:18`, {
            text: "/login",
            certain: false,
          }),
        ]
      : [];

  const top = `${S}/components/landing/TopDoctors.jsx`;
  const specialities = `${S}/components/landing/Specialities.jsx`;
  const landing = `${S}/pages/Landing.jsx`;
  const detail = `${S}/pages/DoctorDetail.jsx`;
  const mine = `${S}/pages/Appointments.jsx`;
  const profile = `${S}/pages/Profile.jsx`;
  const query = (
    path: string,
    starts: Parameters<Trace["flow"]>[5],
    screens: Parameters<Trace["flow"]>[7],
    away: ScreenFact,
    fields: string[] = [],
    ways: Way[] = [],
  ) => {
    const at = `${queries}:7`;
    trace.flow(site, "GET", "get", at, fields, starts, [path], screens, away, { ways });
  };

  query(
    "/api/doctors",
    [
      {
        page: "/",
        trigger: "load",
        place: `${specialities}:41`,
        steps: [component("Specialities", `${specialities}:40-105`, `${landing}:13`), get("11")],
      },
      {
        page: "/",
        trigger: "load",
        place: `${top}:30`,
        steps: [component("TopDoctors", `${top}:29-108`, `${landing}:14`), get("11")],
      },
      {
        page: "/doctors",
        trigger: "load",
        place: `${S}/pages/Doctors.jsx:22`,
        steps: [get("11")],
      },
      { page: "/doctors/:id", trigger: "load", place: `${detail}:161`, steps: [get("11")] },
    ],
    (ending) =>
      ending.ok ? screen(shows(`${specialities}:41`)) : screen(says(`${top}:78`, ending)),
    offline(`${top}:78`),
    [],
    [
      {
        starts: [2],
        screens: (ending) =>
          ending.ok
            ? screen(shows(`${S}/pages/Doctors.jsx:22`))
            : screen(says(`${S}/pages/Doctors.jsx:90`, ending)),
        offline: offline(`${S}/pages/Doctors.jsx:90`),
      },
      {
        // The page of one doctor only looks for similar ones, and is silent without them.
        starts: [3],
        screens: (ending) => (ending.ok ? screen(shows(`${detail}:161`)) : screen()),
        offline: screen(),
      },
    ],
  );

  const stats = `${S}/components/landing/Stats.jsx`;
  query(
    "/api/stats",
    [
      {
        page: "/",
        trigger: "load",
        place: `${stats}:7`,
        steps: [component("Stats", `${stats}:6-39`, `${landing}:16`), get("16")],
      },
    ],
    (ending) => (ending.ok ? screen(shows(`${stats}:7`)) : screen()),
    screen(),
  );

  query(
    "/api/doctors/…",
    [
      { page: "/doctors/:id", trigger: "load", place: `${detail}:155-160`, steps: [get("22")] },
      {
        shared: "PageTitle",
        trigger: "load",
        place: `${S}/components/layout/PageTitle.jsx:20-23`,
        steps: [get("22")],
      },
    ],
    (ending) =>
      ending.ok
        ? screen(shows(`${detail}:155-160`))
        : [400, 404].includes(ending.status ?? 0)
          ? screen(effect("message", `${detail}:119`, { text: "We couldn’t find that doctor" }))
          : screen(says(`${detail}:142`, ending)),
    offline(`${detail}:142`),
    [],
    [
      {
        // The title of the page asks the same question. The page itself shows what went wrong.
        starts: [1],
        screens: (ending) =>
          ending.ok
            ? screen(shows(`${S}/components/layout/PageTitle.jsx:20-23`))
            : [400, 404].includes(ending.status ?? 0)
              ? screen(effect("message", `${detail}:119`, { text: "We couldn’t find that doctor" }))
              : screen(says(`${detail}:142`, ending)),
        offline: offline(`${detail}:142`),
      },
    ],
  );

  const booking = `${S}/components/booking/BookingPanel.jsx`;
  const bookingPanel = component("BookingPanel", `${booking}:18-152`, `${detail}:186`);
  query(
    "/api/doctors/…/slots",
    [
      {
        page: "/doctors/:id",
        trigger: "load",
        place: `${booking}:32`,
        sometimes: true,
        steps: [bookingPanel, get("29")],
      },
    ],
    (ending) =>
      ending.ok ? screen(shows(`${booking}:32`)) : screen(says(`${booking}:93`, ending)),
    offline(`${booking}:93`),
    ["date"],
  );

  trace.flow(
    site,
    "POST",
    "BookingPanel",
    `${booking}:45`,
    ["docId", "slotDate", "slotTime"],
    [
      {
        page: "/doctors/:id",
        trigger: "click",
        place: `${booking}:144`,
        steps: [bookingPanel],
      },
    ],
    ["/api/appointments"],
    (ending) =>
      ending.ok
        ? screen(
            effect("reload", `${booking}:47`),
            effect("message", `${booking}:49`),
            effect("go_to", `${booking}:50`, { text: "/appointments" }),
          )
        : ending.status === 401
          ? screen(effect("go_to", `${booking}:39-41`, { text: "/login" }))
          : screen(
              says(`${booking}:125`, ending),
              effect("update", `${booking}:55`, { names: ["chosenTime"] }),
              effect("reload", `${booking}:56`),
            ),
    offline(
      `${booking}:125`,
      effect("update", `${booking}:55`, { names: ["chosenTime"] }),
      effect("reload", `${booking}:56`),
    ),
  );

  const auth = `${S}/lib/auth.js`;
  const openSession = (at: string) => browser("openSession", `${auth}:6-11`, `${auth}:${at}`);
  const signIn = (
    page: string,
    file: string,
    submit: string,
    step: Step,
    line: string,
    path: string,
    fields: string[],
    shown: (ending: EndingFact) => EffectFact[],
    done: EffectFact[],
    root: string,
  ) => {
    trace.flow(
      site,
      "POST",
      "openSession",
      `${auth}:7`,
      fields,
      [
        {
          page,
          trigger: "submit",
          place: `${S}/pages/${file}:${submit}`,
          steps: [step, openSession(line)],
        },
      ],
      [path],
      (ending) => (ending.ok ? screen(shows(`${auth}:9`), ...done) : screen(...shown(ending))),
      offline(root),
    );
  };

  signIn(
    "/login",
    "Login.jsx",
    "73",
    browser("logIn", `${auth}:13`, `${S}/pages/Login.jsx:50`),
    "13",
    "/api/users/login",
    ["email", "password"],
    (ending) => saysAt(`${S}/pages/Login.jsx`, 74, [81, 88], ending),
    [effect("go_to", `${S}/pages/Login.jsx:45`, { text: "/appointments", certain: false })],
    `${S}/pages/Login.jsx:74`,
  );
  signIn(
    "/register",
    "Register.jsx",
    "78",
    browser("registerAccount", `${auth}:14`, `${S}/pages/Register.jsx:54`),
    "14",
    "/api/users/register",
    ["name", "email", "password"],
    (ending) =>
      ending.status === 409
        ? [says(`${S}/pages/Register.jsx:94`, ending)]
        : saysAt(`${S}/pages/Register.jsx`, 79, [85, 94, 102], ending),
    [
      effect("message", `${S}/pages/Register.jsx:56`),
      effect("go_to", `${S}/pages/Register.jsx:49`, { text: "/doctors", certain: false }),
    ],
    `${S}/pages/Register.jsx:79`,
  );

  const menu = `${S}/components/layout/AccountMenu.jsx`;
  query(
    "/api/users/me",
    [
      { page: "/profile", trigger: "load", place: `${profile}:83`, steps: [get("35")] },
      {
        shared: "Navbar",
        trigger: "load",
        place: `${menu}:20`,
        sometimes: true,
        steps: [
          component("AccountMenu", `${menu}:19-100`, `${S}/components/layout/Navbar.jsx:114`),
          get("35"),
        ],
      },
    ],
    (ending) =>
      ending.ok
        ? screen(shows(`${profile}:83`))
        : screen(says(`${profile}:106`, ending), ...toLogin(ending)),
    offline(`${profile}:106`),
    [],
    [
      {
        starts: [1],
        screens: (ending) => (ending.ok ? screen(shows(`${menu}:20`)) : screen()),
        offline: screen(),
      },
    ],
  );

  query(
    "/api/appointments/mine",
    [{ page: "/appointments", trigger: "load", place: `${mine}:32`, steps: [get("40")] }],
    (ending) =>
      ending.ok
        ? screen(shows(`${mine}:32`))
        : screen(says(`${mine}:119`, ending), ...toLogin(ending)),
    offline(`${mine}:119`),
  );

  const closed = effect("update", `${mine}:43`, { names: ["dialogOpen"] });
  trace.flow(
    site,
    "PATCH",
    "Appointments",
    `${mine}:39`,
    [],
    [{ page: "/appointments", trigger: "click", place: `${mine}:164` }],
    ["/api/appointments/…/cancel"],
    (ending) =>
      ending.ok
        ? screen(effect("message", `${mine}:40`), closed, effect("reload", `${mine}:44`))
        : screen(
            says(`${mine}:41`, ending),
            closed,
            effect("reload", `${mine}:44`),
            ...toLogin(ending),
          ),
    offline(`${mine}:41`, closed, effect("reload", `${mine}:44`)),
  );

  trace.flow(
    site,
    "POST",
    "Appointments",
    `${mine}:50`,
    [],
    [{ page: "/appointments", trigger: "click", place: `${mine}:74` }],
    ["/api/payments/checkout/…"],
    (ending) =>
      ending.ok
        ? screen(
            effect("update", `${mine}:52`, { names: ["leaving"] }),
            effect("go_to", `${mine}:53`),
          )
        : screen(says(`${mine}:56`, ending), effect("reload", `${mine}:58`), ...toLogin(ending)),
    offline(`${mine}:56`, effect("reload", `${mine}:58`)),
  );

  const notice = `${S}/components/appointments/PaymentNotice.jsx`;
  const CHARGED = "If you were charged, the payment is safe with Stripe.";
  trace.flow(
    site,
    "GET",
    "paymentQuery",
    `${notice}:22-25`,
    ["session_id"],
    [
      {
        page: "/appointments",
        trigger: "load",
        place: `${notice}:63-66`,
        steps: [component("PaymentNotice", `${notice}:59-119`, `${mine}:95`)],
      },
    ],
    ["/api/payments/verify"],
    (ending) =>
      ending.ok
        ? screen(
            effect("reload", `${notice}:27`, { certain: false }),
            effect("update", `${notice}:63-66`),
          )
        : screen(
            effect("message", `${notice}:90-92`, {
              certain: false,
              text: textOf(ending) === null ? null : `${textOf(ending)} ${CHARGED}`,
            }),
            ...toLogin(ending),
          ),
    screen(effect("message", `${notice}:90-92`, { text: `${OFFLINE} ${CHARGED}`, certain: false })),
  );

  const form = `${S}/components/profile/ProfileForm.jsx`;
  trace.flow(
    site,
    "PUT",
    "ProfileForm",
    `${form}:40`,
    ["name", "phone", "gender", "dob", "address", "image"],
    [
      {
        page: "/profile",
        trigger: "submit",
        place: `${form}:52`,
        steps: [component("ProfileForm", `${form}:15-147`, `${profile}:111`)],
      },
    ],
    ["/api/users/me"],
    (ending) =>
      ending.ok
        ? screen(
            effect("update", `${form}:41`, { names: ["editing"] }),
            effect("message", `${form}:42`),
          )
        : screen(
            // Problems with the photo are shown next to it.
            ...(ending.fields.includes("errors") && !ending.more
              ? [says(`${form}:56`, ending)]
              : saysAt(form, 53, [56, 67, 86, 93, 110, 119, 127], ending)),
            ...toLogin(ending),
          ),
    offline(`${form}:53`),
  );
}

function panelFlows(trace: Trace): void {
  const A = "admin/src";
  const queries = `${A}/lib/queries.js`;
  const layout = `${A}/components/PanelLayout.jsx`;
  const get = (at: string) => browser("get", `${queries}:4`, `${queries}:${at}`);
  const loadError = `${A}/components/LoadError.jsx:18`;
  const toLogin = (ending: EndingFact) =>
    ending.status === 401
      ? [effect("go_to", `${layout}:152`, { text: "/login", certain: false })]
      : [];

  const login = `${A}/pages/Login.jsx`;
  trace.flow(
    panel,
    "POST",
    "Login",
    `${login}:90`,
    ["email", "password"],
    [{ page: "/login", trigger: "submit", place: `${login}:117` }],
    ["/api/admin/login", "/api/doctor/login"],
    (ending) =>
      ending.ok
        ? screen(effect("go_to", `${login}:85`, { certain: false }))
        : screen(...saysAt(login, 125, [132, 139], ending)),
    offline(`${login}:125`),
  );

  const query = (
    page: string,
    file: string,
    line: string,
    at: string,
    path: string,
    message = loadError,
  ) => {
    const place = `${A}/pages/${file}:${line}`;
    trace.flow(
      panel,
      "GET",
      "get",
      `${queries}:4`,
      [],
      [{ page, trigger: "load", place, steps: [get(at)] }],
      [path],
      (ending) =>
        ending.ok ? screen(shows(place)) : screen(says(message, ending), ...toLogin(ending)),
      offline(message),
    );
  };
  query("/admin", "Dashboard.jsx", "111", "10", "/api/admin/dashboard");
  query("/doctor", "Dashboard.jsx", "111", "10", "/api/doctor/dashboard");
  query("/admin/appointments", "Appointments.jsx", "43", "16", "/api/admin/appointments");
  query("/doctor/appointments", "Appointments.jsx", "43", "16", "/api/doctor/appointments");
  query("/admin/doctors", "Doctors.jsx", "47", "21", "/api/admin/doctors");

  const userMenu = (page: string) => ({
    page,
    trigger: "load" as const,
    place: `${layout}:104`,
    sometimes: true,
    steps: [component("UserMenu", `${layout}:102-137`, `${layout}:172`), get("26")],
  });
  trace.flow(
    panel,
    "GET",
    "get",
    `${queries}:4`,
    [],
    [
      userMenu("/doctor"),
      userMenu("/doctor/appointments"),
      {
        page: "/doctor/profile",
        trigger: "load",
        place: `${A}/pages/Profile.jsx:162`,
        steps: [get("26")],
      },
      userMenu("/doctor/profile"),
      userMenu("/doctor/*"),
    ],
    ["/api/doctor/me"],
    (ending) => (ending.ok ? screen(shows(`${layout}:104`)) : screen(...toLogin(ending))),
    screen(),
    {
      ways: [
        {
          // Only the profile page itself says what went wrong.
          starts: [2, 3],
          screens: (ending) =>
            ending.ok
              ? screen(shows(`${layout}:104`))
              : screen(says(`${A}/components/LoadError.jsx:18`, ending, false), ...toLogin(ending)),
          offline: screen(
            effect("message", `${A}/components/LoadError.jsx:18`, {
              text: OFFLINE,
              certain: false,
            }),
          ),
        },
      ],
    },
  );

  const table = `${A}/pages/Appointments.jsx`;
  const closed = effect("update", `${table}:55`, { names: ["dialogOpen"] });
  const again = effect("reload", `${table}:56`);
  for (const [page, paths] of [
    ["/admin/appointments", ["/api/admin/appointments/…/cancel"]],
    [
      "/doctor/appointments",
      ["/api/doctor/appointments/…/cancel", "/api/doctor/appointments/…/complete"],
    ],
  ] as const) {
    trace.flow(
      panel,
      "PATCH",
      "Appointments",
      `${table}:51`,
      [],
      [{ page, trigger: "click", place: `${table}:140` }],
      [...paths],
      (ending) =>
        ending.ok
          ? screen(says(`${table}:52`, ending), closed, again)
          : screen(says(`${table}:53`, ending), closed, again, ...toLogin(ending)),
      offline(`${table}:53`, closed, again),
    );
  }

  const optimistic = `${A}/hooks/useOptimisticAvailability.js`;
  const flip = (ending: EndingFact): ScreenFact =>
    ending.ok
      ? screen(effect("message", `${optimistic}:23`), effect("reload", `${optimistic}:28`))
      : screen(
          shows(`${optimistic}:25`),
          says(`${optimistic}:26`, ending),
          effect("reload", `${optimistic}:28`),
          ...toLogin(ending),
        );
  const flipOffline = screen(
    shows(`${optimistic}:25`),
    effect("message", `${optimistic}:26`, { text: OFFLINE }),
    effect("reload", `${optimistic}:28`),
  );
  trace.flow(
    panel,
    "PATCH",
    "Doctors",
    `${A}/pages/Doctors.jsx:50`,
    ["available"],
    [102, 144].map((line) => ({
      page: "/admin/doctors",
      trigger: "click" as const,
      place: `${A}/pages/Doctors.jsx:${line}`,
    })),
    ["/api/admin/doctors/…/availability"],
    flip,
    flipOffline,
  );

  const profile = `${A}/pages/Profile.jsx`;
  trace.flow(
    panel,
    "PUT",
    "Identity",
    `${profile}:27`,
    ["available"],
    [
      {
        page: "/doctor/profile",
        trigger: "click",
        place: `${profile}:55`,
        steps: [component("Identity", `${profile}:24-67`, `${profile}:186`)],
      },
    ],
    ["/api/doctor/me"],
    flip,
    flipOffline,
  );
  trace.flow(
    panel,
    "PUT",
    "DetailsForm",
    `${profile}:88`,
    ["fees", "address", "about"],
    [
      {
        page: "/doctor/profile",
        trigger: "submit",
        place: `${profile}:100`,
        steps: [component("DetailsForm", `${profile}:69-159`, `${profile}:187`)],
      },
    ],
    ["/api/doctor/me"],
    (ending) =>
      ending.ok
        ? screen(shows(`${profile}:89`), effect("message", `${profile}:91`))
        : screen(...saysAt(profile, 112, [120, 128, 135, 144], ending), ...toLogin(ending)),
    offline(`${profile}:112`),
  );

  const add = `${A}/pages/AddDoctor.jsx`;
  trace.flow(
    panel,
    "POST",
    "AddDoctor",
    `${add}:45`,
    [
      "image",
      "name",
      "email",
      "password",
      "speciality",
      "degree",
      "experience",
      "fees",
      "address",
      "about",
    ],
    [{ page: "/admin/doctors/new", trigger: "submit", place: `${add}:63` }],
    ["/api/admin/doctors"],
    (ending) =>
      ending.ok
        ? screen(
            effect("message", `${add}:46`),
            effect("go_to", `${add}:47`, { text: "/admin/doctors" }),
          )
        : screen(
            ...(ending.status === 409
              ? [says(`${add}:89`, ending)]
              : ending.fields.includes("errors") && !ending.more
                ? [says(`${add}:70`, ending)]
                : saysAt(add, 78, [70, 87, 89, 93, 97, 105, 106, 107, 111, 116, 122], ending)),
            ...toLogin(ending),
          ),
    offline(`${add}:78`),
  );
}

/* ------------------------------------------------------------------- Pages */

function pages(trace: Trace): void {
  const S = "frontend/src";
  const guard = locked(`${S}/components/auth/RequireAuth.jsx:9-20`);
  trace.page(site, "/", "Landing", `${S}/pages/Landing.jsx:9-21`);
  trace.page(site, "/doctors", "Doctors", `${S}/pages/Doctors.jsx:20-119`);
  trace.page(site, "/doctors/:id", "DoctorDetail", `${S}/pages/DoctorDetail.jsx:147-218`);
  trace.page(site, "/login", "Login", `${S}/pages/Login.jsx:28-97`);
  trace.page(site, "/register", "Register", `${S}/pages/Register.jsx:30-111`);
  trace.page(site, "/appointments", "Appointments", `${S}/pages/Appointments.jsx:29-168`, guard);
  trace.page(site, "/profile", "Profile", `${S}/pages/Profile.jsx:82-118`, guard);
  trace.page(site, "/styleguide", "Styleguide", `${S}/pages/Styleguide.jsx:14-95`);
  trace.page(site, "*", "NotFound", `${S}/pages/NotFound.jsx:3-18`);

  const A = "admin/src";
  const layout = `${A}/components/PanelLayout.jsx:140-189`;
  const asAdmin = locked(layout, "admin");
  const asDoctor = locked(layout, "doctor");
  trace.page(panel, "/", "Home", `${A}/App.jsx:13-16`);
  trace.page(panel, "/login", "Login", `${A}/pages/Login.jsx:61-155`);
  trace.page(panel, "/admin", "Dashboard", `${A}/pages/Dashboard.jsx:110-162`, asAdmin);
  trace.page(panel, "/admin/doctors", "Doctors", `${A}/pages/Doctors.jsx:45-153`, asAdmin);
  trace.page(panel, "/admin/doctors/new", "AddDoctor", `${A}/pages/AddDoctor.jsx:29-136`, asAdmin);
  trace.page(
    panel,
    "/admin/appointments",
    "Appointments",
    `${A}/pages/Appointments.jsx:40-163`,
    asAdmin,
  );
  trace.page(panel, "/admin/*", "NotFound", `${A}/pages/NotFound.jsx:5-20`, asAdmin);
  trace.page(panel, "/doctor", "Dashboard", `${A}/pages/Dashboard.jsx:110-162`, asDoctor);
  trace.page(
    panel,
    "/doctor/appointments",
    "Appointments",
    `${A}/pages/Appointments.jsx:40-163`,
    asDoctor,
  );
  trace.page(panel, "/doctor/profile", "Profile", `${A}/pages/Profile.jsx:161-192`, asDoctor);
  trace.page(panel, "/doctor/*", "NotFound", `${A}/pages/NotFound.jsx:5-20`, asDoctor);
  trace.page(panel, "*", "Home", `${A}/App.jsx:13-16`);

  const ui = `${S}/components`;
  trace.part(site, "ToastProvider", `${ui}/ui/Toast.jsx:15-81`);
  trace.part(site, "PageTitle", `${ui}/layout/PageTitle.jsx:16-35`);
  trace.part(site, "Layout", `${ui}/layout/Layout.jsx:8-41`);
  trace.part(site, "Navbar", `${ui}/layout/Navbar.jsx:81-191`);
  trace.part(site, "ScrollManager", `${ui}/layout/ScrollManager.jsx:5-20`);
  trace.part(site, "Footer", `${ui}/layout/Footer.jsx:23-75`);
  trace.part(panel, "ToastProvider", `${ui}/ui/Toast.jsx:15-81`);
}

function roles(trace: Trace): void {
  const S = "frontend/src";
  const A = "admin/src";
  const C = `${S}/components`;
  trace.role("page", "shown_at", "/", `${S}/pages/Landing.jsx`);
  trace.role("page", "shown_at", "/doctors", `${S}/pages/Doctors.jsx`);
  trace.role("page", "shown_at", "/doctors/:id", `${S}/pages/DoctorDetail.jsx`);
  trace.role("page", "shown_at", "/login", `${S}/pages/Login.jsx`, `${A}/pages/Login.jsx`);
  trace.role("page", "shown_at", "/register", `${S}/pages/Register.jsx`);
  trace.role("page", "shown_at", "/appointments", `${S}/pages/Appointments.jsx`);
  trace.role("page", "shown_at", "/profile", `${S}/pages/Profile.jsx`);
  trace.role("page", "shown_at", "/styleguide", `${S}/pages/Styleguide.jsx`);
  trace.role("page", "shown_at", "*", `${S}/pages/NotFound.jsx`);
  trace.role("page", "shown_at", "/", `${A}/App.jsx`);
  trace.role("page", "shown_at", "/admin", `${A}/pages/Dashboard.jsx`);
  trace.role("page", "shown_at", "/admin/doctors", `${A}/pages/Doctors.jsx`);
  trace.role("page", "shown_at", "/admin/doctors/new", `${A}/pages/AddDoctor.jsx`);
  trace.role("page", "shown_at", "/admin/appointments", `${A}/pages/Appointments.jsx`);
  trace.role("page", "shown_at", "/admin/*", `${A}/pages/NotFound.jsx`);
  trace.role("page", "shown_at", "/doctor/profile", `${A}/pages/Profile.jsx`);

  trace.role("api_route", "registers_routes", "2", APP);
  trace.role("api_route", "registers_routes", "3", `${B}/routes/appointments.js`);
  trace.role("api_route", "registers_routes", "3", `${B}/routes/doctors.js`);
  trace.role("api_route", "registers_routes", "3", `${B}/routes/payments.js`);
  trace.role("api_route", "registers_routes", "4", `${B}/routes/users.js`);
  trace.role("api_route", "registers_routes", "7", `${B}/routes/admin.js`);
  trace.role("api_route", "registers_routes", "7", `${B}/routes/doctorPanel.js`);
  trace.role("check", "runs_before_route", "requireRole", REQUIRE);
  trace.role("check", "runs_before_route", "loginLimiter", `${B}/middleware/rateLimit.js`);
  trace.role("check", "runs_before_route", "rejectOperators", `${B}/middleware/sanitize.js`);
  trace.role("check", "runs_before_route", "parseImageForm", UPLOAD);
  trace.role("check", "runs_before_route", "validate", VALIDATE);
  trace.role("check", "handles_errors", "errorHandler", ERRORS);
  trace.role("controller", "answers_route", "POST /api/admin/login", `${B}/controllers/admin.js`);
  trace.role(
    "controller",
    "answers_route",
    "POST /api/appointments",
    `${B}/controllers/appointments.js`,
  );
  trace.role(
    "controller",
    "answers_route",
    "POST /api/doctor/login",
    `${B}/controllers/doctorPanel.js`,
  );
  trace.role("controller", "answers_route", "GET /api/doctors", `${B}/controllers/doctors.js`);
  trace.role(
    "controller",
    "answers_route",
    "POST /api/payments/webhook",
    `${B}/controllers/payments.js`,
  );
  trace.role("controller", "answers_route", "GET /api/stats", `${B}/controllers/stats.js`);
  trace.role(
    "controller",
    "answers_route",
    "POST /api/users/register",
    `${B}/controllers/users.js`,
  );
  trace.role("service", "called_by_controller", "getDoctor", BOOKING);
  trace.role("service", "called_by_controller", "register", AUTH);
  trace.role("service", "called_by_controller", "updateMe", IMAGES);
  trace.role("service", "called_by_controller", "webhook", PAY);
  trace.role("service", "called_by_controller", "dashboard", STATS);
  trace.role("model", "defines_model", "Appointment", `${B}/models/Appointment.js`);
  trace.role("model", "defines_model", "Doctor", `${B}/models/Doctor.js`);
  trace.role("model", "defines_model", "User", `${B}/models/User.js`);
  trace.role(
    "shared",
    "on_every_page",
    "",
    `${C}/ui/Toast.jsx`,
    `${C}/layout/PageTitle.jsx`,
    `${C}/layout/Layout.jsx`,
    `${C}/layout/Navbar.jsx`,
    `${C}/layout/ScrollManager.jsx`,
    `${C}/layout/Footer.jsx`,
  );

  trace.role(
    "other",
    "starts_app",
    "",
    `${S}/main.jsx`,
    `${S}/App.jsx`,
    `${A}/main.jsx`,
    `${B}/server.js`,
  );
  const all = (folder: string, names: string, ending: string) =>
    names.split(" ").map((name) => `${folder}/${name}${ending}`);
  trace.role(
    "other",
    "component",
    "",
    ...all(
      `${A}/components`,
      "AppointmentsTable Avatar ConfirmDialog ImageDropzone ListSkeleton LoadError Menu PanelLayout Switch TableFrame Textarea TrendChart",
      ".jsx",
    ),
    ...all(`${C}/appointments`, "AppointmentCard CancelDialog PaymentNotice", ".jsx"),
    ...all(`${C}/auth`, "AuthLayout AuthScene PasswordInput RequireAuth", ".jsx"),
    ...all(`${C}/booking`, "BookingPanel DateStrip SlotPicker", ".jsx"),
    ...all(`${C}/doctors`, "DoctorCard DoctorGrid", ".jsx"),
    ...all(
      `${C}/landing`,
      "CtaPanel Hero HeroScroll HeroStatic HowItWorks Specialities SpecialityIcon SpecialityTile Stats Testimonials TopDoctors",
      ".jsx",
    ),
    ...all(`${C}/layout`, "AccountMenu Logo", ".jsx"),
    ...all(`${C}/profile`, "AvatarField CropDialog ProfileForm", ".jsx"),
    ...all(
      `${C}/ui`,
      "Badge Button Card CountUp Dialog Field FormAlert Input Reveal Select Skeleton StateMessage TextLink",
      ".jsx",
    ),
  );
  trace.role(
    "other",
    "hook",
    "",
    ...all(`${A}/hooks`, "useOptimisticAvailability useSession", ".js"),
    ...all(
      `${S}/hooks`,
      "useCompletedFields useLogOut useMediaQuery useReturnTo useSession",
      ".js",
    ),
    `${C}/ui/toast-context.js`,
  );
  trace.role(
    "other",
    "sends_requests",
    "",
    ...all(`${A}/lib`, "api queries", ".js"),
    ...all(`${S}/lib`, "api auth queries", ".js"),
  );
  trace.role(
    "other",
    "schema",
    "",
    `${A}/lib/validation.js`,
    `${S}/lib/validation.js`,
    ...all(B, "models/address utils/schemas", ".js"),
  );
  trace.role(
    "other",
    "settings",
    "",
    ...all("admin", "eslint.config vite.config", ".js"),
    ...all("frontend", "eslint.config vite.config", ".js"),
    "backend/eslint.config.js",
    "eslint.config.js",
  );
  trace.role(
    "other",
    "helper",
    "",
    ...all(`${A}/lib`, "nav query-client session table-classes", ".js"),
    ...all(`${B}/utils`, "AppError constants db env respond slots", ".js"),
    ...all(C, "auth/bloom landing/hero-content landing/hero-timeline", ".js"),
    ...all(
      `${S}/lib`,
      "crop-image cx format motion query-client schedule session specialities stage",
      ".js",
    ),
    ...all("scripts/lib", "doctor-portraits fake-stripe seed-data", ".mjs"),
  );
  trace.role(
    "other",
    "not_reached",
    "",
    ...all("scripts", "process-collage process-hero seed smoke", ".mjs"),
  );
  trace.role(
    "test",
    "test_name",
    "",
    ...all(
      "tests/api",
      "01-no-token 02-wrong-role 03-tampered-token 04-nosql-injection 05-duplicate-email",
      ".spec.js",
    ),
    ...all(
      "tests/e2e",
      "01-patient-register 02-patient-login 03-filter-doctors 04-book-slot 05-double-booking 06-cancel-releases-slot 07-profile-validation 08-admin-add-doctor 09-admin-availability 10-doctor-completes",
      ".spec.js",
    ),
    ...all(
      "tests",
      "env global-setup helpers nfr/axe.spec nfr/compat.spec nfr/nfr.config perf/load playwright.config",
      ".js",
    ),
    ...all("tests", "nfr/lighthouse run-suite", ".mjs"),
    // Reports that were saved with the tests.
    ...all(
      "tests/results/run-1/html/trace",
      "assets/codeMirrorModule-CSkp-Nts assets/defaultSettingsView--egDycny assets/modulepreload-polyfill-Dezn_h7o assets/settingsView-B25beNj5 assets/urlMatch-DpjG71V2 assets/workbench-B9SN2Xrl index.e2SyvPxs snapshot.B_TRmHQN sw.bundle uiMode.dvQd-psC uiModeTrace.D_UqoIMH",
      ".js",
    ),
  );
}

export function medislot(): FlowFacts {
  const trace = new Trace([
    {
      key: panel,
      kind: "frontend",
      name: "medislot-admin",
      folder: "admin",
      technologies: ["React"],
      supported: true,
      entry: spot("admin/src/main.jsx:16-28"),
      list: spot("admin/src/App.jsx:20-37"),
    },
    {
      key: api,
      kind: "backend",
      name: "medislot-backend",
      folder: "backend",
      technologies: ["Express", "Mongoose"],
      supported: true,
      entry: spot(`${APP}:19`),
      list: null,
    },
    {
      key: site,
      kind: "frontend",
      name: "medislot-frontend",
      folder: "frontend",
      technologies: ["React"],
      supported: true,
      entry: spot("frontend/src/main.jsx:16-28"),
      list: spot("frontend/src/App.jsx:31-47"),
    },
  ]);
  pages(trace);
  trace.model("Appointment", `${B}/models/Appointment.js:62`, [
    "userId",
    "docId",
    "userData",
    "docData",
    "slotDate",
    "slotTime",
    "amount",
    "status",
    "paymentStatus",
    "stripeSessionId",
    "paidAt",
    "cancelledBy",
  ]);
  trace.model("Doctor", `${B}/models/Doctor.js:38`, [
    "name",
    "email",
    "password",
    "image",
    "speciality",
    "degree",
    "experience",
    "about",
    "fees",
    "address",
    "available",
  ]);
  trace.model("User", `${B}/models/User.js:36`, [
    "name",
    "email",
    "password",
    "image",
    "phone",
    "address",
    "gender",
    "dob",
  ]);
  routes(trace);
  siteFlows(trace);
  panelFlows(trace);
  roles(trace);

  /* Everything that leads to closeAppointment, for the example of a change check. */
  const inBackend = (from: string, to: string) => {
    trace.use(`${B}/${from}`, `${B}/${to}`);
  };
  inBackend(
    "services/appointments.js#cancelAppointment",
    "services/appointments.js#closeAppointment",
  );
  inBackend(
    "services/appointments.js#completeAppointment",
    "services/appointments.js#closeAppointment",
  );
  inBackend("controllers/appointments.js#cancelMine", "services/appointments.js#cancelAppointment");
  inBackend("controllers/doctorPanel.js#cancel", "services/appointments.js#cancelAppointment");
  inBackend("controllers/doctorPanel.js#complete", "services/appointments.js#completeAppointment");
  inBackend("controllers/admin.js#cancel", "services/appointments.js#cancelAppointment");
  inBackend("routes/appointments.js#appointmentsRouter", "controllers/appointments.js#cancelMine");
  inBackend("routes/doctorPanel.js#doctorPanelRouter", "controllers/doctorPanel.js#cancel");
  inBackend("routes/doctorPanel.js#doctorPanelRouter", "controllers/doctorPanel.js#complete");
  inBackend("routes/admin.js#adminRouter", "controllers/admin.js#cancel");
  inBackend("app.js#createApp", "routes/appointments.js#appointmentsRouter");
  inBackend("app.js#createApp", "routes/doctorPanel.js#doctorPanelRouter");
  inBackend("app.js#createApp", "routes/admin.js#adminRouter");
  inBackend("server.js#server", "app.js#createApp");

  return trace.facts({
    project: {
      state: "ready",
      reasons: [],
      evidence: [
        { technology: "React", place: spot("admin/package.json:27") },
        { technology: "React Router", place: spot("admin/package.json:31") },
        { technology: "React Query", place: spot("admin/package.json:23") },
        { technology: "axios", place: spot("admin/package.json:24") },
        { technology: "Express", place: spot("backend/package.json:17") },
        { technology: "Mongoose", place: spot("backend/package.json:21") },
      ],
      apps: trace.apps,
    },
    forms: [],
  });
}
