import { useState } from "react";
import { usePathname } from "../navigation";
import ProjectPage from "./ProjectPage";
import { sampleNames, sampleSource } from "./sample";

/** Development only: /sample/thumbify and its neighbours, without a login. */
export function SamplePage() {
  const key = usePathname().split("/")[2] ?? "";
  const [source] = useState(() => sampleSource(key));
  return source ? (
    <ProjectPage source={source} />
  ) : (
    <ul className="p-8">
      {sampleNames.map((name) => (
        <li key={name}>
          <a className="underline" href={`/sample/${name}`}>
            {name}
          </a>
        </li>
      ))}
    </ul>
  );
}
