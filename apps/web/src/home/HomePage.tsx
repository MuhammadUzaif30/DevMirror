import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "../Link";
import { HOME_PATH, SIGN_IN_PATH, navigate } from "../navigation";
import { Brand } from "../pages";
import type { default as ProjectPage, ProjectHandle } from "../project/ProjectPage";
import { flowAddress, flowSearch } from "../project/address";
import type { ProjectSource } from "../project/source";
import "../project/project.css";
import "../list/list.css";
import "./home.css";

/** What the buttons below the example show in it. HomePage.test.tsx checks that it is there. */
const PAGE = { kind: "page", name: "Generate", path: "client/src/pages/Generate.tsx" } as const;
const DATA = { kind: "page", name: "Thumbnail", path: "server/models/Thumbnail.ts" } as const;

type Example =
  | { kind: "loading" | "failed" }
  | { kind: "ready"; Page: typeof ProjectPage; source: ProjectSource };

/** The project page and the example come after the first words. */
async function loadExample(): Promise<Example> {
  const [{ default: Page }, { default: file }, { exampleSource }] = await Promise.all([
    import("../project/ProjectPage"),
    import("./example.json"),
    import("./example-source"),
  ]);
  return {
    kind: "ready",
    Page,
    source: exampleSource(file as Parameters<typeof exampleSource>[0]),
  };
}

/** So long, whoever is signed in sees and loads nothing of this page. The same as in home.css. */
const ASK_MS = 1_000;

/** For everybody who is not signed in: what DevMirror does, shown with a real project. */
export function HomePage({ isAsking }: { isAsking: boolean }) {
  const [example, setExample] = useState<Example>({ kind: "loading" });
  const page = useRef<ProjectHandle>(null);
  const frame = useRef<HTMLElement>(null);
  const [isWanted, setIsWanted] = useState(!isAsking);
  if (!isAsking && !isWanted) setIsWanted(true);

  useEffect(() => {
    if (isWanted) return;
    const timer = setTimeout(() => setIsWanted(true), ASK_MS);
    return () => clearTimeout(timer);
  }, [isWanted]);

  useEffect(() => {
    if (!isWanted) return;
    let isOld = false;
    loadExample().then(
      (ready) => !isOld && setExample(ready),
      () => !isOld && setExample({ kind: "failed" }),
    );
    return () => {
      isOld = true;
    };
  }, [isWanted]);

  /** The keyboard goes on in the example, too. */
  const goThere = () => {
    const own = frame.current;
    const isStill = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    own?.focus({ preventScroll: true });
    own?.scrollIntoView?.({ block: "start", behavior: isStill ? "auto" : "smooth" });
  };
  const show = (...wish: Parameters<ProjectHandle["show"]>) => {
    page.current?.show(...wish);
    goThere();
  };
  const watch = () => {
    if (example.kind !== "ready") return;
    const [flow] = example.source.example?.watched ?? [];
    navigate(HOME_PATH + flowSearch({ ...flowAddress(""), flow }));
    goThere();
  };
  const isReady = example.kind === "ready";

  return (
    // Who is signed in nearly always gets the answer before this page can be seen.
    <div className={`dl-page dh-page ${isAsking ? "is-asking" : ""}`}>
      <header className="dl-bar">
        <Brand />
        <Link className="dp-button dh-go" to={SIGN_IN_PATH}>
          Sign in
        </Link>
      </header>
      <main>
        <h1>
          Open a MERN project you have never seen, and understand what each part is for, how a
          request travels, and what depends on what.
        </h1>
        <p className="dh-lead">
          This is a real project, already analyzed. Click on any part of it. You need no account,
          and nothing you do here is saved.
        </p>
        <section
          aria-label="Example project"
          className="dh-example"
          data-example=""
          ref={frame}
          tabIndex={-1}
        >
          {example.kind === "ready" ? (
            <example.Page source={example.source} ref={page} />
          ) : (
            <p className="dh-wait" role="status">
              {example.kind === "loading"
                ? "Loading the example..."
                : "The example could not be loaded. Load this page again to see it."}
            </p>
          )}
        </section>

        <section aria-labelledby="dh-questions" className="dh-more">
          <h2 id="dh-questions">Three questions it answers</h2>
          <ul className="dh-questions">
            <Question title="What is this for?">
              <p>
                Every page, route and kind of data, and the files behind them, say what they do and
                what they work together with. Where an AI wrote the words, it says so.
              </p>
              <Show isReady={isReady} onClick={() => show(PAGE, "about")}>
                Show me a page
              </Show>
            </Question>
            <Question title="How does a request travel?">
              <p>
                Follow one click from the page through the checks to the database, and back to what
                the user sees. Or let a step fail, and see what happens then. The example has one
                request to play.
              </p>
              <Show isReady={isReady} onClick={watch}>
                Show me a request
              </Show>
            </Question>
            <Question title="What breaks if I change it?">
              <p>
                Choose a part, and what uses it in a request turns red. That is what could break, as
                far as the code shows.
              </p>
              <Show isReady={isReady} onClick={() => show(DATA, "breaks")}>
                Show me what could break
              </Show>
            </Question>
          </ul>
          <h2>What it can read</h2>
          <p>
            Public projects on GitHub, written in JavaScript or TypeScript with React, Express and
            Mongoose. For other projects there is a map of the folders and files. DevMirror only
            reads the code. It never runs it.
          </p>
          <p>
            For now, only the owner of DevMirror can sign in. This example is open to everybody.
          </p>
        </section>
      </main>
    </div>
  );
}

const Question = ({ title, children }: { title: string; children: ReactNode }) => (
  <li>
    <h3>{title}</h3>
    {children}
  </li>
);

const Show = ({
  isReady,
  onClick,
  children,
}: {
  isReady: boolean;
  onClick: () => void;
  children: ReactNode;
}) => (
  <button className="dp-button" disabled={!isReady} onClick={onClick} type="button">
    {children}
  </button>
);
