import { useEffect, useState } from "react";
import type { HealthResponse } from "@devmirror/shared";

type ApiStatus =
  { kind: "loading" } | { kind: "connected"; health: HealthResponse } | { kind: "unavailable" };

export function App() {
  const [apiStatus, setApiStatus] = useState<ApiStatus>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();

    void fetch("/api/v1/health", { signal: controller.signal })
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
        <header className="flex items-center gap-3">
          <div
            aria-hidden="true"
            className="grid size-10 place-items-center rounded-xl bg-cyan-400 font-bold text-slate-950"
          >
            D
          </div>
          <span className="text-lg font-semibold tracking-wide">DEVMIRROR</span>
        </header>

        <div className="rounded-3xl border border-slate-800 bg-slate-900/70 p-8 shadow-2xl sm:p-12">
          <p className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">
            Code intelligence
          </p>
          <h1 className="max-w-2xl text-4xl font-semibold leading-tight sm:text-5xl">
            Understand how a codebase fits together.
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-300">
            DevMirror will connect repository structure, source files, and the relationships between
            them in one clear workspace.
          </p>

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
