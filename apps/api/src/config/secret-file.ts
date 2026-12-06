import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root, which secret files must stay outside of. */
export const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

export function isPathInside(parent: string, candidate: string): boolean {
  const pathFromParent = relative(resolve(parent), resolve(candidate));

  return (
    pathFromParent === "" ||
    (pathFromParent !== ".." &&
      !pathFromParent.startsWith(".." + sep) &&
      !isAbsolute(pathFromParent))
  );
}

/**
 * Reads a password from an external secret file named by an environment
 * variable (for example DATABASE_PASSWORD_FILE).
 *
 * The path must be absolute and must stay outside the repository workspace,
 * both as written and after resolving symlinks, because the workspace is
 * bind-mounted into development containers. Trailing line breaks are removed.
 *
 * Error messages name only the variable, never the path or the file contents.
 */
export function readExternalSecretFile(
  variableName: string,
  configuredPath: string | undefined,
  workspaceRoot: string = repositoryRoot,
): string {
  const passwordFile = configuredPath?.trim();

  if (!passwordFile || !isAbsolute(passwordFile)) {
    throw new Error(`${variableName} must be an absolute path to an external secret file.`);
  }

  const resolvedPasswordFile = resolve(passwordFile);
  const resolvedWorkspaceRoot = resolve(workspaceRoot);

  if (isPathInside(resolvedWorkspaceRoot, resolvedPasswordFile)) {
    throw new Error(`${variableName} must point outside the repository workspace.`);
  }

  let realPasswordFile: string;

  try {
    realPasswordFile = realpathSync(resolvedPasswordFile);
  } catch {
    throw new Error(`${variableName} must refer to a readable external file.`);
  }

  if (isPathInside(resolvedWorkspaceRoot, realPasswordFile)) {
    throw new Error(`${variableName} must point outside the repository workspace.`);
  }

  let password: string;

  try {
    password = readFileSync(realPasswordFile, "utf8").replace(/[\r\n]+$/, "");
  } catch {
    throw new Error(`${variableName} must refer to a readable external file.`);
  }

  if (!password) {
    throw new Error(`${variableName} must refer to a non-empty file.`);
  }

  return password;
}
