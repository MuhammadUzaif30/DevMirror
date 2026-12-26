/** Drawn here: small, and in the color of the text around them. None of them says anything alone. */
const PATHS = {
  folder:
    "M1.75 4.25c0-.83.67-1.5 1.5-1.5h3l1.5 1.75h5c.83 0 1.5.67 1.5 1.5v6c0 .83-.67 1.5-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5z",
  file: "M4 1.75h5l3.25 3.25v8.5c0 .41-.34.75-.75.75H4a.75.75 0 0 1-.75-.75v-11c0-.41.34-.75.75-.75zM9 1.75V5h3.25",
  back: "M9.5 3.5 5 8l4.5 4.5",
  close: "M4 4l8 8M12 4l-8 8",
  open: "M6.5 3.5 11 8l-4.5 4.5",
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
      strokeWidth="1.5"
      viewBox="0 0 16 16"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
