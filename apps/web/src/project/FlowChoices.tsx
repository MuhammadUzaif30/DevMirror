import { useId, useState } from "react";
import { displayText } from "../analysis-text";
import {
  type Action,
  type EndingChoice,
  PROBLEMS,
  type PageChoice,
  actionsOf,
  placeId,
  suggestions,
} from "./flow-choices";
import type { FlowDetail } from "./flows";
import { Icon } from "./icons";
import { Popover } from "./parts";
import type { ProjectData } from "./source";
import type { FlowState, useChoices } from "./use-flow";

type Choices = ReturnType<typeof useChoices>;

/** More than this, and somebody has to search. */
const MANY = 8;

const startOf = ({ flow, start }: Action) => ({ flow: flow.id, start: start.id });

function PageList({
  pages,
  current,
  onChoose,
}: {
  pages: readonly PageChoice[];
  current: PageChoice | undefined;
  onChoose: (page: PageChoice) => void;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found = pages.filter(({ name, path }) =>
    `${name} ${path ?? ""}`.toLowerCase().includes(wanted),
  );
  const groups = [
    { title: "Pages", list: found.filter(({ isShared }) => !isShared) },
    { title: "Shared parts, on many pages", list: found.filter(({ isShared }) => isShared) },
  ];
  return (
    <div className="df-list">
      {pages.length > MANY && (
        <input
          aria-label="Search pages"
          autoFocus
          className="dp-field"
          onChange={({ target }) => setQuery(target.value)}
          placeholder="Search pages"
          type="search"
          value={query}
        />
      )}
      {found.length === 0 && <p className="p-2 text-muted">No page has this name.</p>}
      {groups.map(
        ({ list, title }) =>
          list.length > 0 && (
            <section aria-label={title} key={title}>
              <h3>{title}</h3>
              <ul>
                {list.map((page) => (
                  <li key={page.id}>
                    <button
                      aria-current={page.id === current?.id ? "true" : undefined}
                      className="df-option"
                      onClick={() => onChoose(page)}
                      type="button"
                    >
                      <span>{displayText(page.name)}</span>
                      {page.path !== null && <small>{displayText(page.path)}</small>}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
    </div>
  );
}

function ActionList({
  actions,
  isCurrent,
  onChoose,
}: {
  actions: readonly Action[];
  isCurrent?: (action: Action) => boolean;
  onChoose: (action: Action) => void;
}) {
  return (
    <ul className="df-list">
      {actions.map((action) => (
        <li key={action.flow.id + action.start.id}>
          <button
            aria-current={isCurrent?.(action) ? "true" : undefined}
            className="df-option"
            onClick={() => onChoose(action)}
            type="button"
          >
            <span>{displayText(action.words)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function EndingRow({
  choice,
  isCurrent,
  onChoose,
}: {
  choice: EndingChoice;
  isCurrent: boolean;
  onChoose: (choice: EndingChoice) => void;
}) {
  const { ending, label, more } = choice;
  return (
    <li>
      <button
        aria-current={isCurrent ? "true" : undefined}
        className={`df-option df-ending ${ending.outcome === "success" ? "is-good" : "is-bad"}`}
        onClick={() => onChoose(choice)}
        type="button"
      >
        <b>{ending.status ?? (ending.kind === "no_answer" ? "—" : "?")}</b>
        <span>
          {displayText(label)}
          {more !== null && <small>{displayText(more)}</small>}
        </span>
      </button>
    </li>
  );
}

function EndingList({
  endings,
  current,
  onChoose,
}: {
  endings: readonly EndingChoice[];
  current: string | undefined;
  onChoose: (choice: EndingChoice) => void;
}) {
  const own = endings.filter(({ problem }) => problem === null);
  const common = endings.filter(({ problem }) => problem !== null);
  const isIn = common.some(({ ending }) => ending.id === current);
  const [isOpen, setIsOpen] = useState(isIn);
  const id = useId();
  return (
    <div className="df-list">
      <ul>
        {own.map((choice) => (
          <EndingRow
            choice={choice}
            isCurrent={choice.ending.id === current}
            key={choice.ending.id}
            onChoose={onChoose}
          />
        ))}
      </ul>
      {common.length > 0 && (
        <section>
          <button
            aria-controls={isOpen ? id : undefined}
            aria-expanded={isOpen}
            className="df-more"
            onClick={() => setIsOpen(!isOpen)}
            type="button"
          >
            <Icon className={isOpen ? "" : "-rotate-90"} name="down" />
            Common problems
            <small>{common.length}, the same almost everywhere</small>
          </button>
          {isOpen && (
            <ul id={id}>
              {common.map((choice) => {
                const name = choice.problem === null ? choice.label : PROBLEMS[choice.problem];
                return (
                  <EndingRow
                    choice={{
                      ...choice,
                      label: name,
                      more: choice.more === null ? choice.label : `${choice.label} ${choice.more}`,
                    }}
                    isCurrent={choice.ending.id === current}
                    key={choice.ending.id}
                    onChoose={onChoose}
                  />
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

const Label = ({ what, children }: { what: string; children: string }) => (
  <>
    <span className="df-what">{what}</span>
    <span className="df-value">{displayText(children)}</span>
    <Icon className="size-3.5 opacity-60" name="down" />
  </>
);

/** Page, action, ending: what is chosen, always in sight. */
export function ChoiceRow({
  data,
  state,
  choices,
}: {
  data: ProjectData;
  state: FlowState;
  choices: Choices;
}) {
  const { chosen, way } = state;
  /** A page was chosen, and now its action is asked for. */
  const [asked, setAsked] = useState<{ page: PageChoice; way: string } | null>(null);
  const pending = asked && asked.way === state.wayKey ? asked.page : undefined;
  const page = pending ?? choices.page;
  const actions = page ? actionsOf(data, page.id) : [];
  const current = actions.find(({ flow, start }) =>
    way ? flow.id === way.flow.id && start.id === way.start.id : flow.id === chosen?.flow.id,
  );
  const flow = chosen?.flow;
  const ending = choices.endings.find((one) => one.ending.id === way?.ending?.id);

  return (
    <div aria-label="What is shown" className="df-choices" role="group">
      <Popover className="df-choice" label={<Label what="Page">{page?.name ?? "Choose"}</Label>}>
        {(close) => (
          <PageList
            current={page}
            onChoose={(next) => {
              close();
              const [only, ...others] = actionsOf(data, next.id);
              if (only && others.length === 0) state.start(startOf(only));
              else setAsked({ page: next, way: state.wayKey });
            }}
            pages={choices.pages}
          />
        )}
      </Popover>
      {/* Another key: it opens by itself when it has to be answered. */}
      <Popover
        className={`df-choice ${pending ? "is-asked" : ""}`}
        isFirst={pending !== undefined}
        key={pending?.id ?? "chosen"}
        label={
          <Label what="Action">
            {pending ? "Choose what the user does" : (current?.words ?? "Choose")}
          </Label>
        }
      >
        {(close) => (
          <ActionList
            actions={actions}
            isCurrent={({ flow: one, start }) =>
              !pending && one.id === current?.flow.id && start.id === current.start.id
            }
            onChoose={(action) => {
              close();
              setAsked(null);
              state.start(startOf(action));
            }}
          />
        )}
      </Popover>
      {flow && flow.targets.length > 1 && !pending && (
        <Popover
          className={`df-choice ${way ? "" : "is-asked"}`}
          label={
            <Label what="Which one?">{way ? way.target.path : "Two are possible: choose"}</Label>
          }
        >
          {(close) => (
            <TargetList
              current={way?.target.id}
              flow={flow}
              onChoose={(target) => {
                close();
                state.start({ flow: flow.id, start: current?.start.id, target });
              }}
            />
          )}
        </Popover>
      )}
      {way && !pending && choices.endings.length > 0 && (
        <Popover
          className="df-choice"
          label={
            <Label what="Ending">
              {way.failing !== undefined
                ? `If this fails: ${ending?.label ?? "not known"}`
                : ending
                  ? `${ending.ending.status ?? ""} ${ending.label}`.trim()
                  : "What is known"}
            </Label>
          }
        >
          {(close) => (
            <EndingList
              current={way.ending?.id}
              endings={choices.endings}
              onChoose={(choice) => {
                close();
                state.changeWay({ ending: choice.ending.id, failing: undefined });
              }}
            />
          )}
        </Popover>
      )}
    </div>
  );
}

/** Two servers could be meant: the code does not say which. */
export function TargetList({
  flow,
  current,
  onChoose,
}: {
  flow: FlowDetail;
  current: string | undefined;
  onChoose: (target: string) => void;
}) {
  return (
    <ul className="df-list">
      {flow.targets.map(({ certainty, id, path }) => (
        <li key={id}>
          <button
            aria-current={id === current ? "true" : undefined}
            className="df-option"
            onClick={() => onChoose(id)}
            type="button"
          >
            <span>{displayText(path)}</span>
            {certainty === "possible" && <small>possible</small>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Before anything is chosen: a sentence to complete, not an empty picture. */
export function Welcome({
  data,
  state,
  choices,
  site,
  about,
  onForget,
}: {
  data: ProjectData;
  state: FlowState;
  choices: Choices;
  site: string | undefined;
  /** Only the requests of one item of the Overview. */
  about: { name: string; flows: ReadonlySet<string> } | null;
  onForget: () => void;
}) {
  const [page, setPage] = useState<PageChoice | undefined>(undefined);
  const own = choices.pages.some(({ id }) => id === page?.id) ? page : undefined;
  if (about) {
    const actions = choices.pages.flatMap((one) =>
      actionsOf(data, one.id).filter(({ flow }) => about.flows.has(flow.id)),
    );
    const names = new Map(choices.pages.map(({ id, name }) => [id, name]));
    return (
      <div className="df-welcome">
        <h2>
          <bdi>{displayText(about.name)}</bdi> takes part when someone...
        </h2>
        <ul className="df-suggestions">
          {actions.map((action) => (
            <li key={action.flow.id + action.start.id}>
              <button onClick={() => state.start(startOf(action))} type="button">
                <span>{displayText(action.words)}</span>
                <small>{displayText(names.get(placeId(action.start)) ?? "")}</small>
              </button>
            </li>
          ))}
        </ul>
        <button className="dp-button" onClick={onForget} type="button">
          Show everything
        </button>
      </div>
    );
  }
  const names = new Map(choices.pages.map(({ id, name }) => [id, name]));
  return (
    <div className="df-welcome">
      {state.isGone && (
        <p className="df-gone" role="alert">
          This request does not exist in this version of the project. Choose another one.
        </p>
      )}
      <h2>Show me what happens when someone...</h2>
      <ul className="df-suggestions">
        {suggestions(data, site).map((action) => (
          <li key={action.flow.id}>
            <button onClick={() => state.start(startOf(action))} type="button">
              <span>{displayText(action.words)}</span>
              <small>{displayText(names.get(placeId(action.start)) ?? "")}</small>
            </button>
          </li>
        ))}
      </ul>
      <p className="df-or">or choose a page</p>
      <div className="df-pages">
        {choices.pages.map((one) => (
          <button
            aria-pressed={one.id === own?.id}
            className="dp-button"
            key={one.id}
            onClick={() => setPage(one.id === own?.id ? undefined : one)}
            type="button"
          >
            {displayText(one.name)}
            {one.isShared && <small className="text-muted">shared</small>}
          </button>
        ))}
      </div>
      {own && (
        <section aria-label={`What people do on ${own.name}`} className="df-actions">
          <ActionList
            actions={actionsOf(data, own.id)}
            onChoose={(action) => state.start(startOf(action))}
          />
        </section>
      )}
    </div>
  );
}
