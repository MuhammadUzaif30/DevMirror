import type { ReactNode } from "react";
import { displayText } from "../analysis-text";
import { projectName } from "../list/project-name";
import type { SourceError } from "./source";

/** Which project this is, as a person would write it. Its address is one rest of the mouse away. */
export const Name = ({ name, as: Heading = "h1" }: { name: string; as?: "h1" | "h2" }) => (
  <Heading className="dp-who" title={displayText(name)}>
    {displayText(projectName(name).title)}
  </Heading>
);

/** Instead of the project: one thing to say, and what can be done about it. */
export function Notice({
  name = "",
  menu,
  title,
  isAlert = false,
  children,
}: {
  name?: string | undefined;
  /** The ways out of here. */
  menu?: ReactNode;
  title: string;
  isAlert?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <header className="dp-header">
        <Name name={name} />
        <div className="dp-end">{menu}</div>
      </header>
      <main
        className="m-auto grid max-w-xl justify-items-center gap-3 p-6 text-center"
        role={isAlert ? "alert" : undefined}
      >
        <p className="text-lg font-semibold">{displayText(title)}</p>
        {children}
      </main>
    </>
  );
}

function wordsOf({ code, isOffline }: SourceError): { title: string; text: string } {
  if (isOffline) {
    return {
      title: "DevMirror cannot be reached",
      text: "Check your connection, then try again.",
    };
  }
  if (code === "NOT_FOUND") {
    return {
      title: "This project is not here",
      text: "It was deleted, or it never existed. The list of your projects shows what there is.",
    };
  }
  return {
    title: "The project could not be loaded",
    text: "Something went wrong on the way. Try again in a moment.",
  };
}

export function LoadFailure({
  error,
  menu,
  name,
  onRetry,
}: {
  error: SourceError;
  menu?: ReactNode;
  name?: string | undefined;
  onRetry: () => void;
}) {
  const { text, title } = wordsOf(error);
  return (
    <Notice isAlert menu={menu} name={name} title={title}>
      <p className="text-muted">{text}</p>
      {error.code !== "NOT_FOUND" && (
        <button className="dp-button dp-strong" onClick={onRetry} type="button">
          Try again
        </button>
      )}
    </Notice>
  );
}
