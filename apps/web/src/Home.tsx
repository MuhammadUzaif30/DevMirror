import { type ReactNode, useEffect, useState } from "react";
import type { HealthResponse } from "@devmirror/shared";
import { Analyses } from "./Analyses";
import { apiFetch } from "./api";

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
    <main className="min-h-screen bg-slate-950 px-6 py-16 text-slate-100 sm:px-10">
      <section className="mx-auto flex max-w-4xl flex-col gap-12">
        {header}

        <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-8 shadow-2xl sm:p-12">
          <p className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
            Code intelligence
          </p>
          <h1 className="max-w-2xl text-4xl font-semibold leading-tight sm:text-5xl">
            Understand how a codebase fits together.
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-300">
            DevMirror lists the files of a public repository at one commit. Architecture, data flow
            and questions about the code come later.
          </p>

          <div className="mt-10">
            <Analyses />
          </div>

          <div className="mt-10 rounded-2xl border border-slate-700 bg-slate-950/80 p-5">
            <p className="text-sm font-medium text-slate-400">Development connection</p>
            <p aria-live="polite" className="mt-2 font-medium" role="status">
              {statusMessage}
            </p>
            {apiStatus.kind === "connected" && (
              <p className="mt-1 text-sm text-slate-400">
                Health check: {apiStatus.health.status} ({apiStatus.health.service})
              </p>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
