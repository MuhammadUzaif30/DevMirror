/** Small, and in the color of the text around them. None of them says anything alone. */
const PATHS = {
  lock: "M4 7.25h8v6H4zM5.75 7.25V5a2.25 2.25 0 0 1 4.5 0v2.25",
  list: "M2.5 4h1M6 4h7.5M2.5 8h1M6 8h7.5M2.5 12h1M6 12h7.5",
  close: "M4 4l8 8M12 4l-8 8",
  plus: "M8 3.5v9M3.5 8h9",
  minus: "M3.5 8h9",
  crack: "M9 1.75 6.25 6.5l3 2-3 5.75",
  grip: "M13.5 7.5l-6 6M13.5 11.5l-2 2",
  down: "M4 6.25 8 10.25l4-4",
  undo: "M5.5 3 2.5 6l3 3M2.5 6H10a3.5 3.5 0 0 1 0 7H6.5",
  play: "M5 3.250v9.500l7.500-4.750z",
  pause: "M5.250 3.500v9M10.750 3.500v9",
  help: "M5.75 6.25a2.25 2.25 0 1 1 3.4 1.95C8.4 8.65 8 9 8 9.75M8 12.25v.01",
  back: "M9.5 3.5 5 8l4.5 4.5",
} as const;

export function Icon({ name, className = "" }: { name: keyof typeof PATHS; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`size-4 shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.5}
      viewBox="0 0 16 16"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
