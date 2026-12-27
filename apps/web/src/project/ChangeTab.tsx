import { type CSSProperties, useEffect, useId, useMemo, useState } from "react";
import { displayText } from "../analysis-text";
import { navigate } from "../navigation";
import { changeAddress, changeSearch } from "./address";
import { ByAi } from "./explanation";
import { actionWords, placeId } from "./flow-choices";
import { keyOf, labelPlace, nameOf, ringsOf } from "./rings";
import type { AffectedCode, ChangeCheckResponse, CodeRole } from "./flows";
import { Icon } from "./icons";
import { type Item, LANDS, LAND_TEXT, type ProjectMap, fileName } from "./model";
import { HEX, type OwnColor } from "./personal";
import { Popover } from "./parts";
import type { ProjectData, ProjectSource } from "./source";

const ROLES: Partial<Record<CodeRole, { name: string; color: OwnColor }>> = {
  page: { name: "Page", color: "blue" },
  api_route: { name: "API", color: "purple" },
  controller: { name: "Controller", color: "pink" },
  service: { name: "Service", color: "green" },
  model: { name: "Model", color: "yellow" },
  shared: { name: "Shared", color: "gray" },
};
const roleOf = (role: CodeRole) => ROLES[role] ?? { name: "Other file", color: "gray" as const };

interface Target {
  path: string;
  symbol: string | undefined;
}

type Answer = { kind: "ok"; check: ChangeCheckResponse } | { kind: "none" } | { kind: "failed" };

const goTo = (target: Partial<Target>) =>
  navigate(window.location.pathname + changeSearch({ path: target.path, symbol: target.symbol }));

/** "If I change this, what should I check?" */
export function ChangeTab({
  source,
  data,
  map,
  search,
  isWide,
  onFlow,
  onOverview,
}: {
  source: ProjectSource;
  data: ProjectData;
  map: ProjectMap;
  search: string;
  isWide: boolean;
  onFlow: (flow: string) => void;
  onOverview: (item: Item) => void;
}) {
  const { path, symbol } = useMemo(() => changeAddress(search), [search]);
  const [answer, setAnswer] = useState<{ of: string; answer: Answer } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // One file can stand for several items: the first one says what it is.
  const files = useMemo(() => {
    const found = new Map<string, Item>();
    for (const land of LANDS) {
      for (const item of map.byLand.get(land) ?? []) {
        if (item.fileId !== null && item.path !== "" && !found.has(item.path)) {
          found.set(item.path, item);
        }
      }
    }
    return found;
  }, [map]);
  const item = path === undefined ? undefined : files.get(path);
  const fileId = item?.fileId;
  const own = `${attempt} ${path} ${symbol}`;

  useEffect(() => {
    if (fileId == null) return;
    let isOld = false;
    source.changeCheck(fileId, symbol ?? null).then(
      (check) => {
        if (isOld) return;
        setAnswer({ of: own, answer: check ? { kind: "ok", check } : { kind: "none" } });
      },
      () => {
        if (!isOld) setAnswer({ of: own, answer: { kind: "failed" } });
      },
    );
    return () => {
      isOld = true;
    };
  }, [source, fileId, symbol, own]);

  const loaded = answer?.of === own ? answer.answer : undefined;
  const functions = [...(item?.functions.keys() ?? [])].sort();

  return (
    <div className="dc-tab">
      <header className="dc-head">
        <h2>If I change this, what should I check?</h2>
        <div aria-label="What is changed" className="df-choices" role="group">
          <Popover
            className="df-choice"
            label={
              <>
                <span className="df-what">File</span>
                <span className="df-value">
                  {path === undefined ? "Choose" : displayText(item?.name ?? fileName(path))}
                </span>
                <Icon className="size-3.5 opacity-60" name="down" />
              </>
            }
          >
            {(close) => (
              <Search
                files={files}
                onChoose={(target) => {
                  close();
                  goTo(target);
                }}
              />
            )}
          </Popover>
          {item && (
            <Popover
              className="df-choice"
              label={
                <>
                  <span className="df-what">Function</span>
                  <span className="df-value">{displayText(symbol ?? "The whole file")}</span>
                  <Icon className="size-3.5 opacity-60" name="down" />
                </>
              }
            >
              {(close) => (
                <ul className="df-list">
                  {[undefined, ...functions].map((one) => (
                    <li key={one ?? ""}>
                      <button
                        aria-current={one === symbol ? "true" : undefined}
                        className="df-option"
                        onClick={() => {
                          close();
                          goTo({ path: item.path, symbol: one });
                        }}
                        type="button"
                      >
                        <span>{displayText(one ?? "The whole file")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Popover>
          )}
        </div>
      </header>
      {path === undefined ? (
        <div className="dc-empty">
          <p>Choose a file or a function. Then you see what could be affected, nearest first.</p>
          {source.suggested.length > 0 && (
            <p className="flex flex-wrap items-center justify-center gap-2">
              In the sample data:
              {source.suggested.map((one) => (
                <button
                  className="dp-button dp-strong"
                  key={one.path + one.symbol}
                  onClick={() => goTo(one)}
                  type="button"
                >
                  {displayText(one.symbol ?? fileName(one.path))}
                </button>
              ))}
            </p>
          )}
        </div>
      ) : !item ? (
        <p className="dc-empty" role="alert">
          This file does not exist in this version of the project. Choose another one.
        </p>
      ) : loaded === undefined ? (
        <p className="dc-empty text-muted" role="status">
          Looking for what uses it...
        </p>
      ) : loaded.kind === "failed" ? (
        <div className="dc-empty" role="alert">
          <p>This could not be checked.</p>
          <button
            className="dp-button dp-strong"
            onClick={() => setAttempt(attempt + 1)}
            type="button"
          >
            Try again
          </button>
        </div>
      ) : loaded.kind === "none" ? (
        <div className="dc-empty">
          <p className="font-semibold">Not in the sample data.</p>
          <p className="text-muted">
            The samples have a real answer for one function of each project only.
          </p>
          {source.suggested.map((one) => (
            <button
              className="dp-button dp-strong"
              key={one.path + one.symbol}
              onClick={() => goTo(one)}
              type="button"
            >
              Show {displayText(one.symbol ?? fileName(one.path))}
            </button>
          ))}
        </div>
      ) : (
        <Result
          check={loaded.check}
          data={data}
          files={files}
          isWide={isWide}
          key={own}
          onFlow={onFlow}
          onOverview={onOverview}
        />
      )}
    </div>
  );
}

function Search({
  files,
  onChoose,
}: {
  files: ReadonlyMap<string, Item>;
  onChoose: (target: Target) => void;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const all = [...files.values()].flatMap((item) => {
    const isFound = `${item.name} ${item.path}`.toLowerCase().includes(wanted);
    // Functions only when somebody looks for one: all of them would be too many.
    const functions =
      wanted === ""
        ? []
        : [...item.functions.keys()].filter((name) => name.toLowerCase().includes(wanted));
    return isFound || functions.length > 0 ? [{ item, isFound, functions }] : [];
  });
  return (
    <div className="df-list">
      <input
        aria-label="Search files and functions"
        autoFocus
        className="dp-field"
        onChange={({ target }) => setQuery(target.value)}
        placeholder="Search files and functions"
        type="search"
        value={query}
      />
      {all.length === 0 && <p className="p-2 text-muted">Nothing has this name.</p>}
      {LANDS.map((land) => {
        const own = all.filter(({ item }) => item.land === land);
        return (
          own.length > 0 && (
            <section aria-label={LAND_TEXT[land].name} key={land}>
              <h3>{LAND_TEXT[land].name}</h3>
              <ul>
                {own.map(({ item, isFound, functions }) => (
                  <li key={item.path}>
                    {isFound && (
                      <button
                        className="df-option"
                        onClick={() => onChoose({ path: item.path, symbol: undefined })}
                        type="button"
                      >
                        <span>
                          {displayText(item.name)}
                          <small>{displayText(item.path)}</small>
                        </span>
                      </button>
                    )}
                    {functions.map((name) => (
                      <button
                        className="df-option"
                        key={name}
                        onClick={() => onChoose({ path: item.path, symbol: name })}
                        type="button"
                      >
                        <span>
                          {displayText(name)}
                          <small>function in {displayText(fileName(item.path))}</small>
                        </span>
                      </button>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          )
        );
      })}
    </div>
  );
}

function Result({
  check,
  data,
  files,
  isWide,
  onFlow,
  onOverview,
}: {
  check: ChangeCheckResponse;
  data: ProjectData;
  files: ReadonlyMap<string, Item>;
  isWide: boolean;
  onFlow: (flow: string) => void;
  onOverview: (item: Item) => void;
}) {
  const [pointed, setPointed] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const { affected, flows, target, tests, truncated, unaffected, untraced } = check;
  const near = affected.filter(({ distance }) => distance <= 1);
  const far = affected.filter(({ distance }) => distance > 1);
  const names = new Map(
    [...data.overview.pages, ...data.overview.shared].map(({ id, name }) => [id, name]),
  );
  const tick = (key: string) =>
    setTicked((before) => {
      const next = new Set(before);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const line = (one: AffectedCode) => {
    const key = keyOf(one);
    return (
      <CodeLine
        isTwice={affected.some((other) => other !== one && nameOf(other) === nameOf(one))}
        item={files.get(one.path)}
        isOpen={open === key}
        isPointed={pointed === key}
        isTicked={ticked.has(key)}
        key={key}
        one={one}
        onOpen={() => setOpen(open === key ? undefined : key)}
        onOverview={onOverview}
        onPoint={(isOn) => setPointed(isOn ? key : undefined)}
        onTick={() => tick(key)}
      />
    );
  };

  return (
    <div className="dc-result">
      <div className="dc-lists">
        <p className="dc-sentence">{displayText(check.sentence)}</p>
        {truncated && (
          <p className="dc-cut" role="note">
            This list is not complete: there is more than is shown here.
          </p>
        )}
        <p className="dc-hint">Tick off what you have checked. This is not saved.</p>
        {near.length > 0 && <Group title="Check first">{near.map(line)}</Group>}
        {far.length > 0 && <Group title="Check next">{far.map(line)}</Group>}
        {flows.length > 0 && (
          <Group title="What users could notice">
            {flows.map(({ flowId, sentence, title }) => {
              const flow = data.flows.find(({ id }) => id === flowId);
              const said = [
                ...new Set(flow?.starts.map((start) => actionWords(data, flow, start)) ?? []),
              ];
              const where = [
                ...new Set(flow?.starts.flatMap((start) => names.get(placeId(start)) ?? []) ?? []),
              ];
              return (
                <li className="dc-line" key={flowId}>
                  <Tick
                    isTicked={ticked.has(flowId)}
                    name={said[0] ?? title}
                    onTick={() => tick(flowId)}
                  />
                  <button
                    className="dc-open"
                    disabled={!flow}
                    onClick={() => onFlow(flowId)}
                    type="button"
                  >
                    <b>
                      Someone {displayText(said[0] ?? title)}
                      {said.length > 1 && ` (or ${said.length - 1} more)`}
                    </b>
                    <small>
                      {where.length > 0 && `${where.map(displayText).join(", ")}. `}
                      {displayText(sentence)}
                    </small>
                  </button>
                  <span className="dc-where">See it</span>
                </li>
              );
            })}
          </Group>
        )}
        <Group title="Tests to run">
          {tests.length > 0 ? tests.map(line) : <li className="dc-plain">No test covers this.</li>}
        </Group>
        <Group title="Not affected, as far as the code shows">
          <li className="dc-plain">
            {displayText(unaffected.sentence)}
            {unaffected.examples.length > 0 && (
              <small>
                For example{" "}
                {unaffected.examples
                  .slice(0, 4)
                  .map((one) => displayText(fileName(one)))
                  .join(", ")}
                .
              </small>
            )}
          </li>
        </Group>
        <Group title="What DevMirror cannot see">
          <li className="dc-plain">{displayText(untraced.sentence)}</li>
        </Group>
      </div>
      {isWide && (
        <Rings
          affected={affected}
          name={target.symbol ?? fileName(target.path)}
          onOpen={(key) => setOpen(key)}
          onPoint={setPointed}
          pointed={pointed ?? open}
          role={files.get(target.path)?.personal.role ?? "other"}
        />
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="dc-group">
      <h3 id={id}>{title}</h3>
      <ul>{children}</ul>
    </section>
  );
}

function Tick({ name, isTicked, onTick }: { name: string; isTicked: boolean; onTick: () => void }) {
  return (
    <input
      aria-label={`Checked: ${displayText(name)}`}
      checked={isTicked}
      className="dc-tick"
      onChange={onTick}
      type="checkbox"
    />
  );
}

function CodeLine({
  one,
  item,
  isTwice,
  isPointed,
  isOpen,
  isTicked,
  onPoint,
  onOpen,
  onTick,
  onOverview,
}: {
  one: AffectedCode;
  /** On the map of the Overview, if it is there. */
  item: Item | undefined;
  /** Another line has the same name: then the file tells them apart. */
  isTwice: boolean;
  isPointed: boolean;
  isOpen: boolean;
  isTicked: boolean;
  onPoint: (isOn: boolean) => void;
  onOpen: () => void;
  onTick: () => void;
  onOverview: (item: Item) => void;
}) {
  const role = roleOf(one.role);
  const id = useId();
  return (
    <li
      className={`dc-line ${isPointed ? "is-pointed" : ""} ${isTicked ? "is-ticked" : ""}`}
      onPointerEnter={() => onPoint(true)}
      onPointerLeave={() => onPoint(false)}
      style={{ "--own": HEX[role.color] } as CSSProperties}
    >
      <Tick isTicked={isTicked} name={nameOf(one)} onTick={onTick} />
      <button
        aria-controls={isOpen ? id : undefined}
        aria-expanded={isOpen}
        className="dc-open"
        onBlur={() => onPoint(false)}
        onClick={onOpen}
        onFocus={() => onPoint(true)}
        type="button"
      >
        <b>
          <i />
          {displayText(nameOf(one))}
          {isTwice && <em>in {displayText(fileName(one.path))}</em>}
        </b>
        <small>{displayText(one.sentence)}</small>
      </button>
      <span className="dc-where">
        {role.name}
        {one.distance > 1 && `, ${one.distance} steps away`}
      </span>
      {isOpen && (
        <div className="dc-more" id={id}>
          <p>
            {item?.purpose
              ? displayText(item.purpose.text)
              : "Nobody has written yet what this file is for."}{" "}
            {item?.purpose?.writtenBy === "ai" && <ByAi />}
          </p>
          <p className="dp-path">{displayText(one.path)}</p>
          {item && (
            <button className="dp-small" onClick={() => onOverview(item)} type="button">
              Show in Overview
            </button>
          )}
        </div>
      )}
    </li>
  );
}

const SIZE = 600;

/** The changed code in the middle, and around it what uses it: the further, the less sure. */
function Rings({
  affected,
  name,
  role,
  pointed,
  onPoint,
  onOpen,
}: {
  affected: readonly AffectedCode[];
  name: string;
  role: CodeRole;
  pointed: string | undefined;
  onPoint: (key: string | undefined) => void;
  onOpen: (key: string) => void;
}) {
  const { dots, rings } = useMemo(() => ringsOf(affected, SIZE / 2 - 34), [affected]);
  const byKey = new Map(dots.map((dot) => [dot.key, dot]));
  // Back to the middle, as far as the sentences say how.
  const lit = new Set<string>();
  for (let key = pointed; key !== undefined && !lit.has(key); key = byKey.get(key)?.from)
    lit.add(key);
  const label = byKey.get(pointed ?? "");
  const width = label ? displayText(nameOf(label.one)).length * 8.2 + 22 : 0;
  const place = label && labelPlace(label, width, dots, SIZE / 2);

  return (
    <svg
      aria-hidden="true"
      className="dc-rings"
      viewBox={`${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}`}
    >
      {rings.map((r, i) => (
        <circle className="dc-ring" key={r} r={r} style={{ opacity: 1 - i * 0.14 }} />
      ))}
      {dots.map(({ from, key, one, x, y }) => {
        const nearer = byKey.get(from ?? "");
        const isDirect = one.distance <= 1;
        return (
          (nearer ?? isDirect) && (
            <line
              className={`dc-path ${lit.has(key) ? "is-lit" : ""}`}
              key={key}
              x1={x}
              x2={nearer?.x ?? 0}
              y1={y}
              y2={nearer?.y ?? 0}
            />
          )
        );
      })}
      <g className="dc-middle" style={{ "--own": HEX[roleOf(role).color] } as CSSProperties}>
        <circle r="30" />
        <circle r="13" />
      </g>
      {dots.map(({ key, one, x, y }) => (
        <g
          className={`dc-dot ${lit.has(key) ? "is-lit" : ""}`}
          key={key}
          onClick={() => onOpen(key)}
          onPointerEnter={() => onPoint(key)}
          onPointerLeave={() => onPoint(undefined)}
          style={{ "--own": HEX[roleOf(one.role).color] } as CSSProperties}
          transform={`translate(${x} ${y})`}
        >
          <circle className="dc-hit" r="19" />
          <circle className="dc-glow" r="15" />
          <circle r="6.5" />
        </g>
      ))}
      <text className="dc-name" y={label && lit.size > 0 ? 0 : 50}>
        {label ? "" : displayText(name)}
      </text>
      {label && place && (
        <g className="dc-label" transform={`translate(${place.x} ${place.y})`}>
          <rect height="26" rx="9" width={width} x={-width / 2} y="-13" />
          <text>{displayText(nameOf(label.one))}</text>
        </g>
      )}
    </svg>
  );
}
