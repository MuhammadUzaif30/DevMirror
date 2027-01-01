import { useId, useMemo, useState } from "react";
import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import { type Fact, type FactGroup, explain } from "./explain";
import { Icon } from "./icons";
import { type Item, LANDS, type LandKey, focusOn, flowsOf } from "./model";
import { Note, Swatches } from "./parts";
import {
  type Change,
  itemColor,
  itemWho,
  STARTING,
  landColor,
  landWho,
  personalOf,
  tint,
} from "./personal";
import type { ProjectData } from "./source";
import type { OverviewState } from "./use-overview";
import { lockWords } from "./words";
import { Wrong } from "./Wrong";
import { itemTexts } from "./reports";

/** What was hidden with the keyboard takes its button with it. The menu can bring it back. */
const toMenu = (detail: number) => {
  if (detail === 0) document.querySelector<HTMLElement>(".dp-dots")?.focus();
};

/** What each kind of part is, for somebody who has never built a website. */
const ABOUT: Record<LandKey, string> = {
  pages:
    "A page is one screen of the website, such as a login or a profile. People read, click and type here. When a page needs data, it asks the server.",
  api: "A route is a URL on the server that waits for requests, such as POST /api/login. A page calls a route when it needs something. The route passes the request on to a controller.",
  server:
    "The server answers the requests of the pages. It decides who may do what, and it keeps the data.",
  controllers:
    "A controller decides what happens with a request. It reads what was sent, has the work done, and sends the answer back to the page.",
  services:
    "A service does one kind of work, such as counting, paying or sending an email. Controllers call it, so that the same work is not written twice.",
  models:
    "A model describes one kind of data that the project keeps in its database: for example, what is saved about each user.",
  checks:
    "A check runs before the controller and can stop a request: for example when nobody is logged in, or when something is missing. Each route has its own checks, and some have none.",
  shared:
    "Parts of the website that are on every page, such as the menu. They run in the browser, next to the page.",
};

/** Without a server that was read, nobody knows the routes. */
const ABOUT_ASKED =
  "An address is where a page sends a request, such as POST /api/login. These are read from the pages: what waits for them on the server could not be read.";

function FactLine({ fact, item, state }: { fact: Fact; item: Item; state: OverviewState }) {
  const { damage, visible } = state;
  const goal = fact.item === undefined ? undefined : visible.items.get(fact.item);
  const isBroken = damage?.key === item.key && damage.symbol === fact.name;
  const { isFunction, isPossible, more, name, text } = fact;

  return (
    <li className={`dp-fact ${isPossible ? "is-possible" : ""}`}>
      {name !== undefined && (
        <span className="dp-fact-head">
          {goal && !isFunction ? (
            <button className="dp-link" onClick={() => state.select(goal)} type="button">
              {displayText(name)}
            </button>
          ) : (
            <strong className={isFunction ? "font-mono text-[0.95em]" : ""}>
              {displayText(name)}
            </strong>
          )}
          {isPossible && <small className="dp-possible">possible</small>}
          {isFunction && (
            <button
              aria-label={`${isBroken ? "Repair" : "Break only"} ${displayText(name)}`}
              aria-pressed={isBroken}
              className="dp-crack"
              onClick={() => (isBroken ? state.heal() : void state.breakIt(item, name))}
              title={isBroken ? "Repair" : "Break only this"}
              type="button"
            >
              <Icon className="size-3.5" name="crack" />
            </button>
          )}
        </span>
      )}
      <span>
        {isPossible && name === undefined && <small className="dp-possible">possible</small>}
        {displayText(text)}
      </span>
      {more !== undefined && (
        <span className="dp-fact-more">
          {goal && isFunction ? (
            <button className="dp-link" onClick={() => state.select(goal)} type="button">
              {displayText(more)}
            </button>
          ) : (
            displayText(more)
          )}
        </span>
      )}
    </li>
  );
}

function Group({ group, item, state }: { group: FactGroup; item: Item; state: OverviewState }) {
  const { facts, kind, others = [], title } = group;
  const [isLong, setIsLong] = useState(false);
  const id = useId();

  return (
    <section aria-labelledby={id} className={`dp-group ${kind ? `is-${kind}` : ""}`}>
      <h4 id={id}>{title}</h4>
      {kind === "words" ? (
        <ul className="dp-words">
          {facts.flatMap(({ text }) =>
            text.split("\n").map((one, i) => <li key={`${i} ${one}`}>{displayText(one)}</li>),
          )}
        </ul>
      ) : (
        <ul>
          {[...facts, ...(isLong ? others : [])].map((fact, i) => (
            <FactLine fact={fact} item={item} key={i} state={state} />
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <button
          aria-expanded={isLong}
          className="dp-link dp-group-more"
          onClick={() => setIsLong(!isLong)}
          type="button"
        >
          {isLong ? "Less" : "More"}
        </button>
      )}
    </section>
  );
}

/** Its facts name what it works together with, and an AI wrote some of these names. */
function hasNamesByAi({ actions, overview, pages }: ProjectData, item: Item): boolean {
  const flows = flowsOf(item);
  const byAi = new Set(pages.flatMap((one) => (one.writtenBy === "ai" ? one.pageId : [])));
  return (
    actions.some((one) => one.writtenBy === "ai" && one.label !== null && flows.has(one.flowId)) ||
    overview.pages.some(({ flowIds, id }) => byAi.has(id) && flowIds.some((one) => flows.has(one)))
  );
}

/** What one shape is for, what it does, and what can be done with it. */
export function Explanation({
  state,
  item,
  id,
}: {
  state: OverviewState;
  item: Item;
  id?: string;
}) {
  const { damage, data, edit, map, personal, visible } = state;
  const groups = useMemo(() => explain(data, map, item), [data, map, item]);
  const who = itemWho(item);
  const own = personalOf(personal, who);
  const save = (what: Change) => edit(who, what);
  const isBroken = damage?.key === item.key && damage.symbol === null;
  const lock = lockWords(item.lock);
  const near = useMemo(
    () =>
      [...focusOn(visible, item.key).items.keys()].flatMap((key) =>
        key === item.key ? [] : (visible.items.get(key) ?? []),
      ),
    [item, visible],
  );

  return (
    <section
      aria-label={`About ${displayText(item.name)}`}
      className="dp-explain"
      id={id}
      style={tint(itemColor(personal, item))}
    >
      <header className="dp-explain-head">
        <div className="dp-explain-name">
          <h3>{displayText(item.name)}</h3>
          <p className="dp-explain-detail">
            <span>{displayText(item.detail)}</span>
            {/* Somebody who looks into the code finds it under this name. */}
            {item.land === "pages" && item.name !== item.code && (
              <span>
                <code>{displayText(item.code)}</code> in the code
              </span>
            )}
            {lock !== null && (
              <span className="dp-lock">
                <Icon className="size-3.5" name="lock" />
                {displayText(lock)}
              </span>
            )}
          </p>
        </div>
        {item.purpose ? (
          <div aria-live="polite" className="dp-purpose">
            <p>{displayText(item.purpose.text)}</p>
            {(item.purpose.writtenBy === "ai" || item.isNamedByAi) && <ByAi />}
          </div>
        ) : (
          item.isNamedByAi && <ByAi what="The name was" />
        )}
        {item.purpose?.writtenBy !== "ai" &&
          !item.isNamedByAi &&
          hasNamesByAi(state.data, item) && <ByAi what="Some of these names were" />}
        <Wrong data={data} key={item.key} of={(all) => itemTexts(all, item)} />
      </header>

      <div className="dp-facts" key={item.key} tabIndex={0}>
        {item.looseEnds.map(({ id: loose, sentence, reason }) => (
          <p className="dp-loose" key={loose}>
            <strong>Possible loose end.</strong> {displayText(sentence)}{" "}
            <span className="opacity-75">{displayText(reason)}</span>
          </p>
        ))}
        <div className="dp-groups">
          {groups.map((group) => (
            <Group group={group} item={item} key={group.title} state={state} />
          ))}
        </div>
        {near.length > 0 && (
          <div className="dp-near-names">
            <p>Works together with:</p>
            <ul>
              {LANDS.map((land) => {
                // It is one thing, and the text says already that the request goes there.
                const names = land === "server" ? [] : near.filter((one) => one.land === land);
                return (
                  names.length > 0 && (
                    <li key={land}>
                      <span className="text-muted">{displayText(visible.texts[land].name)}: </span>
                      {names.map(({ name }) => displayText(name)).join(", ")}
                    </li>
                  )
                );
              })}
            </ul>
          </div>
        )}
        {item.path !== "" && (
          <p className="dp-path">
            {displayText(item.path)}
            {item.place && `:${item.place.startLine}`}
          </p>
        )}
      </div>

      <footer className="dp-actions">
        <button
          className="dp-break"
          onClick={() => (isBroken ? state.heal() : void state.breakIt(item, null))}
          type="button"
        >
          <Icon className="size-3.5" name="crack" />
          {isBroken ? "Repair" : "Break this"}
        </button>
        {state.onFlows && [...flowsOf(item)].some(state.canWatch) && (
          <button className="dp-small" onClick={() => state.onFlows?.(item)} type="button">
            See what happens
          </button>
        )}
        {/* What somebody makes their own. In the example, nobody would keep it. */}
        {!state.source.example && (
          <>
            <Note key={item.key} onChange={(note) => save({ note })} value={own?.note ?? ""} />
            <button
              className="dp-small"
              onClick={({ detail }) => {
                save({ hidden: true });
                toMenu(detail);
              }}
              type="button"
            >
              Hide
            </button>
            <span className="grow" />
            <Swatches
              label={`Color of ${displayText(item.name)}`}
              onChoose={(color) => save({ color })}
              start={landColor(personal, item.land)}
              value={itemColor(personal, item)}
            />
          </>
        )}
        {state.breakFailed && (
          <p className="basis-full" role="alert">
            This could not be checked. Try again.
          </p>
        )}
      </footer>
    </section>
  );
}

/** Nothing is chosen yet: what this kind of part is at all. */
export function LandExplanation({ state, land }: { state: OverviewState; land: LandKey }) {
  const { edit, personal, visible } = state;
  const { name } = visible.texts[land];
  return (
    <section aria-label={`About ${name}`} className="dp-explain">
      <header className="dp-explain-head">
        <h3>What this is</h3>
        <p className="dp-purpose">
          {land === "api" && visible.isAsked ? ABOUT_ASKED : ABOUT[land]}
        </p>
      </header>
      {!state.source.example && (
        <footer className="dp-actions">
          <Note
            onChange={(note) => edit(landWho(land), { note })}
            value={personalOf(personal, landWho(land))?.note ?? ""}
          />
          <button
            className="dp-small"
            onClick={({ detail }) => {
              state.close();
              edit(landWho(land), { hidden: true });
              toMenu(detail);
            }}
            type="button"
          >
            Hide all of {displayText(name)}
          </button>
          <span className="grow" />
          <Swatches
            label={`Color of ${name}`}
            onChoose={(color) => edit(landWho(land), { color })}
            start={STARTING[land]}
            value={landColor(personal, land)}
          />
        </footer>
      )}
    </section>
  );
}
