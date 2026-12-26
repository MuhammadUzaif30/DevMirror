import type { AnalysisGraphResponse } from "@devmirror/shared";
import { useMemo } from "react";
import { count, displayText } from "../analysis-text";
import { Link } from "../Link";
import { type Filter, type MapNode, folderOf, outsideFiles, wasCut } from "./model";
import { confidenceText, unresolvedText } from "./words";

/** What is known about the folder as a whole, and the way to what lies outside of it. */
export function FolderPanel({
  graph,
  nodes,
  filter,
  hrefOf,
}: {
  graph: AnalysisGraphResponse;
  nodes: readonly MapNode[];
  filter: Filter;
  /** The address of a file on the map of its own folder. */
  hrefOf: (folder: string, fileId: string) => string;
}) {
  const { outside, within } = graph;
  const cut = wasCut(graph).nodes;
  const files = useMemo(() => outsideFiles(outside.links, filter), [outside, filter]);
  const total = nodes.reduce((sum, node) => sum + node.files, 0);
  const unresolved = nodes.reduce((sum, node) => sum + node.unresolved, 0);
  const listed = outside.links.reduce((sum, { count: n }) => sum + n, 0);

  return (
    <div className="space-y-5 p-4 text-sm">
      <div>
        <h2 className="font-semibold break-all">
          <bdi>{within === "" ? "The whole repository" : displayText(within)}</bdi>
        </h2>
        <p className="mt-1 text-muted">
          {cut ? "More than " : ""}
          {count(total, "file")}
          {unresolved > 0 && `, ${unresolvedText(unresolved)}`}
        </p>
        <p className="mt-2 text-muted">
          Open a folder to look inside. Select a file to see what it imports and what uses it.
        </p>
      </div>
      {within !== "" && (
        <section aria-labelledby="outside-title">
          <h3 className="font-medium" id="outside-title">
            Links to the rest of the repository
          </h3>
          {outside.total === 0 ? (
            <p className="mt-1 text-muted">None found.</p>
          ) : (
            <>
              <p className="mt-1 text-muted">
                {count(outside.total, "relationship")} with files outside of this folder
                {listed < outside.total && ". The most frequent are listed here"}. Choose one to go
                to its folder.
              </p>
              {files.length === 0 && (
                <p className="mt-2 text-muted">The filters hide all that are listed here.</p>
              )}
              <ul className="mt-2 space-y-2">
                {files.map((file) => (
                  <li key={file.fileId}>
                    <Link
                      className="rounded leading-6 break-all text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                      to={hrefOf(folderOf(file.path), file.fileId)}
                    >
                      <bdi>{displayText(file.path)}</bdi>
                    </Link>
                    <span className="block text-xs text-muted">
                      {[
                        ...(file.usedBy > 0
                          ? [`used from here ${file.usedBy.toLocaleString()}x`]
                          : []),
                        ...(file.uses > 0
                          ? [`uses this folder ${file.uses.toLocaleString()}x`]
                          : []),
                        ...(file.confidence === "detected"
                          ? []
                          : [
                              confidenceText({
                                confidence: file.confidence,
                                count: file.uses + file.usedBy,
                              }),
                            ]),
                      ].join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}
