import type { EffectFact, EndingFact, FlowFacts } from "../../src/scanner/facts.js";
import { appKey } from "../../src/scanner/keys.js";
import {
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
  Trace,
} from "./trace.js";

/**
 * MuhammadUzaif30/thumbify, traced by hand at this commit. React Router,
 * contexts and axios in client/, Express 5 and Mongoose in server/.
 */
export const THUMBIFY_COMMIT = "94d06f2a6f0f3296911f146e2b3f1f00555a257a";

const web = appKey("frontend", "client");
const api = appKey("backend", "server");

const SERVER = "server/server.ts";
const LIMITS = "server/configs/rateLimits.ts";
const AUTH = "server/controllers/AuthControllers.ts";
const BILLING = "server/controllers/BillingController.ts";
const THUMBS = "server/controllers/ThumbnailController.ts";
const USERS = "server/controllers/UserController.ts";
const USAGE = "server/services/usage.ts";
const SESSION = "server/configs/session.ts";
const HANDLER = `${SERVER}:104-127`;
const SENT = `${SERVER}:126`;
const PROTECT = "server/middlewares/auth.ts";
const VALIDATE = "server/middlewares/validate.ts";

/* --------------------------------------------------------- Parts of routes */

const apiLimiter = check("apiLimiter", `${LIMITS}:35-40`, `${SERVER}:91`);
const tooMany = answer(
  429,
  "Too many requests. Please slow down and try again shortly.",
  `${LIMITS}:27`,
  ["apiLimiter"],
);
const protect = (at: string) => check("protect", `${PROTECT}:3-11`, at);
const notLoggedIn = answer(401, "You are not logged in", `${PROTECT}:7`, ["protect"]);
const validate = (at: string) => check("validate", `${VALIDATE}:12-31`, at);
const notAnObject = answer(400, "Request body must be a JSON object", `${VALIDATE}:18`, [
  "validate",
]);
const invalid = answer(400, "Invalid request", `${VALIDATE}:24`, ["validate"], { more: true });
const failed = (...labels: string[]) =>
  answer(500, "Internal server error", SENT, labels, { handler: HANDLER });
/** The error handler turns Mongoose's CastError into this. */
const badId = (...labels: string[]) =>
  answer(400, "Invalid id", SENT, labels, { handler: HANDLER });
/** An error from Stripe can carry its own status and message. */
const outsideFailed = (...labels: string[]) =>
  answer(null, "Internal server error", SENT, labels, { handler: HANDLER, more: true, ok: false });

const regenerate = (at: string) => [
  service("regenerateSession", `${SESSION}:20-23`, at, { fields: [] }),
  library("req.session.regenerate", `${SESSION}:22`, { depth: 2 }),
];

const usage = (at: string) => [
  service("getDailyUsage", `${USAGE}:16-39`, at, { fields: ["userId"] }),
  database("Thumbnail.countDocuments", `${USAGE}:21-25`, {
    depth: 2,
    fields: ["userId", "createdAt"],
  }),
  database("User.findById", `${USAGE}:26`, { depth: 2, fields: ["_id"] }),
];

export function thumbify(): FlowFacts {
  const trace = new Trace([
    {
      key: web,
      kind: "frontend",
      name: "reactjs",
      folder: "client",
      technologies: ["React"],
      supported: true,
      entry: spot("client/src/main.tsx:5-11"),
      list: spot("client/src/App.tsx:37-51"),
    },
    {
      key: api,
      kind: "backend",
      name: "server",
      folder: "server",
      technologies: ["Express", "Mongoose"],
      supported: true,
      entry: spot(`${SERVER}:25`),
      list: null,
    },
  ]);

  /* ----------------------------------------------------------------- Pages */

  const generate = "client/src/pages/Generate.tsx";
  trace.page(web, "/", "HomePage", "client/src/pages/HomePage.tsx:10-23");
  trace.page(web, "/generate", "Generate", `${generate}:21-298`);
  trace.page(web, "/generate/:id", "Generate", `${generate}:21-298`, locked(`${generate}:130`));
  trace.page(web, "/my-generation", "MyGeneration", "client/src/pages/MyGeneration.tsx:24-324");
  trace.page(web, "/preview", "YtPreview", "client/src/pages/YtPreview.tsx:4-24");
  trace.page(web, "/login", "Login", "client/src/components/Login.tsx:33-316");
  trace.page(web, "/contact", "Contact", "client/src/pages/Contact.tsx:46-238");
  trace.page(web, "/pricing", "PricingPage", "client/src/pages/PricingPage.tsx:8-27");
  trace.page(web, "/billing", "Billing", "client/src/pages/Billing.tsx:34-217");
  for (const path of [
    "/support",
    "/affiliate",
    "/company",
    "/blogs",
    "/community",
    "/careers",
    "/about",
    "/privacy",
    "/terms",
  ]) {
    trace.page(web, path, "InfoPage", "client/src/pages/InfoPage.tsx:8-58");
  }
  trace.page(web, "*", "NotFound", "client/src/pages/NotFound.tsx:6-42");

  const CONTEXT = "client/src/context/AuthContext.tsx";
  const NAVBAR = "client/src/components/Navbar.tsx";
  trace.part(web, "AuthProvider", `${CONTEXT}:32-109`);
  trace.part(web, "LenisScroll", "client/src/components/LenisScroll.tsx:4-27");
  trace.part(web, "ScrollExtras", "client/src/components/ScrollExtras.tsx:6-41");
  trace.part(web, "Navbar", `${NAVBAR}:8-140`);
  trace.part(web, "Footer", "client/src/components/Footer.tsx:7-56");

  trace.model("User", "server/models/User.ts:37", [
    "name",
    "email",
    "password",
    "googleId",
    "plan",
    "stripeCustomerId",
    "stripeSubscriptionId",
    "subscriptionStatus",
  ]);
  trace.model("Thumbnail", "server/models/Thumbnail.ts:77", [
    "userId",
    "title",
    "description",
    "style",
    "aspect_ratio",
    "color_scheme",
    "text_overlay",
    "image_url",
    "prompt_used",
    "user_prompt",
    "isGenerating",
    "deletedAt",
  ]);

  /* ---------------------------------------------------------------- Routes */

  trace.route(
    api,
    "POST",
    "/api/billing/webhook",
    `${SERVER}:54`,
    open,
    [
      controller("handleStripeWebhook", `${BILLING}:149-191`, `${SERVER}:54`),
      library("stripe.webhooks.constructEvent", `${BILLING}:154`),
      outside("stripe.subscriptions.retrieve", `${BILLING}:166`, { sometimes: true }),
      service("findUserFor", `${BILLING}:119-127`, `${BILLING}:167`, {
        sometimes: true,
        fields: ["metadataUserId", "customer"],
      }),
      database("User.findById", `${BILLING}:121`, { depth: 2, sometimes: true, fields: ["_id"] }),
      database("User.findOne", `${BILLING}:126`, {
        depth: 2,
        sometimes: true,
        fields: ["stripeCustomerId"],
      }),
      database("User.save", `${BILLING}:171`, {
        fields: ["stripeSubscriptionId"],
        sometimes: true,
        as: "save 1",
      }),
      service("applySubscription", `${BILLING}:129-146`, `${BILLING}:173`, {
        sometimes: true,
        fields: ["subscription"],
      }),
      database("User.save", `${BILLING}:144`, {
        fields: ["plan", "stripeSubscriptionId", "subscriptionStatus"],
        depth: 2,
        sometimes: true,
        as: "save 2",
      }),
    ],
    [
      answer(503, "Payments are not configured on this server.", `${BILLING}:150`, [
        "handleStripeWebhook",
      ]),
      answer(400, "Invalid signature", `${BILLING}:157`, ["stripe.webhooks.constructEvent"]),
      answer(200, null, `${BILLING}:185`, ["handleStripeWebhook"], { fields: ["received"] }),
      answer(500, "Webhook handling failed", `${BILLING}:189`, [
        "stripe.subscriptions.retrieve",
        "User.findById",
        "User.findOne",
        "save 1",
        "save 2",
      ]),
    ],
    "webhook",
  );

  trace.route(
    api,
    "GET",
    "/health",
    `${SERVER}:67-73`,
    open,
    [controller("", `${SERVER}:67-73`, null, { as: "health" })],
    [
      answer(200, null, `${SERVER}:70`, ["health"], { fields: ["status", "db"] }),
      answer(503, null, `${SERVER}:72`, ["health"], { fields: ["status", "db"] }),
    ],
    "health",
  );

  trace.route(
    api,
    "GET",
    "/",
    `${SERVER}:87-89`,
    open,
    [controller("", `${SERVER}:87-89`, null, { as: "root" })],
    [answer(200, "Server is Live!", `${SERVER}:88`, ["root"], { fields: [] })],
    "website",
  );

  const authRoutes = "server/routes/AuthRoutes.ts";

  trace.route(
    api,
    "POST",
    "/api/auth/register",
    `${authRoutes}:10`,
    open,
    [
      apiLimiter,
      check("registerLimiter", `${LIMITS}:50-55`, `${authRoutes}:10`),
      validate(`${authRoutes}:10`),
      controller("registerUser", `${AUTH}:8-36`, `${authRoutes}:10`, {
        fields: ["name", "email", "password"],
      }),
      database("User.findOne", `${AUTH}:13`, { fields: ["email"] }),
      library("bcrypt.genSalt", `${AUTH}:18`),
      library("bcrypt.hash", `${AUTH}:19`),
      database("User.save", `${AUTH}:22`, { fields: ["name", "email", "password"] }),
      ...regenerate(`${AUTH}:25`),
    ],
    [
      tooMany,
      answer(429, "Too many sign-up attempts. Please try again in 15 minutes.", `${LIMITS}:27`, [
        "registerLimiter",
      ]),
      notAnObject,
      invalid,
      answer(400, "User already exists", `${AUTH}:15`, ["registerUser", "User.findOne"]),
      answer(200, "Account created successfully", `${AUTH}:29-32`, ["registerUser"], {
        fields: ["message", "user"],
      }),
      failed(
        "User.findOne",
        "bcrypt.genSalt",
        "bcrypt.hash",
        "User.save",
        "req.session.regenerate",
      ),
    ],
  );

  trace.route(
    api,
    "POST",
    "/api/auth/login",
    `${authRoutes}:11`,
    open,
    [
      apiLimiter,
      check("loginLimiter", `${LIMITS}:42-48`, `${authRoutes}:11`),
      validate(`${authRoutes}:11`),
      controller("loginUser", `${AUTH}:38-64`, `${authRoutes}:11`, {
        fields: ["email", "password"],
      }),
      database("User.findOne", `${AUTH}:42`, { fields: ["email"] }),
      library("bcrypt.compare", `${AUTH}:47`),
      ...regenerate(`${AUTH}:53`),
    ],
    [
      tooMany,
      answer(
        429,
        "Too many failed login attempts. Please try again in 15 minutes.",
        `${LIMITS}:27`,
        ["loginLimiter"],
      ),
      notAnObject,
      invalid,
      answer(400, "Invalid email or password", `${AUTH}:44`, ["loginUser", "User.findOne"]),
      answer(400, "Invalid email or password", `${AUTH}:49`, ["loginUser", "bcrypt.compare"]),
      answer(200, "Login successful", `${AUTH}:57-60`, ["loginUser"], {
        fields: ["message", "user"],
      }),
      failed("User.findOne", "bcrypt.compare", "req.session.regenerate"),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/auth/google/config",
    `${authRoutes}:12`,
    open,
    [apiLimiter, controller("getGoogleConfig", `${AUTH}:94-96`, `${authRoutes}:12`)],
    [tooMany, answer(200, null, `${AUTH}:95`, ["getGoogleConfig"], { fields: ["clientId"] })],
  );

  trace.route(
    api,
    "POST",
    "/api/auth/google",
    `${authRoutes}:13`,
    open,
    [
      apiLimiter,
      check("loginLimiter", `${LIMITS}:42-48`, `${authRoutes}:13`),
      validate(`${authRoutes}:13`),
      controller("googleLogin", `${AUTH}:99-148`, `${authRoutes}:13`, { fields: ["credential"] }),
      outside("googleClient.verifyIdToken", `${AUTH}:108`),
      database("User.findOne", `${AUTH}:119`, { as: "by google", fields: ["googleId"] }),
      database("User.findOne", `${AUTH}:125`, {
        as: "by email",
        sometimes: true,
        fields: ["email"],
      }),
      database("User.save", `${AUTH}:128`, { sometimes: true, fields: ["googleId"] }),
      database("User.create", `${AUTH}:131`, {
        sometimes: true,
        fields: ["name", "email", "googleId"],
      }),
      ...regenerate(`${AUTH}:137`),
    ],
    [
      tooMany,
      answer(
        429,
        "Too many failed login attempts. Please try again in 15 minutes.",
        `${LIMITS}:27`,
        ["loginLimiter"],
      ),
      notAnObject,
      invalid,
      answer(503, "Google sign-in is not configured on this server.", `${AUTH}:102`, [
        "googleLogin",
      ]),
      answer(401, "Google sign-in failed. Please try again.", `${AUTH}:111`, [
        "googleClient.verifyIdToken",
      ]),
      answer(401, "Your Google account email is not verified.", `${AUTH}:115`, [
        "googleLogin",
        "googleClient.verifyIdToken",
      ]),
      answer(
        200,
        ["Account created successfully", "Login successful"],
        `${AUTH}:141-144`,
        ["googleLogin"],
        { fields: ["message", "user"] },
      ),
      failed("by google", "by email", "User.save", "User.create", "req.session.regenerate"),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/auth/verify",
    `${authRoutes}:14`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${authRoutes}:14`),
      controller("verifyUser", `${AUTH}:76-91`, `${authRoutes}:14`),
      database("User.findById", `${AUTH}:83`, { fields: ["_id"] }),
    ],
    [
      tooMany,
      notLoggedIn,
      answer(401, "Not logged in", `${AUTH}:80`, ["verifyUser"]),
      answer(401, "Invalid user", `${AUTH}:85`, ["verifyUser", "User.findById"]),
      answer(200, null, `${AUTH}:87`, ["verifyUser"], { fields: ["user"] }),
      failed("User.findById"),
      badId("User.findById"),
    ],
  );

  trace.route(
    api,
    "POST",
    "/api/auth/logout",
    `${authRoutes}:15`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${authRoutes}:15`),
      controller("logoutUser", `${AUTH}:66-74`, `${authRoutes}:15`),
      library("req.session.destroy", `${AUTH}:67-73`),
    ],
    [
      tooMany,
      notLoggedIn,
      answer(200, "Logout successful", `${AUTH}:72`, ["logoutUser"]),
      failed("req.session.destroy"),
    ],
  );

  const thumbRoutes = "server/routes/ThumbnailRoutes.ts";
  const unauthorized = (place: string, label: string) =>
    answer(401, "Unauthorized", place, [label]);

  trace.route(
    api,
    "POST",
    "/api/thumbnail/generate",
    `${thumbRoutes}:10`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${thumbRoutes}:10`),
      check("generateLimiter", `${LIMITS}:57-64`, `${thumbRoutes}:10`),
      validate(`${thumbRoutes}:10`),
      controller("generateThumbnail", `${THUMBS}:33-139`, `${thumbRoutes}:10`, {
        fields: ["title", "prompt", "style", "aspect_ratio", "color_scheme", "text_overlay"],
      }),
      ...usage(`${THUMBS}:59`),
      database("Thumbnail.create", `${THUMBS}:66-75`, {
        fields: [
          "userId",
          "title",
          "user_prompt",
          "style",
          "aspect_ratio",
          "color_scheme",
          "text_overlay",
          "isGenerating",
        ],
      }),
      outside("fetch", `${THUMBS}:92-102`),
      library("fs.mkdirSync", `${THUMBS}:114`),
      library("fs.writeFileSync", `${THUMBS}:115`),
      database("Thumbnail.save", `${THUMBS}:121`, {
        fields: ["prompt_used", "image_url", "isGenerating"],
      }),
      database("Thumbnail.findByIdAndDelete", `${THUMBS}:131`, {
        sometimes: true,
        fields: ["_id"],
      }),
    ],
    [
      tooMany,
      notLoggedIn,
      answer(
        429,
        "You're generating too fast. Please wait a few minutes and try again.",
        `${LIMITS}:27`,
        ["generateLimiter"],
      ),
      notAnObject,
      invalid,
      unauthorized(`${THUMBS}:39`, "generateThumbnail"),
      answer(
        429,
        "Daily limit of … thumbnails reached. Try again tomorrow (resets at midnight UTC).",
        `${THUMBS}:61-63`,
        ["generateThumbnail"],
      ),
      answer(500, "Internal server error", `${THUMBS}:107`, ["generateThumbnail", "fetch"], {
        handler: HANDLER,
      }),
      answer(201, "Thumbnail generated", `${THUMBS}:123-126`, ["generateThumbnail"], {
        fields: ["message", "thumbnail"],
      }),
      failed(
        "Thumbnail.countDocuments",
        "User.findById",
        "Thumbnail.create",
        "fetch",
        "fs.mkdirSync",
        "fs.writeFileSync",
        "Thumbnail.save",
      ),
      badId("User.findById"),
    ],
  );

  trace.route(
    api,
    "DELETE",
    "/api/thumbnail/delete/:id",
    `${thumbRoutes}:11`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${thumbRoutes}:11`),
      validate(`${thumbRoutes}:11`),
      controller("deleteThumbnail", `${THUMBS}:141-173`, `${thumbRoutes}:11`, { fields: ["id"] }),
      database("Thumbnail.findOneAndUpdate", `${THUMBS}:152-155`, {
        fields: ["_id", "userId", "deletedAt"],
      }),
      library("fs.unlinkSync", `${THUMBS}:165`, { sometimes: true }),
    ],
    [
      tooMany,
      notLoggedIn,
      invalid,
      unauthorized(`${THUMBS}:147`, "deleteThumbnail"),
      answer(404, "Thumbnail not found", `${THUMBS}:157`, [
        "deleteThumbnail",
        "Thumbnail.findOneAndUpdate",
      ]),
      answer(200, "Thumbnail deleted successfully", `${THUMBS}:169`, ["deleteThumbnail"]),
      failed("Thumbnail.findOneAndUpdate", "fs.unlinkSync"),
      badId("Thumbnail.findOneAndUpdate"),
    ],
  );

  const userRoutes = "server/routes/UserRoutes.ts";

  trace.route(
    api,
    "GET",
    "/api/user/thumbnails",
    `${userRoutes}:9`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${userRoutes}:9`),
      controller("getUsersThumbnails", `${USERS}:6-16`, `${userRoutes}:9`),
      database("Thumbnail.find", `${USERS}:11`, { fields: ["userId", "deletedAt"] }),
    ],
    [
      tooMany,
      notLoggedIn,
      unauthorized(`${USERS}:9`, "getUsersThumbnails"),
      answer(200, null, `${USERS}:12`, ["getUsersThumbnails"], { fields: ["thumbnails"] }),
      failed("Thumbnail.find"),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/user/usage",
    `${userRoutes}:10`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${userRoutes}:10`),
      controller("getUsage", `${USERS}:36-45`, `${userRoutes}:10`),
      ...usage(`${USERS}:41`),
    ],
    [
      tooMany,
      notLoggedIn,
      unauthorized(`${USERS}:39`, "getUsage"),
      answer(200, null, `${USERS}:41`, ["getUsage"], {
        fields: ["used", "limit", "remaining", "resetsAt"],
      }),
      failed("Thumbnail.countDocuments", "User.findById"),
      badId("User.findById"),
    ],
  );

  trace.route(
    api,
    "GET",
    "/api/user/thumbnail/:id",
    `${userRoutes}:11`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${userRoutes}:11`),
      validate(`${userRoutes}:11`),
      controller("getThumbnailById", `${USERS}:19-34`, `${userRoutes}:11`, { fields: ["id"] }),
      database("Thumbnail.findOne", `${USERS}:27`, { fields: ["userId", "_id", "deletedAt"] }),
    ],
    [
      tooMany,
      notLoggedIn,
      invalid,
      unauthorized(`${USERS}:25`, "getThumbnailById"),
      answer(404, "Thumbnail not found", `${USERS}:28`, ["getThumbnailById", "Thumbnail.findOne"]),
      answer(200, null, `${USERS}:30`, ["getThumbnailById"], { fields: ["thumbnail"] }),
      failed("Thumbnail.findOne"),
      badId("Thumbnail.findOne"),
    ],
  );

  const billingRoutes = "server/routes/BillingRoutes.ts";
  const notConfigured = (place: string, label: string) =>
    answer(503, "Payments are not configured on this server.", place, [label]);

  trace.route(
    api,
    "GET",
    "/api/billing",
    `${billingRoutes}:11`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${billingRoutes}:11`),
      controller("getBilling", `${BILLING}:17-40`, `${billingRoutes}:11`),
      database("User.findById", `${BILLING}:19`, { fields: ["_id"] }),
    ],
    [
      tooMany,
      notLoggedIn,
      answer(401, "Invalid user", `${BILLING}:20`, ["getBilling", "User.findById"]),
      answer(200, null, `${BILLING}:23-36`, ["getBilling"], {
        fields: [
          "plan",
          "planName",
          "dailyLimit",
          "subscriptionStatus",
          "canManage",
          "paymentsEnabled",
          "plans",
        ],
      }),
      failed("User.findById"),
      badId("User.findById"),
    ],
  );

  trace.route(
    api,
    "POST",
    "/api/billing/checkout",
    `${billingRoutes}:12`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${billingRoutes}:12`),
      validate(`${billingRoutes}:12`),
      controller("createCheckoutSession", `${BILLING}:43-96`, `${billingRoutes}:12`, {
        fields: ["plan"],
      }),
      database("User.findById", `${BILLING}:49`, { fields: ["_id"] }),
      outside("stripe.customers.create", `${BILLING}:60-64`, { sometimes: true }),
      database("User.save", `${BILLING}:66`, { sometimes: true, fields: ["stripeCustomerId"] }),
      outside("stripe.checkout.sessions.create", `${BILLING}:71-90`),
    ],
    [
      tooMany,
      notLoggedIn,
      notAnObject,
      invalid,
      notConfigured(`${BILLING}:45`, "createCheckoutSession"),
      answer(401, "Invalid user", `${BILLING}:50`, ["createCheckoutSession", "User.findById"]),
      answer(
        409,
        `You're already on the … plan. Use "Manage subscription" on the Billing page to change or cancel it.`,
        `${BILLING}:53-55`,
        ["createCheckoutSession", "User.findById"],
      ),
      answer(200, null, `${BILLING}:92`, ["createCheckoutSession"], { fields: ["url"] }),
      failed("User.findById", "User.save"),
      badId("User.findById"),
      outsideFailed("stripe.customers.create", "stripe.checkout.sessions.create"),
    ],
  );

  trace.route(
    api,
    "POST",
    "/api/billing/portal",
    `${billingRoutes}:13`,
    locked(`${PROTECT}:3-11`),
    [
      apiLimiter,
      protect(`${billingRoutes}:13`),
      controller("createPortalSession", `${BILLING}:99-116`, `${billingRoutes}:13`),
      database("User.findById", `${BILLING}:103`, { fields: ["_id"] }),
      outside("stripe.billingPortal.sessions.create", `${BILLING}:108-111`),
    ],
    [
      tooMany,
      notLoggedIn,
      notConfigured(`${BILLING}:101`, "createPortalSession"),
      answer(400, "You don't have a subscription yet.", `${BILLING}:105`, [
        "createPortalSession",
        "User.findById",
      ]),
      answer(200, null, `${BILLING}:112`, ["createPortalSession"], { fields: ["url"] }),
      failed("User.findById"),
      badId("User.findById"),
      outsideFailed("stripe.billingPortal.sessions.create"),
    ],
  );

  /* ----------------------------------------------------------------- Flows */

  /** `toast.error(error?.response?.data?.message || …)` */
  const toast = (place: string, ending: EndingFact): EffectFact =>
    effect("message", place, {
      text: ending.messages.length === 1 && !ending.more ? (ending.messages[0] ?? null) : null,
    });
  const changes = (place: string, ...names: string[]) => effect("update", place, { names });

  const login = "client/src/components/Login.tsx";
  const google = "client/src/components/GoogleSignInButton.tsx";

  trace.flow(
    web,
    "GET",
    "fetchUser",
    `${CONTEXT}:93`,
    [],
    [
      {
        shared: "AuthProvider",
        trigger: "load",
        place: `${CONTEXT}:102-104`,
        steps: [browser("fetchUser", `${CONTEXT}:91-100`, `${CONTEXT}:103`)],
      },
    ],
    ["/api/auth/verify"],
    ({ ok }) =>
      ok
        ? screen(changes(`${CONTEXT}:38`, "user", "isLoggedIn", "authLoading"))
        : screen(changes(`${CONTEXT}:98`, "authLoading")),
    screen(changes(`${CONTEXT}:98`, "authLoading")),
  );

  const submit = { page: "/login", trigger: "submit", place: `${login}:230` } as const;
  const handleSubmit = browser("handleSubmit", `${login}:99-110`, `${login}:230`);

  trace.flow(
    web,
    "POST",
    "signUp",
    `${CONTEXT}:45`,
    ["name", "email", "password"],
    [{ ...submit, steps: [handleSubmit, browser("signUp", `${CONTEXT}:43-52`, `${login}:106`)] }],
    ["/api/auth/register"],
    (ending) =>
      ending.ok
        ? screen(
            changes(`${CONTEXT}:38`, "user", "isLoggedIn", "loading"),
            effect("message", `${login}:65`),
            effect("go_to", `${login}:66`, { text: "/generate", certain: false }),
          )
        : screen(toast(`${CONTEXT}:49`, ending), changes(`${login}:107`, "loading")),
    screen(
      effect("message", `${CONTEXT}:49`, { text: "Sign up failed" }),
      changes(`${login}:107`, "loading"),
    ),
  );

  trace.flow(
    web,
    "POST",
    "login",
    `${CONTEXT}:56`,
    ["email", "password"],
    [{ ...submit, steps: [handleSubmit, browser("login", `${CONTEXT}:54-63`, `${login}:105`)] }],
    ["/api/auth/login"],
    (ending) =>
      ending.ok
        ? screen(
            changes(`${CONTEXT}:38`, "user", "isLoggedIn", "loading"),
            effect("message", `${login}:68`),
            effect("go_to", `${login}:69`, { text: "/", certain: false }),
          )
        : screen(toast(`${CONTEXT}:60`, ending), changes(`${login}:107`, "loading")),
    screen(
      effect("message", `${CONTEXT}:60`, { text: "Login failed" }),
      changes(`${login}:107`, "loading"),
    ),
  );

  trace.flow(
    web,
    "POST",
    "loginWithGoogle",
    `${CONTEXT}:68`,
    ["credential"],
    [
      {
        page: "/login",
        trigger: "other",
        place: `${login}:219`,
        steps: [
          browser("handleGoogle", `${login}:112-120`, `${login}:219`),
          browser("loginWithGoogle", `${CONTEXT}:66-75`, `${login}:115`),
        ],
      },
    ],
    ["/api/auth/google"],
    (ending) =>
      ending.ok
        ? screen(
            changes(`${CONTEXT}:38`, "user", "isLoggedIn", "loading"),
            effect("message", `${login}:68`),
            effect("go_to", `${login}:69`, { text: "/", certain: false }),
          )
        : screen(toast(`${CONTEXT}:72`, ending), changes(`${login}:116`, "loading")),
    screen(
      effect("message", `${CONTEXT}:72`, { text: "Google sign-in failed" }),
      changes(`${login}:116`, "loading"),
    ),
  );

  trace.flow(
    web,
    "POST",
    "logout",
    `${CONTEXT}:79`,
    [],
    [
      {
        shared: "Navbar",
        trigger: "click",
        place: `${NAVBAR}:75`,
        steps: [
          browser("handleLogout", `${NAVBAR}:18-20`, `${NAVBAR}:75`),
          browser("logout", `${CONTEXT}:77-89`, `${NAVBAR}:19`),
        ],
      },
      {
        shared: "Navbar",
        trigger: "click",
        place: `${NAVBAR}:117-120`,
        steps: [
          browser("handleLogout", `${NAVBAR}:18-20`, `${NAVBAR}:119`),
          browser("logout", `${CONTEXT}:77-89`, `${NAVBAR}:19`),
        ],
      },
    ],
    ["/api/auth/logout"],
    (ending) =>
      ending.ok
        ? screen(
            changes(`${CONTEXT}:80`, "user", "isLoggedIn"),
            effect("message", `${CONTEXT}:82`),
            effect("go_to", `${NAVBAR}:19`, { text: "/" }),
          )
        : screen(toast(`${CONTEXT}:86`, ending)),
    screen(effect("message", `${CONTEXT}:86`, { text: "Logout failed" })),
  );

  const loadClientId = (at: string) => browser("loadClientId", `${google}:40-49`, at);
  trace.flow(
    web,
    "GET",
    "loadClientId",
    `${google}:41-42`,
    [],
    [
      {
        page: "/login",
        trigger: "load",
        place: `${google}:121-123`,
        sometimes: true,
        steps: [
          browser("useGoogleAvailable", `${google}:119-125`, `${login}:43`),
          loadClientId(`${google}:122`),
        ],
      },
      {
        page: "/login",
        trigger: "load",
        place: `${google}:64-106`,
        sometimes: true,
        steps: [
          component("GoogleSignInButton", `${google}:57-116`, `${login}:219`),
          loadClientId(`${google}:67`),
        ],
      },
    ],
    ["/api/auth/google/config"],
    () => screen(changes(`${google}:122`, "available")),
    screen(changes(`${google}:122`, "available")),
    {
      ways: [
        {
          starts: [1],
          screens: () => screen(changes(`${google}:69`, "status")),
          offline: screen(changes(`${google}:69`, "status")),
        },
      ],
    },
  );

  const useUsage = "client/src/hooks/useUsage.ts";
  const hero = "client/src/sections/HeroSection.tsx";
  const billing = "client/src/pages/Billing.tsx";
  const mine = "client/src/pages/MyGeneration.tsx";
  const usageOnLoad = (at: string) => [
    browser("useUsage", `${useUsage}:13-36`, at),
    browser("refresh", `${useUsage}:17-29`, `${useUsage}:32`),
  ];
  const onLoad = { trigger: "load", place: `${useUsage}:31-33` } as const;
  trace.flow(
    web,
    "GET",
    "refresh",
    `${useUsage}:23`,
    [],
    [
      {
        ...onLoad,
        page: "/",
        steps: [
          component("HeroSection", `${hero}:8-81`, "client/src/pages/HomePage.tsx:13"),
          ...usageOnLoad(`${hero}:12`),
        ],
      },
      { ...onLoad, page: "/generate", steps: usageOnLoad(`${generate}:39`) },
      {
        page: "/generate",
        trigger: "click",
        place: `${generate}:266`,
        steps: [
          browser("handleGenerate", `${generate}:56-83`, `${generate}:266`),
          browser("refresh", `${useUsage}:17-29`, `${generate}:81`),
        ],
      },
      {
        page: "/generate",
        trigger: "other",
        place: `${generate}:156`,
        steps: [
          browser("handleKeyDown", `${generate}:86-91`, `${generate}:156`),
          browser("handleGenerate", `${generate}:56-83`, `${generate}:89`),
          browser("refresh", `${useUsage}:17-29`, `${generate}:81`),
        ],
      },
      { ...onLoad, page: "/generate/:id", steps: usageOnLoad(`${generate}:39`) },
      { ...onLoad, page: "/my-generation", steps: usageOnLoad(`${mine}:30`) },
      { ...onLoad, page: "/billing", steps: usageOnLoad(`${billing}:36`) },
      {
        page: "/billing",
        trigger: "timer",
        place: `${billing}:67-82`,
        steps: [browser("refresh", `${useUsage}:17-29`, `${billing}:75`)],
      },
    ],
    ["/api/user/usage"],
    (ending) => screen(changes(`${useUsage}:${ending.ok ? 24 : 27}`, "usage")),
    screen(changes(`${useUsage}:27`, "usage")),
  );

  trace.flow(
    web,
    "POST",
    "handleGenerate",
    `${generate}:70`,
    ["title", "prompt", "style", "aspect_ratio", "color_scheme", "text_overlay"],
    [
      {
        page: "/generate",
        trigger: "click",
        place: `${generate}:266`,
        steps: [browser("handleGenerate", `${generate}:56-83`, `${generate}:266`)],
      },
      {
        page: "/generate",
        trigger: "other",
        place: `${generate}:156`,
        steps: [
          browser("handleKeyDown", `${generate}:86-91`, `${generate}:156`),
          browser("handleGenerate", `${generate}:56-83`, `${generate}:89`),
        ],
      },
    ],
    ["/api/thumbnail/generate"],
    (ending) =>
      ending.ok
        ? screen(
            changes(`${generate}:72`, "thumbnail", "loading"),
            effect("message", `${generate}:73`, { text: "Thumbnail generated" }),
            effect("go_to", `${generate}:74`, { text: "/generate/…" }),
            effect("reload", `${useUsage}:23`, { certain: false }),
          )
        : screen(
            toast(`${generate}:78`, ending),
            changes(`${generate}:80`, "loading"),
            effect("reload", `${useUsage}:23`, { certain: false }),
          ),
    screen(
      effect("message", `${generate}:78`),
      changes(`${generate}:80`, "loading"),
      effect("reload", `${useUsage}:23`, { certain: false }),
    ),
  );

  trace.flow(
    web,
    "GET",
    "fetchThumbnail",
    `${generate}:102`,
    [],
    [
      {
        page: "/generate/:id",
        trigger: "load",
        place: `${generate}:122-126`,
        steps: [browser("fetchThumbnail", `${generate}:100-119`, `${generate}:124`)],
      },
      {
        page: "/generate/:id",
        trigger: "timer",
        place: `${generate}:143`,
        steps: [browser("fetchThumbnail", `${generate}:100-119`, `${generate}:143`)],
      },
    ],
    ["/api/user/thumbnail/…"],
    (ending) =>
      ending.ok
        ? screen(
            changes(
              `${generate}:104`,
              "thumbnail",
              "loading",
              "additionalDetails",
              "colorSchemeId",
              "aspectRatio",
              "style",
              "title",
            ),
            effect("message", `${generate}:107`, { certain: false }),
            effect("go_to", `${generate}:108`, { text: "/generate", certain: false }),
          )
        : screen(toast(`${generate}:117`, ending)),
    screen(effect("message", `${generate}:117`)),
  );

  trace.flow(
    web,
    "GET",
    "fetchThumbnails",
    `${mine}:65`,
    [],
    [
      {
        page: "/my-generation",
        trigger: "load",
        place: `${mine}:75-83`,
        steps: [browser("fetchThumbnails", `${mine}:62-73`, `${mine}:78`)],
      },
    ],
    ["/api/user/thumbnails"],
    (ending) =>
      ending.ok
        ? screen(changes(`${mine}:66`, "thumbnails", "loading"))
        : screen(toast(`${mine}:69`, ending), changes(`${mine}:71`, "loading")),
    screen(effect("message", `${mine}:69`), changes(`${mine}:71`, "loading")),
  );

  trace.flow(
    web,
    "DELETE",
    "handleDelete",
    `${mine}:92`,
    [],
    [
      {
        page: "/my-generation",
        trigger: "click",
        place: `${mine}:292`,
        steps: [browser("handleDelete", `${mine}:89-99`, `${mine}:292`)],
      },
    ],
    ["/api/thumbnail/delete/…"],
    (ending) =>
      ending.ok
        ? screen(
            effect("message", `${mine}:93`, { text: "Thumbnail deleted successfully" }),
            changes(`${mine}:94`, "thumbnails"),
          )
        : screen(toast(`${mine}:97`, ending)),
    screen(effect("message", `${mine}:97`)),
  );

  trace.flow(
    web,
    "GET",
    "loadBilling",
    `${billing}:45`,
    [],
    [
      {
        page: "/billing",
        trigger: "load",
        place: `${billing}:56-60`,
        steps: [browser("loadBilling", `${billing}:43-54`, `${billing}:58`)],
      },
      {
        page: "/billing",
        trigger: "timer",
        place: `${billing}:67-82`,
        steps: [browser("loadBilling", `${billing}:43-54`, `${billing}:69`)],
      },
    ],
    ["/api/billing"],
    (ending) =>
      ending.ok
        ? screen(changes(`${billing}:46`, "billing", "loading"))
        : screen(toast(`${billing}:49`, ending), changes(`${billing}:52`, "loading")),
    screen(effect("message", `${billing}:49`), changes(`${billing}:52`, "loading")),
    {
      ways: [
        {
          // After a payment, the page asks again until the new plan is there.
          starts: [1],
          screens: (ending) =>
            ending.ok
              ? screen(
                  effect("reload", `${useUsage}:23`, { certain: false }),
                  effect("message", `${billing}:76`, { certain: false }),
                  changes(`${billing}:46`, "billing", "loading", "waitingForUpgrade", "user"),
                )
              : screen(toast(`${billing}:49`, ending), changes(`${billing}:52`, "loading")),
          offline: screen(effect("message", `${billing}:49`), changes(`${billing}:52`, "loading")),
        },
      ],
    },
  );

  trace.flow(
    web,
    "POST",
    "openPortal",
    `${billing}:90`,
    [],
    [
      {
        page: "/billing",
        trigger: "click",
        place: `${billing}:157`,
        steps: [browser("openPortal", `${billing}:87-96`, `${billing}:157`)],
      },
    ],
    ["/api/billing/portal"],
    (ending) =>
      ending.ok
        ? screen(effect("go_to", `${billing}:91`))
        : screen(toast(`${billing}:93`, ending), changes(`${billing}:94`, "openingPortal")),
    screen(effect("message", `${billing}:93`), changes(`${billing}:94`, "openingPortal")),
  );

  const pricing = "client/src/sections/PricingSection.tsx";
  const choose = (page: string, at: string) =>
    ({
      page,
      trigger: "click",
      place: `${pricing}:97`,
      steps: [
        component("PricingSection", `${pricing}:14-110`, at),
        browser("handleChoosePlan", `${pricing}:21-37`, `${pricing}:97`),
      ],
    }) as const;
  trace.flow(
    web,
    "POST",
    "handleChoosePlan",
    `${pricing}:31`,
    ["plan"],
    [
      choose("/", "client/src/pages/HomePage.tsx:18"),
      choose("/pricing", "client/src/pages/PricingPage.tsx:23"),
    ].map((start) => ({ ...start, steps: [...start.steps] })),
    ["/api/billing/checkout"],
    (ending) =>
      ending.ok
        ? screen(effect("go_to", `${pricing}:32`))
        : screen(toast(`${pricing}:34`, ending), changes(`${pricing}:35`, "redirecting")),
    screen(effect("message", `${pricing}:34`), changes(`${pricing}:35`, "redirecting")),
  );

  const download = "client/src/configs/download.ts";
  const preview = "client/src/components/PreviewPanel.tsx";
  const inPreview = (page: string) => ({
    page,
    trigger: "click" as const,
    place: `${preview}:44`,
    steps: [
      component("PreviewPanel", `${preview}:5-71`, `${generate}:286-290`),
      browser("onDownload", `${preview}:14-17`, `${preview}:44`),
      browser("downloadImage", `${download}:1-19`, `${preview}:16`),
    ],
  });
  trace.flow(
    web,
    "GET",
    "downloadImage",
    `${download}:3`,
    [],
    [
      inPreview("/generate"),
      inPreview("/generate/:id"),
      {
        page: "/my-generation",
        trigger: "click",
        place: `${mine}:300`,
        steps: [
          browser("handleDownload", `${mine}:85-87`, `${mine}:300`),
          browser("downloadImage", `${download}:1-19`, `${mine}:86`),
        ],
      },
    ],
    [],
    () => screen(),
    screen(effect("go_to", `${download}:17`)),
    { gap: "path_unknown" },
  );

  /* ----------------------------------------------------------------- Roles */

  trace.role("page", "shown_at", "/", "client/src/pages/HomePage.tsx");
  trace.role("page", "shown_at", "/generate", generate);
  trace.role("page", "shown_at", "/my-generation", mine);
  trace.role("page", "shown_at", "/preview", "client/src/pages/YtPreview.tsx");
  trace.role("page", "shown_at", "/login", login);
  trace.role("page", "shown_at", "/contact", "client/src/pages/Contact.tsx");
  trace.role("page", "shown_at", "/pricing", "client/src/pages/PricingPage.tsx");
  trace.role("page", "shown_at", "/billing", billing);
  trace.role("page", "shown_at", "/support", "client/src/pages/InfoPage.tsx");
  trace.role("page", "shown_at", "*", "client/src/pages/NotFound.tsx");
  trace.role("api_route", "registers_routes", "6", authRoutes);
  trace.role("api_route", "registers_routes", "3", billingRoutes, userRoutes, SERVER);
  trace.role("api_route", "registers_routes", "2", thumbRoutes);
  trace.role("check", "runs_before_route", "protect", PROTECT);
  trace.role("check", "runs_before_route", "validate", VALIDATE);
  trace.role("check", "runs_before_route", "apiLimiter", LIMITS);
  trace.role("controller", "answers_route", "POST /api/auth/register", AUTH);
  trace.role("controller", "answers_route", "POST /api/billing/webhook", BILLING);
  trace.role("controller", "answers_route", "POST /api/thumbnail/generate", THUMBS);
  trace.role("controller", "answers_route", "GET /api/user/thumbnails", USERS);
  trace.role("service", "called_by_controller", "generateThumbnail", USAGE);
  trace.role("service", "called_by_controller", "registerUser", SESSION);
  trace.role("model", "defines_model", "User", "server/models/User.ts");
  trace.role("model", "defines_model", "Thumbnail", "server/models/Thumbnail.ts");
  trace.role(
    "shared",
    "on_every_page",
    "",
    CONTEXT,
    NAVBAR,
    "client/src/components/Footer.tsx",
    "client/src/components/LenisScroll.tsx",
    "client/src/components/ScrollExtras.tsx",
  );
  trace.role("other", "starts_app", "", "client/src/main.tsx", "client/src/App.tsx");
  trace.role(
    "other",
    "component",
    "",
    "client/src/components/AspectRatioSelector.tsx",
    "client/src/components/ColorSchemeSelector.tsx",
    google,
    preview,
    "client/src/components/SectionTitle.tsx",
    "client/src/components/SoftBackdop.tsx",
    "client/src/components/StyleSelector.tsx",
    "client/src/components/TiltImage.tsx",
    "client/src/components/UsageMeter.tsx",
    "client/src/sections/CTASection.tsx",
    "client/src/sections/FAQSection.tsx",
    "client/src/sections/FeaturesSection.tsx",
    hero,
    "client/src/sections/HowItWorksSection.tsx",
    pricing,
    "client/src/sections/ShowcaseSection.tsx",
    "client/src/sections/StatsSection.tsx",
  );
  trace.role("other", "hook", "", useUsage);
  trace.role("other", "sends_requests", "", "client/src/configs/api.ts", download);
  trace.role("other", "schema", "", "server/validation/schemas.ts");
  trace.role("other", "settings", "", "client/eslint.config.js", "client/vite.config.ts");
  trace.role(
    "other",
    "helper",
    "",
    "client/assets/assets.ts",
    "client/src/configs/authRedirect.ts",
    "client/src/data/features.tsx",
    "client/src/data/footer.ts",
    "client/src/data/ideas.ts",
    "client/src/data/infoPages.ts",
    "client/src/data/pricing.ts",
    "client/src/types.ts",
    "server/configs/db.ts",
    "server/configs/env.ts",
    "server/configs/google.ts",
    "server/configs/plans.ts",
    "server/configs/stripe.ts",
  );

  // Nothing imports it: the links are written again in Navbar.tsx.
  trace.role("other", "not_reached", "", "client/src/data/navlinks.ts");

  /* Everything that leads to getDailyUsage, for the example of a change check. */
  trace.use(`${USERS}#getUsage`, `${USAGE}#getDailyUsage`);
  trace.use(`${THUMBS}#generateThumbnail`, `${USAGE}#getDailyUsage`);
  trace.use(userRoutes, `${USERS}#getUsage`);
  trace.use(thumbRoutes, `${THUMBS}#generateThumbnail`);
  trace.use(SERVER, `${userRoutes}#UserRouter`);
  trace.use(SERVER, `${thumbRoutes}#ThumbnailRouter`);

  return trace.facts({
    project: {
      state: "ready",
      reasons: [],
      evidence: [
        { technology: "React", place: spot("client/package.json:18") },
        { technology: "React Router", place: spot("client/package.json:22") },
        { technology: "axios", place: spot("client/package.json:14") },
        { technology: "Express", place: spot("server/package.json:20") },
        { technology: "Mongoose", place: spot("server/package.json:25") },
      ],
      apps: trace.apps,
    },
    forms: [
      {
        page: trace.pages.find(({ path }) => path === "/contact")?.key ?? null,
        name: "Contact",
        place: spot("client/src/pages/Contact.tsx:134"),
      },
    ],
  });
}
