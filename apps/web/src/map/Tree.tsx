import type { AnalysisGraphResponse } from "@devmirror/shared";
import { useState } from "react";
import { displayText } from "../analysis-text";
import { Link } from "../Link";
import type { MapAddress } from "./address";
import { Icon } from "./icons";
import { type Loader, useLoaded } from "./loader";
import { nameOf, wasCut } from "./model";

interface TreeProps {
  loader: Loader;
  graphUrl: (within: string) => string;
  hrefOf: (change: Partial<MapAddress>) => string;
  within: string;
  file: string | undefined;
}

const isInside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const row =
  "flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 min-h-6 outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent";

function FolderRow({ path, ...props }: { path: string } & TreeProps) {
  const { hrefOf, within, file } = props;
  // Opens when the reader gets there; after that it is theirs to close.
  const inside = isInside(within, path);
  const [isOpen, setIsOpen] = useState(inside);
  const [wasInside, setWasInside] = useState(inside);

  if (inside !== wasInside) {
    setWasInside(inside);
    if (inside) setIsOpen(true);
  }

  const name = displayText(nameOf(path));

  return (
    <li>
      <div className="flex items-center">
        <button
          aria-expanded={isOpen}
          aria-label={`Contents of ${name}`}
          className="grid size-6 place-items-center rounded text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => setIsOpen(!isOpen)}
          type="button"
        >
          <Icon className={isOpen ? "rotate-90" : ""} name="open" />
        </button>
        <Link
          aria-current={file === undefined && path === within ? "true" : undefined}
          className={`${row} ${path === within ? "font-semibold" : ""}`}
          title={name}
          to={hrefOf({
            within: path,
            file: undefined,
            reach: false,
            around: undefined,
            source: undefined,
          })}
        >
          <Icon className="text-folder" name="folder" />
          <bdi className="truncate">{name}</bdi>
        </Link>
      </div>
      {isOpen && <Children path={path} {...props} />}
    </li>
  );
}

function Children({ path, ...props }: { path: string } & TreeProps) {
  const { loader, graphUrl, hrefOf, file } = props;
  const [answer, retry] = useLoaded<AnalysisGraphResponse>(loader, graphUrl(path));

  if (answer === undefined) {
    return <p className="py-0.5 pl-6 text-xs text-muted">Loading...</p>;
  }

  if (answer.kind === "error") {
    return (
      <p className="py-0.5 pl-6 text-xs text-muted">
        Could not be loaded.{" "}
        <button className="text-accent underline" onClick={retry} type="button">
          Try again
        </button>
      </p>
    );
  }

  const { nodes } = answer.value;

  return (
    <ul className={path === "" ? "" : "ml-2.5 border-l border-line pl-1.5"}>
      {nodes
        .filter(({ kind }) => kind === "folder")
        .map((node) => (
          <FolderRow key={node.path} {...props} path={node.path} />
        ))}
      {nodes.map(
        (node) =>
          node.kind === "file" && (
            <li className="flex pl-6" key={node.path}>
              <Link
                aria-current={node.id === file ? "true" : undefined}
                className={`${row} ${node.id === file ? "bg-accent-soft font-semibold" : ""}`}
                title={displayText(nameOf(node.path))}
                to={hrefOf({
                  within: path,
                  file: node.id,
                  reach: false,
                  around: undefined,
                  source: undefined,
                })}
              >
                <Icon className="text-muted" name="file" />
                <bdi className="truncate">{displayText(nameOf(node.path))}</bdi>
              </Link>
            </li>
          ),
      )}
      {wasCut(answer.value).nodes && (
        <li className="py-0.5 pl-6 text-xs text-muted">More than can be listed here</li>
      )}
    </ul>
  );
}

/** All folders and files, loaded folder by folder. */
export function Tree(props: TreeProps) {
  return (
    <nav aria-label="Folders and files" className="p-2 text-[13px]">
      <Children path="" {...props} />
    </nav>
  );
}
