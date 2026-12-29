import type { AnalysisRun } from "@devmirror/shared";
import { displayText, parseSummary, relationSummary, statusText, warnings } from "../analysis-text";
import { Link } from "../Link";
import { projectPath } from "../project/address";

const day = (time: string) => new Date(time).toLocaleString(undefined, { dateStyle: "medium" });

function Lines({ title, lines }: { title: string; lines: readonly string[] }) {
  if (lines.length === 0) return null;
  return (
    <section>
      <h4>{title}</h4>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

/** Everything that is known about an analysis, for whoever wants to know it exactly. */
export function Details({ run, earlier }: { run: AnalysisRun; earlier: readonly AnalysisRun[] }) {
  const { summary, commitSha, branch, completedAt, createdAt, reused, retryable } = run;
  return (
    <div className="dl-details">
      <section>
        <h4>This analysis</h4>
        <ul>
          <li>
            <bdi>{displayText(run.name)}</bdi>
          </li>
          {commitSha !== null && (
            <li>
              Commit <code>{commitSha.slice(0, 12)}</code>
              {branch !== null && <> of the branch {displayText(branch)}</>}
            </li>
          )}
          <li>Analyzed on {day(completedAt ?? createdAt)}</li>
          {reused && <li>{statusText(run)}</li>}
        </ul>
      </section>
      {summary !== null && (
        <>
          <Lines
            lines={[
              `${summary.files.toLocaleString()} files, ${summary.directories.toLocaleString()} folders`,
              ...warnings(summary),
            ]}
            title="Files"
          />
          <Lines lines={parseSummary(summary)} title="Code" />
          <Lines lines={relationSummary(summary)} title="What uses what" />
        </>
      )}
      {retryable && (
        <p>
          A limit left something out. Analyzing the same commit again may find more, and counts
          toward the 10 analyses in 24 hours. This result stays until the new one is complete.
        </p>
      )}
      {earlier.length > 0 && (
        <section>
          <h4>Earlier analyses</h4>
          <ul>
            {earlier.map(({ id, commitSha: sha, completedAt: end, createdAt: start }) => (
              <li key={id}>
                <Link to={projectPath(id)}>
                  {day(end ?? start)}
                  {sha !== null && <>, commit {sha.slice(0, 12)}</>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
