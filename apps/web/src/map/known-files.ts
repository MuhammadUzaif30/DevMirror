import { folderOf, nameOf } from "./model";

/**
 * What files with a usual name are for. It is known from the name only, and the page says
 * so. The first that fits counts.
 */
const KNOWN: readonly (readonly [RegExp, string])[] = [
  [/^\.github\/workflows\/.+\.ya?ml$/, "Steps that GitHub runs by itself when something changes."],
  [/^package\.json$/, "Names the packages that this code needs, and the commands to run it."],
  [
    /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/,
    "Keeps the exact version of every package. A tool writes it, not a person.",
  ],
  [/^vercel\.json$/, "Settings for Vercel, a service that puts websites online."],
  [/^netlify\.toml$/, "Settings for Netlify, a service that puts websites online."],
  [/^render\.ya?ml$/, "Settings for Render, a service that puts apps online."],
  [/^procfile$/, "Says which command starts the app on a server."],
  [
    /^vite\.config\.\w+$/,
    "Settings for Vite, which runs the app while you work on it and builds it for release.",
  ],
  [/^next\.config\.\w+$/, "Settings for Next.js, which runs and builds the app."],
  [/^webpack\.config\.\w+$/, "Settings for webpack, which packs the code for the browser."],
  [/^tailwind\.config\.\w+$/, "Settings for Tailwind, which makes the styles."],
  [/^postcss\.config\.\w+$/, "Settings for PostCSS, which prepares the styles."],
  [
    /^(?:eslint\.config\.\w+|\.eslintrc(?:\.\w+)?)$/,
    "Settings for ESLint, which points out likely mistakes in the code.",
  ],
  [
    /^(?:prettier\.config\.\w+|\.prettierrc(?:\.\w+)?)$/,
    "Settings for Prettier, which keeps the code neatly laid out.",
  ],
  [
    /^(?:babel\.config\.\w+|\.babelrc(?:\.\w+)?)$/,
    "Settings for Babel, which translates the code.",
  ],
  [/^(?:ts|js)config(?:\..+)?\.json$/, "Settings for how the code is read and checked."],
  [
    /^(?:jest|vitest|playwright|cypress)\.config\.\w+$/,
    "Settings for the tool that runs the tests.",
  ],
  [/^\.gitignore$/, "Lists what Git leaves out of the repository."],
  [/^\.dockerignore$/, "Lists what stays out of the container."],
  [/^\.gitattributes$/, "Tells Git how to treat some files."],
  [/^\.env\.(?:example|sample|template)$/, "Lists the settings that the app needs to run."],
  [/^\.env(?:\..+)?$/, "Settings for the app. They are often secret."],
  [/^dockerfile(?:\..+)?$/, "Steps to pack the app into a container."],
  [/^(?:docker-)?compose(?:\..+)?\.ya?ml$/, "Says which containers run together."],
  [/^readme(?:\.\w+)?$/, "Explains the project to people."],
  [/^licen[cs]e(?:\.\w+)?$/, "Says what others may do with this code."],
  [/^changelog(?:\.\w+)?$/, "Lists what changed from version to version."],
  [/^contributing(?:\.\w+)?$/, "Explains how to help with the project."],
  [/^index\.html$/, "The page that a browser loads first."],
  [/\.(?:test|spec)\.\w+$/, "A test: code that checks other code."],
  [/\.d\.[cm]?ts$/, "Describes types only. Nothing in it runs."],
  [/\.(?:css|scss|sass|less)$/, "Styles: how things look."],
  [/\.(?:md|mdx)$/, "Text for people to read."],
  [/\.sql$/, "Commands for a database."],
  [/\.html?$/, "A page for the browser."],
  [/\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/, "A picture."],
];

export function knownFile(path: string): string | undefined {
  const name = nameOf(path).toLowerCase();
  const whole = `${folderOf(path)}/${name}`;
  return KNOWN.find(([pattern]) => pattern.test(name) || pattern.test(whole))?.[1];
}
