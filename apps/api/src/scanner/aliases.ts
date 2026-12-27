import { type Code, K, childrenOf } from "./code.js";
import { folderOf, joinPath } from "./configs.js";

/**
 * Short names for folders that are written down in the settings of a build tool,
 * such as `resolve.alias` of Vite. The settings are read, never run.
 */

export interface BuildSettings {
  /** The folder of the settings. */
  folder: string;
  /** The longest name first. */
  aliases: readonly { name: string; target: string }[];
  /** Paths that the development server sends on under another name. */
  rewrites: readonly string[];
}

const SETTINGS =
  /(^|\/)(vite|vitest|webpack|craco|rsbuild)(\.[\w-]+)*\.config\.[cm]?[jt]s$|(^|\/)config-overrides\.js$/;
export const isBuildSettings = (path: string) => SETTINGS.test(path);

const isCode = (value: unknown): value is Code =>
  Array.isArray(value) && typeof value[0] === "number";

function* propertiesNamed(code: Code, name: string): Generator<Code> {
  if (code[0] === K.Obj) {
    for (const [key, inner] of code[3] as [unknown, unknown][]) {
      if (key === name && isCode(inner)) yield inner;
    }
  }
  for (const part of childrenOf(code)) yield* propertiesNamed(part, name);
}

/** The folder that `path.resolve(__dirname, "src")` stands for. Undefined: not known. */
function pathOf(code: unknown, folder: string): string | undefined {
  if (!isCode(code)) return undefined;
  switch (code[0]) {
    case K.Str: {
      const text = code[1] as string;
      return joinPath(text.startsWith("/") ? folder : folder, text.replace(/^\/+/, ""));
    }
    case K.Id:
      return code[1] === "__dirname" ? folder : undefined;
    case K.Member:
      if ((code[1] as Code)[0] === K.Meta && code[2] === "dirname") return folder;
      return code[2] === "pathname" ? pathOf(code[1], folder) : undefined;
    case K.New: {
      const [first, base] = code[4] as Code[];
      return base?.[0] === K.Member && base[2] === "url" ? pathOf(first, folder) : undefined;
    }
    case K.Call: {
      const callee = code[3] as Code;
      const name = (callee[0] === K.Member ? callee[2] : callee[1]) as string;
      const values = code[4] as Code[];
      if (name === "fileURLToPath") return pathOf(values[0], folder);
      if (name === "cwd") return folder;
      if (name !== "resolve" && name !== "join") return undefined;
      let at: string | undefined = folder;
      for (const value of values) {
        if (at === undefined) return undefined;
        at = pathOf(value, at);
      }
      return at;
    }
    default:
      return undefined;
  }
}

export function readBuildSettings(path: string, code: readonly Code[]): BuildSettings {
  const folder = folderOf(path);
  const aliases = new Map<string, string>();
  const rewrites = new Set<string>();
  const add = (name: unknown, target: unknown) => {
    const known = pathOf(target, folder);
    const text = typeof name === "string" ? name : isCode(name) && name[0] === K.Str ? name[1] : "";
    const clean = (text as string).replace(/\/?\*?$/, "").replace(/\$$/, "");
    if (clean !== "" && known !== undefined && aliases.size < 200) aliases.set(clean, known);
  };

  for (const alias of propertiesNamed([K.Block, code], "alias")) {
    if (alias[0] === K.Obj) {
      for (const [name, target] of alias[3] as [unknown, unknown][]) add(name, target);
    } else if (alias[0] === K.Arr) {
      for (const one of alias[1] as unknown[]) {
        if (!isCode(one) || one[0] !== K.Obj) continue;
        const props = new Map((one[3] as [unknown, unknown][]).map(([key, value]) => [key, value]));
        add(props.get("find"), props.get("replacement"));
      }
    }
  }

  for (const proxy of propertiesNamed([K.Block, code], "proxy")) {
    if (proxy[0] !== K.Obj) continue;
    for (const [name, target] of proxy[3] as [unknown, unknown][]) {
      const isRenamed =
        isCode(target) &&
        target[0] === K.Obj &&
        (target[3] as [unknown][]).some(([key]) => key === "rewrite" || key === "pathRewrite");
      if (typeof name === "string" && name.startsWith("/") && isRenamed) rewrites.add(name);
    }
  }

  return {
    folder,
    aliases: [...aliases]
      .map(([name, target]) => ({ name, target }))
      .sort((a, b) => b.name.length - a.name.length),
    rewrites: [...rewrites],
  };
}
