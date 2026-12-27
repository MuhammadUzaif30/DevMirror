import { useEffect, useMemo, useRef, useState } from "react";
import { count, displayText } from "../analysis-text";
import { CodeView } from "./CodeView";
import type { FileRole } from "./flows";
import { Icon } from "./icons";
import { groupFiles, isDocument } from "./inventory";
import { fileName } from "./model";
import type { OverviewState } from "./use-overview";

function File({
  file,
  isOpen,
  onToggle,
  state: { data, source },
}: {
  file: FileRole;
  isOpen: boolean;
  onToggle: () => void;
  state: OverviewState;
}) {
  const { detail, fileId, path, reason } = file;
  const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  return (
    <li>
      <button
        aria-expanded={isOpen}
        className="dp-inventory-file"
        data-file={path}
        onClick={onToggle}
        title={displayText(path)}
        type="button"
      >
        <span className="dp-inventory-name">
          <strong>{displayText(fileName(path))}</strong>
          {detail !== null && <span>{displayText(detail)}</span>}
        </span>
        {folder !== "" && <span className="dp-path">{displayText(folder)}</span>}
        <span className="dp-inventory-reason">{displayText(reason)}</span>
      </button>
      {isOpen && (
        <div className="dp-inventory-code">
          <CodeView
            commitSha={data.overview.commitSha}
            isWhole
            place={{ fileId, path, startLine: 1, endLine: 1 }}
            source={source}
          />
        </div>
      )}
    </li>
  );
}

function Group({
  name,
  files,
  empty,
  note,
  isOpen,
  onToggle,
  opened,
  onFile,
  state,
}: {
  name: string;
  files: readonly FileRole[];
  empty: string;
  note?: string | undefined;
  isOpen: boolean;
  onToggle: () => void;
  opened: string | undefined;
  onFile: (path: string) => void;
  state: OverviewState;
}) {
  return (
    <section aria-label={name} className="dp-inventory-group">
      <h3>
        <button aria-expanded={isOpen} onClick={onToggle} type="button">
          <Icon className={isOpen ? "" : "-rotate-90"} name="down" />
          <span className="grow text-left">{name}</span>{" "}
          <span className="dp-count">{files.length}</span>
        </button>
      </h3>
      {isOpen && (
        <>
          {files.length === 0 && <p className="dp-inventory-note">{empty}</p>}
          {files.length > 0 && (
            <ul>
              {files.map((file) => (
                <File
                  file={file}
                  isOpen={opened === file.path}
                  key={file.path}
                  onToggle={() => onFile(file.path)}
                  state={state}
                />
              ))}
            </ul>
          )}
          {note !== undefined && <p className="dp-inventory-note">{note}</p>}
        </>
      )}
    </section>
  );
}

/**
 * The files that take no part in a request. They are a list, not a part of the map: it would
 * look as if they were connected to something.
 */
export function Inventory({
  state,
  path,
  onClose,
}: {
  state: OverviewState;
  /** The file that somebody asked for. */
  path: string | undefined;
  onClose: () => void;
}) {
  const { data, map } = state;
  const groups = useMemo(() => groupFiles(map.others), [map]);
  const keyOf = (wanted: string | undefined) =>
    map.tests.some((file) => file.path === wanted)
      ? "tests"
      : groups.find(({ files }) => files.some((file) => file.path === wanted))?.key;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const first = keyOf(path);
    return new Set(first === undefined ? [] : [first]);
  });
  const [opened, setOpened] = useState(path);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    const own = root.current;
    if (!own) return;
    const file =
      path === undefined
        ? null
        : own.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`);
    file?.scrollIntoView?.({ block: "start" });
    (file ?? own).focus({ preventScroll: true });
  }, [path]);

  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setOpen(next);
  };
  const common = {
    opened,
    onFile: (one: string) => setOpened(opened === one ? undefined : one),
    state,
  };
  const limit = data.overview.limits.find(({ list }) => list === "roles");

  return (
    <aside
      aria-label="Repository inventory"
      className="dp-inventory"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      ref={root}
      tabIndex={-1}
    >
      <header>
        <div className="grow">
          <h2>Repository inventory</h2>
          <p>Files of this repository that have no dot on the map, and why.</p>
        </div>
        <button
          aria-label="Close the inventory"
          className="dp-round"
          onClick={onClose}
          type="button"
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="dp-inventory-list">
        <Group
          {...common}
          empty="No test files were found in this repository."
          files={map.tests}
          isOpen={open.has("tests")}
          name="Tests"
          note={
            map.tests.length > 0
              ? "These files were found. What they cover is not measured."
              : undefined
          }
          onToggle={() => toggle("tests")}
        />
        <h2 className="dp-inventory-head">
          Other files <span className="dp-count">{map.others.length}</span>
        </h2>
        {groups.map(({ files, key, name }) => (
          <Group
            {...common}
            empty="No files."
            files={files}
            isOpen={open.has(key)}
            key={key}
            name={name}
            note={
              key === "rest" && !files.some(isDocument)
                ? "Only code files are classified for now, so documentation is not listed."
                : undefined
            }
            onToggle={() => toggle(key)}
          />
        ))}
        {limit && (
          <p className="dp-inventory-note">
            Only {limit.shown.toLocaleString()} of {count(limit.total, "file")} were classified.
          </p>
        )}
      </div>
    </aside>
  );
}
