import { createHash } from "node:crypto";
import type { PersonalizationResponse } from "@devmirror/shared";
import { codeOfFlow, presentChange } from "../../src/flows/change.js";
import {
  type FileIds,
  presentFlow,
  presentLooseEnds,
  presentOverview,
  START_RULE,
  startHere,
} from "../../src/flows/present.js";
import type { FlowFacts } from "../../src/scanner/facts.js";
import { medislot, MEDISLOT_COMMIT } from "./medislot.js";
import { apexGym, APEX_GYM_COMMIT, aurelia, AURELIA_COMMIT, empty, large } from "./states.js";
import { thumbify, THUMBIFY_COMMIT } from "./thumbify.js";

/** Builds the files in docs/contract from the hand-traced facts. */

const uuid = (text: string) => {
  const hex = createHash("sha256").update(text).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

function present(name: string, commitSha: string, facts: FlowFacts) {
  const identity = { analysisId: uuid(`analysis ${name}`), commitSha };
  const fileId: FileIds = (path) => uuid(`${name} ${path}`);
  const routes = new Map(facts.routes.map((route) => [route.key, route]));
  const models = new Map(facts.models.map((model) => [model.name, model.place]));
  return {
    identity,
    fileId,
    overview: presentOverview(identity, facts, fileId),
    flows: Object.fromEntries(
      facts.flows.map((flow) => [flow.key, presentFlow(identity, { ...facts, flow }, fileId)]),
    ),
    looseEnds: {
      ...identity,
      looseEnds: presentLooseEnds(facts, fileId),
      note: null,
    },
    startHere: { ...identity, files: startHere(facts, fileId), rule: START_RULE },
    change: (path: string, symbol: string | null) =>
      presentChange(
        identity,
        { path, symbol },
        { ...facts, flows: facts.flows.map((flow) => codeOfFlow(flow, routes, models)) },
        fileId,
      ),
  };
}

const personalization: PersonalizationResponse = {
  repositoryId: uuid("repository thumbify"),
  version: 3,
  items: [
    {
      path: "server/controllers/AuthControllers.ts",
      role: "controller",
      position: { x: 420, y: 180 },
      size: { width: 260, height: 120 },
      color: "blue",
      hidden: false,
      note: "Login and sign-up live here.",
      missing: false,
    },
    {
      path: "server/services/mail.ts",
      role: "service",
      position: null,
      size: null,
      color: null,
      hidden: true,
      note: "Removed in the last version. The note is kept.",
      missing: true,
    },
  ],
};

export function samples(): Record<string, unknown> {
  const a = present("thumbify", THUMBIFY_COMMIT, thumbify());
  const b = present("medislot", MEDISLOT_COMMIT, medislot());
  const gym = present("apex-gym", APEX_GYM_COMMIT, apexGym());
  const next = present("aurelia-estates", AURELIA_COMMIT, aurelia());
  const none = present("empty", "0".repeat(40), empty());
  const big = present("large", THUMBIFY_COMMIT, large(thumbify()));

  return {
    "thumbify.sample.json": {
      overview: a.overview,
      flows: a.flows,
      looseEnds: a.looseEnds,
      startHere: a.startHere,
      changeCheck: a.change("server/services/usage.ts", "getDailyUsage"),
      personalization,
    },
    "medislot.sample.json": {
      overview: b.overview,
      flows: b.flows,
      looseEnds: b.looseEnds,
      startHere: b.startHere,
      changeCheck: b.change("backend/src/services/appointments.js", "closeAppointment"),
    },
    "states.sample.json": {
      gap: { flow: a.flows[pathUnknown(a.flows)] },
      unsupportedBackend: {
        overview: gym.overview,
        flows: gym.flows,
        looseEnds: gym.looseEnds,
        startHere: gym.startHere,
      },
      unsupported: {
        overview: next.overview,
        looseEnds: next.looseEnds,
        startHere: next.startHere,
      },
      large: { overview: big.overview },
      empty: {
        overview: none.overview,
        looseEnds: none.looseEnds,
        startHere: none.startHere,
        personalization: { repositoryId: uuid("repository empty"), version: 0, items: [] },
      },
      notAnalysedYet: {
        error: {
          code: "FLOWS_NOT_SUPPORTED",
          message: "This analysis is older than the flow view. Analyse the repository again.",
        },
      },
    },
  };
}

/** The request whose address is only known when the app runs. */
const pathUnknown = (flows: ReturnType<typeof present>["flows"]) =>
  Object.keys(flows).find((key) => flows[key]?.targets[0]?.gap?.code === "path_unknown") ?? "";
