/** Written in capitals, because that is how people know them. */
const SHORT: ReadonlySet<string> = new Set(["ai", "api", "cli", "css", "html", "mern", "ui"]);

/**
 * "octo/apex-gym" is "Apex Gym" of octo: a name as a person would write it, made from the address
 * alone. Nothing is guessed: a word that was written without a gap stays one word.
 */
export function projectName(address: string): { title: string; owner: string } {
  const slash = address.indexOf("/");
  if (slash === -1) return { title: address, owner: "" };
  const name = address.slice(slash + 1);
  const words = name.split(/[-_]+/).filter((word) => word !== "");
  const title = words
    .map((word) =>
      SHORT.has(word.toLowerCase())
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
  return { title: title === "" ? name : title, owner: address.slice(0, slash) };
}
