import { type KeyObject, createPrivateKey } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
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
  const realPasswordFile = resolveExternalSecretPath(variableName, configuredPath, workspaceRoot);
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

/** A PEM private key file larger than this is refused before it is read. */
export const PRIVATE_KEY_FILE_MAX_BYTES = 16_384;
/** The smallest RSA modulus accepted (GitHub App keys are 2048-bit). */
export const PRIVATE_KEY_MIN_RSA_BITS = 2_048;

/**
 * Reads an RSA private key (PEM, multi-line, unencrypted) from an external
 * secret file named by an environment variable, with the same path rules as
 * readExternalSecretFile, and parses it once into a KeyObject. The PEM text
 * is not kept or returned.
 *
 * Error messages name only the variable and the rule that failed, never the
 * path, the file contents or the parser's own message.
 */
export function readExternalRsaPrivateKey(
  variableName: string,
  configuredPath: string | undefined,
  workspaceRoot: string = repositoryRoot,
): KeyObject {
  const realKeyFile = resolveExternalSecretPath(variableName, configuredPath, workspaceRoot);
  let size: number;

  try {
    const stats = statSync(realKeyFile);

    if (!stats.isFile()) {
      throw new Error("not a regular file");
    }

    size = stats.size;
  } catch {
    throw new Error(`${variableName} must refer to a readable external file.`);
  }

  if (size === 0) {
    throw new Error(`${variableName} must refer to a non-empty file.`);
  }

  if (size > PRIVATE_KEY_FILE_MAX_BYTES) {
    throw new Error(
      `${variableName} must refer to a file of at most ${PRIVATE_KEY_FILE_MAX_BYTES} bytes.`,
    );
  }

  let privateKey: KeyObject;

  try {
    privateKey = createPrivateKey({ key: readFileSync(realKeyFile), format: "pem" });
  } catch {
    throw new Error(`${variableName} must contain an unencrypted PEM private key.`);
  }

  if (privateKey.asymmetricKeyType !== "rsa") {
    throw new Error(`${variableName} must contain an RSA private key.`);
  }

  if ((privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < PRIVATE_KEY_MIN_RSA_BITS) {
    throw new Error(
      `${variableName} must contain an RSA key of at least ${PRIVATE_KEY_MIN_RSA_BITS} bits.`,
    );
  }

  return privateKey;
}

/**
 * The shared path rules: absolute, outside the repository workspace both as
 * written and after resolving symlinks. Returns the real path.
 */
function resolveExternalSecretPath(
  variableName: string,
  configuredPath: string | undefined,
  workspaceRoot: string,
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

  return realPasswordFile;
}
