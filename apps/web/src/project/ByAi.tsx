/** Who says so. Without it, a guess would look like a fact. */
export function ByAi({ what }: { what?: string | undefined }) {
  return <span className="dp-ai">{what === undefined ? "Written" : `${what} written`} by AI</span>;
}
