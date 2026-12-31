import { type ReactNode, useEffect, useState } from "react";
import { apiFetch } from "./api";
import { Projects } from "./list/Projects";

/** The first page after signing in: the projects of the user. */
export function Home({ header }: { header: ReactNode }) {
  const [isDown, setIsDown] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    void apiFetch("/api/v1/health", { signal: controller.signal })
      .then((response) => setIsDown(!response.ok))
      .catch(() => {
        if (!controller.signal.aborted) {
          setIsDown(true);
        }
      });

    return () => controller.abort();
  }, []);

  return (
    <div className="dl-page">
      {header}
      <main>
        <Projects />
        {/* It is only worth a word if something is wrong. */}
        <p aria-live="polite" className="mt-8 text-muted">
          {isDown && "DevMirror's server does not answer right now. Try again in a moment."}
        </p>
      </main>
    </div>
  );
}
