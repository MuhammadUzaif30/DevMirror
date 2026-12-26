import type { ReactNode } from "react";
import { Link } from "../Link";
import { HOME_PATH } from "../navigation";
import { actionClass, loadErrorText } from "./words";

/** A message in the place of the map. */
export function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="max-w-md text-center">
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="mt-2 text-sm text-muted">{children}</div>
      </div>
    </div>
  );
}

export function Failure({
  answer,
  onRetry,
}: {
  answer: { code: string | undefined };
  onRetry: () => void;
}) {
  const gone = answer.code === "NOT_FOUND";

  return (
    <Message title={gone ? "Not found" : "The map could not be loaded"}>
      <p role="alert">{loadErrorText(answer.code)}</p>
      {gone ? (
        <Link className={actionClass} to={HOME_PATH}>
          Back to your analyses
        </Link>
      ) : (
        <button className={actionClass} onClick={onRetry} type="button">
          Try again
        </button>
      )}
    </Message>
  );
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <p className="text-sm text-muted motion-safe:animate-pulse" role="status">
        {children}
      </p>
    </div>
  );
}
