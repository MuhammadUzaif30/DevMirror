import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import { byAiOnly, type MessageText, type NoteText, type ScreenText } from "./flow-text";
import { type Form, formOf } from "./flow-look";
import type { StopKind } from "./journey";
import type { FlowState } from "./use-flow";
import { Wrong } from "./Wrong";

const round = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;

function outlines(form: Form, w: number, h: number): { body: string; more?: string } {
  const m = h / 2;
  switch (form) {
    case "window":
      return { body: round(1, 1, w - 2, h - 2, 9), more: `M1 7H${w - 1}` };
    case "there":
      return {
        body: `M10 1H${w - 15}L${w - 1} ${m}L${w - 15} ${h - 1}H10a9 9 0 0 1-9-9V10a9 9 0 0 1 9-9z`,
      };
    case "back":
      return {
        body: `M${w - 10} 1H15L1 ${m}L15 ${h - 1}H${w - 10}a9 9 0 0 0 9-9V10a9 9 0 0 0-9-9z`,
      };
    case "gate":
      return {
        body: `M9 5H${w - 9}V${h - 5}H9z`,
        more: `M2 1h7v${h - 2}h-7zM${w - 9} 1h7v${h - 2}h-7z`,
      };
    case "store":
      return {
        body: `M1 5C1 0 ${w - 1} 0 ${w - 1} 5V${h - 5}C${w - 1} ${h} 1 ${h} 1 ${h - 5}z`,
        more: `M1 5C1 9.500 ${w - 1} 9.500 ${w - 1} 5`,
      };
    case "cloud": {
      // Flat bumps, all above the name, and the same round end on both sides.
      const r = (h - 6.5) / 2;
      const step = (w - 2 - 2 * r) / 5;
      const bumps = `q${step / 2} -9 ${step} 0`.repeat(5);
      return {
        body: `M${r + 1} 5.5${bumps}a${r} ${r} 0 0 1 0 ${2 * r}H${r + 1}a${r} ${r} 0 0 1 0 ${-2 * r}z`,
      };
    }
    case "tool":
      return { body: `M11 1H${w - 11}L${w - 1} ${m}L${w - 11} ${h - 1}H11L1 ${m}z` };
    case "pill":
      return { body: round(1, 1, w - 2, h - 2, m - 1) };
    default:
      return { body: round(1, 1, w - 2, h - 2, 8) };
  }
}

export function Shape({ kind, w, h }: { kind: StopKind; w: number; h: number }) {
  const { body, more } = outlines(formOf(kind), w, h);
  return (
    <svg aria-hidden="true" className="df-shape" height={h} viewBox={`0 0 ${w} ${h}`} width={w}>
      <path className="df-body" d={body} />
      {more && <path className="df-detail" d={more} />}
      <path
        className="df-crack"
        d={`M${w * 0.62} 1l-9 ${h * 0.36}l12 ${h * 0.12}l-14 ${h * 0.52 - 2}`}
      />
    </svg>
  );
}

const ICONS: Partial<Record<StopKind, string>> = {
  page: "M2 4.5v8h12v-8zM2 4.5v-1h12v1",
  screen: "M2 3h12v8H2zM6 14h4M8 11v3",
  component: "M2.5 2.5h5v5h-5zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z",
  shared_part: "M2.5 2.5h5v5h-5zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z",
  request: "M2 3.5h12v9H2zM2 4l6 5 6-5",
  answer: "M2 3.5h12v9H2zM2 4l6 5 6-5",
  route: "M8 14V2M8 3h5l1.5 2L13 7H8M8 8H3.5L2 9.75l1.5 1.75H8",
  controller: "M3 14V2.5h9L10 5.5l2 3H3",
  service:
    "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5M8 2v1.5M8 12.500v1.5M2 8h1.500M12.5 8H14M3.800 3.800l1 1M11.200 11.200l1 1M12.200 3.800l-1 1M4.800 11.200l-1 1",
  work: "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5M8 2v1.5M8 12.500v1.5M2 8h1.500M12.5 8H14M3.800 3.800l1 1M11.200 11.200l1 1M12.200 3.800l-1 1M4.800 11.200l-1 1",
  browser_function:
    "M6 3.500c-2 0-1 4-3 4.500c2 .5 1 4.500 3 4.500M10 3.500c2 0 1 4 3 4.500c-2 .5-1 4.500-3 4.500",
  database: "M3 4.500c0-2 10-2 10 0v7c0 2-10 2-10 0zM3 4.500c0 2 10 2 10 0M3 8c0 2 10 2 10 0",
  library: "M8 1.800l5.500 3v6.400l-5.500 3l-5.500-3V4.800zM2.500 4.800L8 8l5.500-3.200M8 8v6.200",
  outside: "M8 2a6 6 0 1 0 0 12a6 6 0 0 0 0-12M2 8h12M8 2c-4 4-4 8 0 12c4-4 4-8 0-12",
  handler: "M8 1.800l5 2v4c0 3.500-2.500 5.500-5 6.500c-2.500-1-5-3-5-6.500v-4z",
  gap: "M5.500 6a2.500 2.500 0 1 1 3.500 2.300c-.8.400-1 .9-1 1.700M8 12.500v.1",
};

export function StepIcon({ kind }: { kind: StopKind }) {
  return kind === "check" || kind === "checks" ? (
    <svg aria-hidden="true" className="df-icon df-gate" viewBox="0 0 16 16">
      <path d="M1.500 2v12M14.500 2v12" />
      <path className="df-leaf" d="M2 4.500h5.500v7H2" />
      <path className="df-leaf is-right" d="M14 4.500H8.500v7H14" />
    </svg>
  ) : (
    <svg aria-hidden="true" className="df-icon" height={16} width={16} viewBox="0 0 16 16">
      <path d={ICONS[kind] ?? ""} />
    </svg>
  );
}

/** What travels: a small card with its text on it. */
export function MessageCard({ message, isBroken }: { message: MessageText; isBroken: boolean }) {
  const content = (
    <>
      <span>
        {displayText(message.text)}
        {message.more !== null && <small> {displayText(message.more)}</small>}
      </span>
      {message.status !== null && <small className="df-status">{message.status}</small>}
    </>
  );
  return (
    <div className={`df-card is-${message.tone} ${isBroken ? "is-broken" : ""}`}>
      <div className="df-card-face">{content}</div>
      {isBroken && <div className="df-card-face is-other">{content}</div>}
    </div>
  );
}

/** What the browser shows at the end, as a small window that opens. */
function Screen({ screen, page }: { screen: ScreenText; page: string }) {
  return (
    <div className="df-screen">
      <p className="df-screen-bar">
        <i />
        <i />
        <i />
        <span>{displayText(page)}</span>
      </p>
      <div className="df-screen-body">
        {screen.message !== null && (
          <p className="df-screen-message">{displayText(screen.message)}</p>
        )}
        {screen.lines.map((line) => (
          <p key={line}>{displayText(line)}</p>
        ))}
        {screen.gap !== null && <p className="text-muted">{displayText(screen.gap)}</p>}
      </div>
    </div>
  );
}

/** What happens here, in one or two sentences, and why it matters. */
export function NoteBody({
  note,
  screen,
  state,
  page,
}: {
  note: NoteText;
  state: FlowState;
  screen: ScreenText | null;
  page: string;
}) {
  return (
    <>
      <h3>
        {displayText(note.title)}
        {note.code !== null && note.code !== note.title && <code>{displayText(note.code)}</code>}
      </h3>
      {note.lines.map((line) => (
        <p key={line}>{displayText(line)}</p>
      ))}
      {note.alarm.map((line) => (
        <p className="df-alarm" key={line}>
          {displayText(line)}
        </p>
      ))}
      {screen && <Screen page={page} screen={screen} />}
      {note.isByAi && <ByAi />}
      <Wrong
        key={note.texts.map(({ line, name, path }) => `${path}:${line} ${name}`).join()}
        data={state.data}
        of={(_, isShown) => (isShown && !note.isByAi ? [] : byAiOnly(note.texts))}
        onUse={state.pause}
      />
    </>
  );
}
