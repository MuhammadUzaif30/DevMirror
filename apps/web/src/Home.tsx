import { type ReactNode, useEffect, useState } from "react";
import type { HealthResponse } from "@devmirror/shared";
import { Analyses } from "./Analyses";
import { apiFetch } from "./api";
import { Constellation } from "./Constellation";

type ApiStatus =
  { kind: "loading" } | { kind: "connected"; health: HealthResponse } | { kind: "unavailable" };

/** The signed-in landing page: the analyses and the connection status. */
export function Home({ header }: { header: ReactNode }) {
  const [apiStatus, setApiStatus] = useState<ApiStatus>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();

    void apiFetch("/api/v1/health", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("Health request failed.");
        }

        const health = (await response.json()) as HealthResponse;
        setApiStatus({ kind: "connected", health });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setApiStatus({ kind: "unavailable" });
        }
      });

    return () => controller.abort();
  }, []);

  const statusMessage =
    apiStatus.kind === "loading"
      ? "Checking the API..."
      : apiStatus.kind === "connected"
        ? "Connected to the API"
        : "API unavailable. Check that the API service is running.";

  return (
    <main className="relative min-h-screen overflow-hidden bg-canvas px-6 py-6 text-ink sm:px-8">
      <Constellation className="absolute top-20 left-[56%] hidden h-[470px] w-[560px] lg:block" />
      {header}
      <div className="relative mx-auto max-w-5xl pt-16 pb-10 sm:pt-24">
        <h1 className="max-w-xl text-4xl leading-[1.1] font-semibold tracking-[-0.025em] text-balance sm:text-5xl">
          Understand how a codebase fits together.
        </h1>
        <p className="mt-5 max-w-lg text-lg leading-8 text-muted">
          DevMirror reads a public repository at one commit, without running it, and shows how its
          folders and files use each other.
        </p>

        <Analyses />

        <footer className="mt-16 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line pt-5 text-sm text-muted">
          <p>Development connection</p>
          <p aria-live="polite" className="font-medium text-ink" role="status">
            {statusMessage}
          </p>
          {apiStatus.kind === "connected" && (
            <p>
              Health check: {apiStatus.health.status} ({apiStatus.health.service})
            </p>
          )}
        </footer>
      </div>
    </main>
  );
}
