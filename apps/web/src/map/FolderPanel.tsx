import type { AnalysisGraphResponse } from "@devmirror/shared";
import { useMemo } from "react";
import { count, displayText } from "../analysis-text";
import { Link } from "../Link";
import { CardHead } from "./CardHead";
import type { Hue } from "./hues";
import { type Filter, type MapNode, folderOf, nameOf, outsideFiles, wasCut } from "./model";
import { confidenceText, unresolvedText } from "./words";

/** What is known about the folder as a whole, and the way to what lies outside of it. */
export function FolderPanel({
  graph,
  nodes,
  filter,
  hrefOf,
  hueAt,
  onClose,
}: {
  graph: AnalysisGraphResponse;
  nodes: readonly MapNode[];
  filter: Filter;
  /** The address of a file on the map of its own folder. */
  hrefOf: (folder: string, fileId: string) => string;
  /** The color of a file on the map. */
  hueAt: (path: string) => Hue;
  /** Undefined: it is always there. */
  onClose?: () => void;
}) {
  const { outside, within } = graph;
  const cut = wasCut(graph).nodes;
  const files = useMemo(() => outsideFiles(outside.links, filter), [outside, filter]);
  const total = nodes.reduce((sum, node) => sum + node.files, 0);
  const unresolved = nodes.reduce((sum, node) => sum + node.unresolved, 0);
  const listed = outside.links.reduce((sum, { count: n }) => sum + n, 0);

  return (
    <div className="dm-side">
      <CardHead
        closeLabel="Close what is known about this folder"
        note={
          <>
            {cut ? "More than " : ""}
            {count(total, "file")}
            {unresolved > 0 && `, ${unresolvedText(unresolved)}`}
          </>
        }
        {...(onClose && { onClose })}
      >
        <bdi>{within === "" ? "The whole repository" : displayText(within)}</bdi>
      </CardHead>
      <div className="dm-side-body">
        <p className="dm-side-words">
          Open a folder to look inside. Select a file to see what it imports and what uses it.
        </p>
        {within !== "" && (
          <section aria-labelledby="outside-title">
            <h3 id="outside-title">Links to the rest of the repository</h3>
            {outside.total === 0 ? (
              <p>None found.</p>
            ) : (
              <>
                <p>
                  {count(outside.total, "relationship")} with files outside of this folder
                  {listed < outside.total && ". The most frequent are listed here"}. Choose one to
                  go to its folder.
                </p>
                {files.length === 0 && (
                  <p className="mt-2 text-muted">The filters hide all that are listed here.</p>
                )}
                <ul className="mt-2">
                  {files.map((file) => (
                    <li className={`dm-side-item hue-${hueAt(file.path)}`} key={file.fileId}>
                      <Link
                        aria-label={displayText(file.path)}
                        className="dm-side-name"
                        title={displayText(file.path)}
                        to={hrefOf(folderOf(file.path), file.fileId)}
                      >
                        <bdi>{displayText(nameOf(file.path))}</bdi>
                      </Link>
                      <span className="dm-side-about">
                        {folderOf(file.path) !== "" && (
                          <>
                            <bdi>{displayText(folderOf(file.path))}</bdi>
                            {" · "}
                          </>
                        )}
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
    </div>
  );
}
