import type { StepNode } from "./values.js";

/** Which calls into packages are steps of a flow, and of which kind. */

const names = (text: string) => new Set(text.trim().split(/\s+/));

/** They check, format or configure. A call to them is never a step of its own. */
const QUIET = names(`
  assert buffer chalk child_process class-validator clsx colors compression cookie cookie-parser
  cors crypto csurf date-fns dayjs debug dotenv dotenv-safe envalid events express express-validator
  helmet http https joi lodash lodash-es luxon moment morgan ms nanoid os passport path perf_hooks
  pino querystring ramda randomstring slugify slug stream string_decoder timers underscore url util
  uuid validator winston yup zod body-parser serve-favicon hpp xss xss-clean express-mongo-sanitize
  method-override response-time sanitize-html http-status-codes http-status swagger-ui-express
  swagger-jsdoc mongoose express-session connect-mongo connect-flash connect-redis
`);

/** Whatever they are asked for, it is middleware: `bodyParser.json()`, `swagger.setup(…)`. */
const MIDDLEWARE = names(`
  body-parser compression connect-flash cookie-parser cors csurf express-mongo-sanitize
  express-session helmet hpp method-override morgan response-time serve-favicon
  swagger-ui-express xss-clean
`);

const OUTSIDE = names(`
  stripe cloudinary nodemailer axios node-fetch got superagent undici openai groq-sdk replicate
  google-auth-library googleapis aws-sdk twilio resend razorpay firebase-admin pusher web-push
  imagekit mailgun-js mailgun.js mailtrap paypal-rest-sdk braintree square cohere-ai langchain
  @sendgrid/mail @anthropic-ai/sdk @getbrevo/brevo sib-api-v3-sdk stream-chat livekit-server-sdk
  svix inngest algoliasearch @mailchimp/mailchimp_marketing @paypal/checkout-server-sdk
`);
const OUTSIDE_SCOPES = [
  "@aws-sdk/",
  "@google/",
  "@google-cloud/",
  "@azure/",
  "@clerk/",
  "@supabase/",
];
const DATABASE = names(
  "@prisma/client pg mysql mysql2 sequelize typeorm knex sqlite3 better-sqlite3",
);

export function kindOf(pkg: string): StepNode["kind"] | null {
  if (QUIET.has(pkg) || pkg === "") return null;
  if (OUTSIDE.has(pkg) || OUTSIDE_SCOPES.some((scope) => pkg.startsWith(scope))) return "outside";
  return DATABASE.has(pkg) ? "database" : "library";
}

/** Calls that are steps even if nothing waits for them. */
export function isDirectStep(pkg: string, name: string): boolean {
  const last = name.slice(name.lastIndexOf(".") + 1);
  switch (pkg) {
    case "bcrypt":
    case "bcryptjs":
    case "argon2":
      return /^(compare|hash|genSalt|verify)(Sync)?$/.test(last);
    case "jsonwebtoken":
      return last === "sign" || last === "verify";
    case "stripe":
      return last === "constructEvent";
    case "fs":
    case "fs/promises":
    case "fs-extra":
      return /^(writeFile|appendFile|unlink|rm|mkdir|rename|copyFile|remove|ensureDir)(Sync)?$/.test(
        last,
      );
    default:
      return false;
  }
}

/** They make the object that is used later, and ask nobody: `nodemailer.createTransport()`. */
export const makesClient = (name: string) =>
  /^(create(Transport|Transporter|Client|Connection|Pool|App|Instance)|initialize\w*|config(ure|uration)?|get(Auth|Storage|Messaging|App|GenerativeModel)|v[1-9]|from\w*Credentials|fromEnv)$/.test(
    name,
  );

/** Reading files is not a step, and neither is asking whether they are there. */
export const isQuietCall = (pkg: string, name: string) =>
  (pkg === "fs" || pkg === "fs/promises" || pkg === "fs-extra") && !isDirectStep(pkg, name);

/** Middleware that prepares a request. It is general setup, wherever it is registered. */
export const isSetup = (pkg: string) =>
  QUIET.has(pkg) && pkg !== "passport"
    ? true
    : /^(express-fileupload|express-formidable|multer-s3|connect-(mongo|redis|flash|busboy|timeout|livereload|history-api-fallback|slashes|session|pg|sqlite|sequelize|memcached|multiparty|assets|static|gzip|cors))/.test(
        pkg,
      );

export const makesMiddleware = (pkg: string) => MIDDLEWARE.has(pkg);

const READS =
  /^(find|findOne|findById|countDocuments|estimatedDocumentCount|count|distinct|aggregate|exists)$/;
const WRITES =
  /^(create|insertMany|insertOne|bulkWrite|updateOne|updateMany|replaceOne|deleteOne|deleteMany|findOneAndUpdate|findByIdAndUpdate|findOneAndDelete|findByIdAndDelete|findByIdAndRemove|findOneAndRemove|findOneAndReplace)$/;

/** Functions of a Mongoose model that ask the database. */
export const isModelWork = (name: string) => READS.test(name) || WRITES.test(name);
