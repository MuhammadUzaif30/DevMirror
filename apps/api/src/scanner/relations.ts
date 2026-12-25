import { isPackageName } from "./modules.js";
import {
  HTTP_METHODS,
  type HttpMethod,
  OUTCOMES,
  type Outcome,
  type OutcomeCounts,
  isRoutePath,
} from "./references.js";
import type { ScanLimits } from "./limits.js";
import type { ScannedFile } from "./scan.js";
import { mayHaveSymbols } from "./symbols.js";

/**
 * How the files and symbols of one run belong together (ADR 0006): the edges of
 * the graph, with what each is based on. The scanner sends them after all files
 * and symbols, by position; LinkCollector is the worker's side and accepts
 * nothing that does not fit the files and symbols it has already accepted.
 */
export const RELATION_TYPES = [
  "IMPORTS",
  "RE_EXPORTS",
  "CALLS",
  "EXTENDS",
  "IMPLEMENTS",
  /** From the function that answers to the route. */
  "HANDLES",
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const CONFIDENCES = [
  /** The name leads to exactly one declaration. */
  "detected",
  /** A rule was needed: a convention, an inherited member, an unbuilt package. */
  "inferred",
  /** Several candidates, stored as one group. */
  "uncertain",
] as const;
export type Confidence = (typeof CONFIDENCES)[number];

const IMPORT_METHODS = [
  "relative",
  "tsconfig_paths",
  "base_url",
  "workspace",
  /** A workspace package whose entry points to output that is not in the repository. */
  "workspace_source",
  "package",
  "builtin",
] as const;
const NAME_METHODS = [
  /** Declared in the same file. */
  "local",
  "imported",
  /** Imported, and passed on by at least one other file. */
  "reexport",
  /** `store.save()`, `Service.create()` */
  "member",
  "this",
  "super",
  /** `new Service().run()`, also through a constant. */
  "instance",
  /** Found in a class further up. */
  "inherited",
  "package",
  "builtin",
] as const;
const ROUTE_METHODS = ["express_route", "next_file"] as const;

export const RELATION_METHODS = [
  ...new Set([...IMPORT_METHODS, ...NAME_METHODS, ...ROUTE_METHODS]),
] as const;
export type RelationMethod = (typeof RELATION_METHODS)[number];

/** Never "detected": each of them is a rule. */
const RULES: ReadonlySet<RelationMethod> = new Set([
  "workspace_source",
  "instance",
  "inherited",
  "next_file",
]);

export const TARGET_KINDS = ["file", "symbol", "package", "route"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

/** What each type may be based on and lead to. */
const ALLOWED: Readonly<
  Record<RelationType, { methods: ReadonlySet<string>; targets: ReadonlySet<TargetKind> }>
> = {
  IMPORTS: { methods: new Set(IMPORT_METHODS), targets: new Set(["file", "package"]) },
  RE_EXPORTS: { methods: new Set(IMPORT_METHODS), targets: new Set(["file", "package"]) },
  CALLS: { methods: new Set(NAME_METHODS), targets: new Set(["file", "symbol", "package"]) },
  EXTENDS: { methods: new Set(NAME_METHODS), targets: new Set(["symbol", "package"]) },
  IMPLEMENTS: { methods: new Set(NAME_METHODS), targets: new Set(["symbol", "package"]) },
  HANDLES: { methods: new Set(ROUTE_METHODS), targets: new Set(["route"]) },
};

export const MAX_CANDIDATES = 5;
/**
 * The part of the answer that packages, routes and relations may take together,
 * and the most that one row takes: a route without its path.
 */
export const MAX_LINK_BYTES = 13_500_000;
export const RELATION_BYTES = 64;
export const ROUTE_BYTES = 40;

/** All numbers are positions: of files in the answer, of symbols in their file. */
export interface RelationFact {
  type: RelationType;
  file: number;
  symbol: number | null;
  /** Position of the file, package or route; of the symbol's file for a symbol. */
  target: { kind: TargetKind; index: number; symbol: number | null };
  method: RelationMethod;
  confidence: Confidence;
  /** Shared by the candidates of one uncertain relation. */
  group: number | null;
  /** Only used as a type: no such import exists when the program runs. */
  typeOnly: boolean;
  /**
   * The first occurrence, in the source file; for HANDLES in the route's file.
   */
  startLine: number;
  endLine: number;
  count: number;
}

export const FRAMEWORKS = ["express", "next"] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export interface RouteRecord {
  framework: Framework;
  method: HttpMethod;
  path: string;
  /** False: the router is mounted at a place that is not known. */
  complete: boolean;
  file: number;
  startLine: number;
  endLine: number;
}

/** What became of the references of one file that was parsed. */
export const REFERENCE_STATUSES = [
  "resolved",
  /** A limit of the file or of the run was reached; the rest is only counted. */
  "limit_reached",
  /** The time for resolving the run was over; the rest is only counted. */
  "timed_out",
] as const;
export type ReferenceStatus = (typeof REFERENCE_STATUSES)[number];

export interface FileOutcome {
  status: ReferenceStatus;
  /** References without a relation, by reason. */
  counts: OutcomeCounts;
}

export interface Links {
  packages: string[];
  routes: RouteRecord[];
  relations: RelationFact[];
  /** One for each file, null for one that was not parsed. */
  outcomes: (FileOutcome | null)[];
}

export const LINK_KINDS = ["packages", "routes", "relations", "outcomes"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export type LinkTotals = Record<"packages" | "routes" | "relations", number>;

type Row = readonly unknown[];

export function encodeRelation(relation: RelationFact): Row {
  const { target } = relation;
  return [
    RELATION_TYPES.indexOf(relation.type),
    relation.file,
    relation.symbol,
    TARGET_KINDS.indexOf(target.kind),
    target.index,
    target.symbol,
    RELATION_METHODS.indexOf(relation.method),
    CONFIDENCES.indexOf(relation.confidence),
    relation.group,
    relation.typeOnly ? 1 : 0,
    relation.startLine,
    relation.endLine,
    relation.count,
  ];
}

export function encodeRoute(route: RouteRecord): Row {
  return [
    FRAMEWORKS.indexOf(route.framework),
    HTTP_METHODS.indexOf(route.method),
    route.path,
    route.complete,
    route.file,
    route.startLine,
    route.endLine,
  ];
}

const isIndex = (value: unknown, end: number): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < end;

const isLines = (start: unknown, end: unknown, lines: number) =>
  isIndex(start, lines + 1) && isIndex(end, lines + 1) && start >= 1 && end >= start;

/** What makes two relations the same one; the lines are only its evidence. */
const identity = (row: Row) => row.slice(0, 10).join(" ");

/**
 * Takes the rows of all links in their fixed order: packages, routes, relations,
 * outcomes. Every method returns false for the first thing that cannot be true.
 */
export class LinkCollector {
  readonly #limits: ScanLimits;
  readonly #files: readonly ScannedFile[];
  readonly #packages = new Set<string>();
  readonly #routes: RouteRecord[] = [];
  readonly #relations: RelationFact[] = [];
  readonly #outcomes: (FileOutcome | null)[];
  readonly #seen = new Set<string>();
  /** Relations and routes of each file, which share one limit. */
  readonly #perFile: Uint32Array;
  /** The candidates of the last group, which arrive one after the other. */
  #group: RelationFact[] = [];
  #groups = 0;
  #stage = 0;

  constructor(files: readonly ScannedFile[], limits: ScanLimits) {
    this.#files = files;
    this.#limits = limits;
    this.#outcomes = files.map(() => null);
    this.#perFile = new Uint32Array(files.length);
  }

  add(kind: unknown, rows: unknown): boolean {
    const stage = LINK_KINDS.indexOf(kind as LinkKind);

    if (stage < this.#stage || !Array.isArray(rows) || rows.length === 0) {
      return false;
    }

    this.#stage = stage;
    return rows.every((row: unknown) => {
      switch (kind as LinkKind) {
        case "packages":
          return this.#package(row);
        case "routes":
          return Array.isArray(row) && this.#route(row);
        case "relations":
          return Array.isArray(row) && this.#relation(row);
        case "outcomes":
          return Array.isArray(row) && this.#outcome(row);
      }
    });
  }

  /** The links, if they are complete and as many as the scanner says. */
  finish(totals: LinkTotals): Links | undefined {
    const complete =
      this.#group.length !== 1 &&
      totals.packages === this.#packages.size &&
      totals.routes === this.#routes.length &&
      totals.relations === this.#relations.length &&
      this.#files.every(
        (file, index) => isParsed(file) === ((this.#outcomes[index] ?? null) !== null),
      );

    return complete
      ? {
          packages: [...this.#packages],
          routes: this.#routes,
          relations: this.#relations,
          outcomes: this.#outcomes,
        }
      : undefined;
  }

  #package(name: unknown): boolean {
    if (
      typeof name !== "string" ||
      !isPackageName(name) ||
      this.#packages.has(name) ||
      this.#packages.size >= this.#limits.maxRelations
    ) {
      return false;
    }

    this.#packages.add(name);
    return true;
  }

  /** Counts one more row of a file against both limits. */
  #fits(file: number): boolean {
    this.#perFile[file] = (this.#perFile[file] as number) + 1;
    return (
      (this.#perFile[file] as number) <= this.#limits.maxRelationsPerFile &&
      this.#routes.length + this.#relations.length < this.#limits.maxRelations
    );
  }

  #route(row: Row): boolean {
    const [framework, method, path, complete, file, startLine, endLine] = row;
    const owner = isIndex(file, this.#files.length) ? this.#files[file] : undefined;

    if (
      row.length !== 7 ||
      !isIndex(framework, FRAMEWORKS.length) ||
      !isIndex(method, HTTP_METHODS.length) ||
      typeof path !== "string" ||
      !isRoutePath(path) ||
      typeof complete !== "boolean" ||
      !owner ||
      !isParsed(owner) ||
      !isLines(startLine, endLine, owner.lines) ||
      !this.#fits(file as number)
    ) {
      return false;
    }

    this.#routes.push({
      framework: FRAMEWORKS[framework] as Framework,
      method: HTTP_METHODS[method] as HttpMethod,
      path,
      complete,
      file: file as number,
      startLine: startLine as number,
      endLine: endLine as number,
    });
    return true;
  }

  #relation(row: Row): boolean {
    const [type, file, symbol, kind, index, member, method, confidence, group, typeOnly] = row;
    const [startLine, endLine, count] = row.slice(10);
    const source = isIndex(file, this.#files.length) ? this.#files[file] : undefined;

    if (
      row.length !== 13 ||
      !isIndex(type, RELATION_TYPES.length) ||
      !isIndex(kind, TARGET_KINDS.length) ||
      !isIndex(method, RELATION_METHODS.length) ||
      !isIndex(confidence, CONFIDENCES.length) ||
      !source ||
      !isParsed(source) ||
      !(symbol === null || isIndex(symbol, source.symbols.length)) ||
      !(typeOnly === 0 || typeOnly === 1)
    ) {
      return false;
    }

    const relation: RelationFact = {
      type: RELATION_TYPES[type] as RelationType,
      file: file as number,
      symbol,
      target: {
        kind: TARGET_KINDS[kind] as TargetKind,
        index: index as number,
        symbol: member as number | null,
      },
      method: RELATION_METHODS[method] as RelationMethod,
      confidence: CONFIDENCES[confidence] as Confidence,
      group: group as number | null,
      typeOnly: typeOnly === 1,
      startLine: startLine as number,
      endLine: endLine as number,
      count: count as number,
    };
    const evidence = this.#evidence(relation, source);
    const key = identity(row);

    if (
      !this.#isPossible(relation) ||
      !evidence ||
      !isLines(startLine, endLine, evidence.lines) ||
      // Every occurrence takes at least one byte.
      !isIndex(count, evidence.size + 1) ||
      count < 1 ||
      this.#seen.has(key) ||
      !this.#fits(relation.file) ||
      !this.#inGroup(relation)
    ) {
      return false;
    }

    this.#seen.add(key);
    this.#relations.push(relation);
    return true;
  }

  /** The file whose lines are named, if the target exists. */
  #evidence({ target }: RelationFact, source: ScannedFile): ScannedFile | undefined {
    if (target.kind === "symbol") {
      const file = isIndex(target.index, this.#files.length)
        ? this.#files[target.index]
        : undefined;
      return file && isIndex(target.symbol, file.symbols.length) ? source : undefined;
    }

    if (target.symbol !== null) {
      return undefined;
    }

    if (target.kind === "route") {
      return isIndex(target.index, this.#routes.length)
        ? this.#files[(this.#routes[target.index] as RouteRecord).file]
        : undefined;
    }

    const end = target.kind === "file" ? this.#files.length : this.#packages.size;
    return isIndex(target.index, end) ? source : undefined;
  }

  /** Whether type, method, confidence and target go together. */
  #isPossible({ type, symbol, target, method, confidence, typeOnly }: RelationFact): boolean {
    const isImport = type === "IMPORTS" || type === "RE_EXPORTS";
    const allowed = ALLOWED[type];
    return (
      allowed.methods.has(method) &&
      allowed.targets.has(target.kind) &&
      (method === "package" || method === "builtin") === (target.kind === "package") &&
      !(RULES.has(method) && confidence === "detected") &&
      !(isImport && symbol !== null) &&
      !(typeOnly && !isImport) &&
      !((type === "EXTENDS" || type === "IMPLEMENTS") && symbol === null)
    );
  }

  /** Uncertain relations come in groups of 2 to 5 that differ in one end only. */
  #inGroup(relation: RelationFact): boolean {
    const { group } = relation;
    const first = this.#group[0];

    if ((relation.confidence === "uncertain") !== (group !== null)) {
      return false;
    }

    if (first && group === first.group) {
      this.#group.push(relation);
      const same = (one: RelationFact, other: RelationFact) =>
        one.type === other.type &&
        one.startLine === other.startLine &&
        one.endLine === other.endLine &&
        one.count === other.count &&
        (one.type === "HANDLES"
          ? one.target.index === other.target.index
          : one.file === other.file && one.symbol === other.symbol);
      const candidate = ({ type, file, symbol, target }: RelationFact) =>
        type === "HANDLES"
          ? `${file} ${symbol}`
          : `${target.kind} ${target.index} ${target.symbol}`;
      return (
        this.#group.length <= MAX_CANDIDATES &&
        same(first, relation) &&
        new Set(this.#group.map(candidate)).size === this.#group.length
      );
    }

    // The one before is over: alone it would not be a choice.
    if (this.#group.length === 1 || (group !== null && group !== this.#groups)) {
      return false;
    }

    this.#group = group === null ? [] : [relation];
    this.#groups += group === null ? 0 : 1;
    return true;
  }

  #outcome(row: Row): boolean {
    const [index, status, counts] = row;
    const file = isIndex(index, this.#files.length) ? this.#files[index] : undefined;

    if (
      row.length !== 3 ||
      !file ||
      !isParsed(file) ||
      this.#outcomes[index as number] !== null ||
      !isIndex(status, REFERENCE_STATUSES.length) ||
      typeof counts !== "object" ||
      counts === null ||
      Array.isArray(counts) ||
      !Object.entries(counts).every(
        ([reason, times]) =>
          OUTCOMES.includes(reason as Outcome) && isIndex(times, file.size + 1) && times >= 1,
      )
    ) {
      return false;
    }

    this.#outcomes[index as number] = {
      status: REFERENCE_STATUSES[status] as ReferenceStatus,
      counts: counts as OutcomeCounts,
    };
    return true;
  }
}

/** Whether a file has references: exactly those that may have symbols. */
export const isParsed = (file: ScannedFile) => file.parse !== null && mayHaveSymbols(file.parse);
