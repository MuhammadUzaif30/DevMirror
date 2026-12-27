import type { ProjectOverview } from "@devmirror/shared";
import { sitesOf } from "./model";

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The front page first, and last what is shown for every other address. */
const rank = (path: string) => (path === "/" ? 0 : path === "*" ? 2 : 1);

/**
 * The same project always in the same order, so that nothing on the page depends on how the API
 * lists it: the contract promises no order.
 */
export function inOrder(overview: ProjectOverview): ProjectOverview {
  const sites = sitesOf(overview).map(({ id }) => id);
  const site = (id: string) => (sites.includes(id) ? sites.indexOf(id) : sites.length);
  const flows = [...overview.flows].sort((a, b) => byText(a.title, b.title) || byText(a.id, b.id));
  const at = new Map(flows.map(({ id }, index) => [id, index]));
  return {
    ...overview,
    apps: [...overview.apps].sort((a, b) => site(a.id) - site(b.id) || byText(a.folder, b.folder)),
    pages: overview.pages
      .map((page) => ({
        ...page,
        flowIds: [...page.flowIds].sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0)),
      }))
      .sort(
        (a, b) =>
          site(a.appId) - site(b.appId) ||
          rank(a.path) - rank(b.path) ||
          byText(a.path, b.path) ||
          byText(a.name, b.name) ||
          byText(a.id, b.id),
      ),
    shared: [...overview.shared].sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id)),
    routes: [...overview.routes].sort(
      (a, b) => byText(a.path, b.path) || byText(a.method, b.method) || byText(a.id, b.id),
    ),
    models: [...overview.models].sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id)),
    flows,
    roles: [...overview.roles].sort((a, b) => byText(a.path, b.path) || byText(a.role, b.role)),
  };
}
