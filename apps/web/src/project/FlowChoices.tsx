import { useId, useState } from "react";
import { displayText } from "../analysis-text";
import {
  type Action,
  type EndingChoice,
  PROBLEMS,
  type PageChoice,
  actionsOf,
} from "./flow-choices";
import type { FlowDetail } from "@devmirror/shared";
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
            <span>{displayText(action.name)}</span>
            <small>
              {displayText(
                // Twice with the same words: then the code says which one is which.
                actions.some(
                  (one) => one !== action && one.name === action.name && one.by === action.by,
                )
                  ? action.start.sentence
                  : action.by,
              )}
            </small>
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
        <i aria-hidden="true" />
        <span>
          {displayText(label)}
          {more !== null && <small>{displayText(more)}</small>}
        </span>
        {ending.status !== null && <small>{ending.status}</small>}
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

const Label = ({
  what,
  children,
  status,
}: {
  what: string;
  children: string;
  status?: number | null | undefined;
}) => (
  <>
    <span className="df-what">{what}</span>
    <span className="df-value">{displayText(children)}</span>
    {status != null && <small className="df-status">{status}</small>}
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
            {pending ? "Choose what the user does" : (current?.name ?? "Choose")}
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
            <Label status={way.failing === undefined ? ending?.ending.status : null} what="Ending">
              {way.failing !== undefined
                ? `If this fails: ${ending?.label ?? "not known"}`
                : (ending?.label ?? "What is known")}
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
