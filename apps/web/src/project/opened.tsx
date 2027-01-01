import { act, render } from "@testing-library/react";
import ProjectPage from "./ProjectPage";
import type { ProjectSource } from "./source";

/**
 * For tests: shows a project and waits until its data has arrived and is on the page.
 * It waits for the loading itself and not for a clock. The first time in a test file is the
 * slowest by far, because the samples are large, and a busy computer makes it slower still.
 */
export async function renderProject(source: ProjectSource) {
  const loading: Promise<unknown>[] = [];
  const watched =
    <T,>(load: () => Promise<T>) =>
    () => {
      const answer = load();
      loading.push(answer);
      return answer;
    };
  const view = render(
    <ProjectPage
      source={{
        ...source,
        load: watched(source.load),
        loadPersonal: watched(source.loadPersonal),
      }}
    />,
  );
  await act(async () => void (await Promise.allSettled(loading)));
  return view;
}
