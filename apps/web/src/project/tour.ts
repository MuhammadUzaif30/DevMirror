import { listed } from "./explain";
import { type Focus, type Item, type ProjectMap, focusOn, focusOnLand } from "./model";
import type { ProjectData, Purpose } from "./source";

/** One stop of the tour. */
export interface Stop {
  /** "A page", for somebody who does not know the word behind it. */
  kind: string;
  name: string;
  path: string;
  /** What it is for. */
  text: string;
  isByAi: boolean;
  isNamedByAi: boolean;
  /** Why it comes now. */
  why: string;
  lit: Focus;
  /** Null: a file without a shape. Then the whole map is shown. */
  item: Item | null;
}

export interface Tour {
  stops: readonly Stop[];
  /** What to look at afterwards. */
  next: { item: Item; text: string } | null;
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const shared = (one: Item, ...others: readonly Item[]) =>
  [...one.threads].filter((thread) => others.every(({ threads }) => threads.has(thread))).length;

/** The one that scores most. The first of equal ones. */
function most(items: readonly Item[], score: (item: Item) => number): Item | undefined {
  let best: Item | undefined;
  for (const item of items) {
    if (score(item) > (best ? score(best) : 0)) best = item;
  }
  return best;
}

/**
 * The way of a request through the selected website: where its pages are listed, its busiest
 * page, where the server starts, what answers that page, and the data behind it. Files to read
 * first that the API names come first, if they belong to this website.
 */
export function tourOf({ overview, startHere, purposes }: ProjectData, map: ProjectMap): Tour {
  const site = overview.apps.find(({ id }) => id === map.site);
  const server = overview.apps.find(({ kind, supported }) => kind === "backend" && supported);
  const files = startHere?.files ?? [];
  const byApi = new Set(files.map(({ path }) => path));
  const land = (key: Parameters<typeof map.byLand.get>[0]) => map.byLand.get(key) ?? [];
  // One website needs no name of its own.
  const siteName =
    (site && map.siteNames.size > 1 ? map.siteNames.get(site.id) : undefined) ?? "website";
  const inFolder = (folder: string, path: string) => folder === "" || path.startsWith(`${folder}/`);
  const purposeOf = (path: string): Purpose | undefined =>
    purposes.find((one) => one.path === path && one.role === "other");
  const stops: Stop[] = [];

  const add = (item: Item | undefined, kind: string, fallback: string, why: string) => {
    if (!item) return;
    stops.push({
      kind,
      name: item.name,
      path: item.path,
      text: item.purpose?.text ?? fallback,
      isByAi: item.purpose?.writtenBy === "ai",
      isNamedByAi: item.isNamedByAi,
      why,
      lit: focusOn(map, item.key),
      item,
    });
  };
  const addFile = (
    path: string | undefined,
    { kind, fallback, why, lit }: { kind: string; fallback: string; why: string; lit: Focus },
  ) => {
    if (path === undefined || lit.items.size === 0) return;
    const purpose = purposeOf(path);
    stops.push({
      kind,
      name: fileName(path),
      path,
      text: purpose?.text ?? fallback,
      isByAi: purpose?.writtenBy === "ai",
      isNamedByAi: false,
      why,
      lit,
      item: null,
    });
  };

  const own = (folder: string) =>
    files.find(({ path, role }) => role === "other" && inFolder(folder, path))?.path;
  if (site) {
    const { folder, entry } = site;
    const started = overview.roles.find(
      ({ path, detail }) =>
        detail === "start of the app" && inFolder(folder, path) && path !== entry?.path,
    );
    addFile(own(folder) ?? started?.path ?? entry?.path, {
      kind: `The start of the ${siteName}`,
      fallback: "The website starts here.",
      why: "The pages that light up are all that people can open here. They show best what the website is for.",
      lit: focusOnLand(map, "pages"),
    });
  }

  const busy = (item: Item) => item.threads.size * 2 + (byApi.has(item.path) ? 1 : 0);
  const page = most(land("pages"), busy);
  add(
    page,
    "A page",
    "People see it in the browser.",
    "No other page of this website asks the server for more. If you understand this one, you understand how the rest works.",
  );
  if (server) {
    addFile(own(server.folder) ?? server.entry?.path, {
      kind: "The start of the server",
      fallback: "The server starts here.",
      why: page
        ? `Everything that ${page.name} asks for arrives here first. From here it goes on to one of the routes that light up.`
        : "Every request arrives here first, and goes on to one of the routes that light up.",
      lit: focusOnLand(map, "api"),
    });
  }

  // Nobody could read the server: the tour goes as far as the request can be followed.
  if (map.isAsked) {
    const asked = most(land("api"), (item) =>
      page ? shared(item, page) * 100 + item.threads.size : item.threads.size,
    );
    add(
      asked,
      "An address: this is what a page asks for",
      asked ? `It is ${asked.detail}. A page sends its request there.` : "",
      page && asked && shared(asked, page) > 0
        ? `${page.name} asks for it. Each address stands for one thing that the server can do.`
        : "No other address is asked for more often.",
    );
    const { closed } = map;
    add(
      land("server")[0],
      "The server: here the known part ends",
      closed?.isHere
        ? "It answers the requests, checks who may do what, and keeps the data."
        : "It answers the requests, but its code is not in this repository.",
      closed?.isHere
        ? `Every line arrives here. ${closed.why}, so the tour cannot go inside.`
        : "Every line arrives here. What happens then is not known.",
    );
  }

  const controller = most(land("controllers"), (item) =>
    page ? shared(item, page) * 2 + (byApi.has(item.path) ? 1 : 0) : busy(item),
  );
  const answered = !page
    ? []
    : map.links.flatMap(({ from, to, uses: threads }) => {
        const route = map.items.get(from);
        const isAsked = [...threads].some((thread) => page.threads.has(thread));
        return to === controller?.key && route?.land === "api" && isAsked ? [route.name] : [];
      });
  add(
    controller,
    "A controller: it decides what happens",
    "It answers requests.",
    page && answered.length > 0
      ? `It answers what ${page.name} asks for: ${listed(answered.slice(0, 4))}.`
      : "No other controller takes part in more requests.",
  );

  const model = most(land("models"), (item) =>
    page && controller
      ? shared(item, page, controller) * 100 + item.threads.size
      : item.threads.size,
  );
  add(
    model,
    "A model: the data that is kept",
    "It describes data that is kept in the database.",
    page && controller && model && shared(model, page, controller) > 0
      ? `This is where the request ends. ${page.name} and ${controller.name} both work with this data.`
      : "No other data is used by more requests.",
  );

  const loose = [...map.items.values()].find(({ looseEnds }) => looseEnds.length > 0);
  const service = most(land("services"), (item) =>
    // The one that is there for this request, not one that all requests use.
    page && controller && model
      ? shared(item, page, controller, model) / item.threads.size
      : item.threads.size,
  );
  const second = most(
    land("pages").filter((item) => item !== page),
    busy,
  );
  const next = loose
    ? { item: loose, text: `Look at ${loose.name} next. ${loose.looseEnds[0]?.sentence ?? ""}` }
    : service
      ? {
          item: service,
          text: `Look at ${service.name} next. It does the work between the controller and the data that you have just seen.`,
        }
      : second
        ? { item: second, text: `Look at ${second.name} next, and follow its lines yourself.` }
        : null;
  return { stops, next };
}
