/**
 * A drawing in the style of the map, for pages that have no map: no repository looks
 * like this, so it has no names and says nothing. The map's own code stays out of it,
 * and out of the first page that is loaded.
 */
const AREAS = [
  {
    hue: "blue",
    center: [211, 618],
    reach: "117 145 166 177 178 163 132 117 148 150 152 171 182 177 160 159 186 199 198 169",
    discs:
      "158,560,6 133,575,6 152,534,6 168,583,7 113,553,7 185,538,5 137,603,7 129,519,6 195,578,5 100,580,7 171,510,7 167,613,7 100,529,8 208,548,7 115,612,5 267,692,7 243,705,6 256,664,5 276,717,6 222,681,7 291,669,7 244,733,6 236,651,6 303,707,5 205,708,7 276,640,6 272,745,5 203,658,7 301,522,5 278,536,7 293,493,7 310,545,6 255,513,8 324,501,5 110,660,8",
    rings: "215,610,30",
  },
  {
    hue: "gold",
    center: [694, 198],
    reach: "190 202 204 177 114 112 157 180 200 201 185 169 161 158 154 143 140 155 167 185",
    discs: "600,120,6 655,90,6 770,110,6 840,180,7 560,190,6",
    rings: "625,200,36 715,165,24 735,245,40 820,270,26 650,290,22 560,265,20",
  },
  {
    hue: "coral",
    center: [737, 655],
    reach: "154 150 169 164 84 109 155 155 114 84 120 170 169 88 113 145 142 116 166 170",
    discs: "640,610,31 745,560,17 845,610,20 760,670,15 690,745,21 830,730,16",
    rings: "",
  },
] as const;
const HUB = [470, 400, 34] as const;

const discsOf = (text: string) =>
  text === "" ? [] : text.split(" ").map((disc) => disc.split(",").map(Number) as Disc);
type Disc = [x: number, y: number, r: number];

/** A smooth closed line at these distances from the center, one for each direction. */
function shape([x, y]: readonly [number, number], reach: readonly number[], more: number): string {
  const points = reach.map((far, index) => {
    const angle = (index / reach.length) * 2 * Math.PI;
    return [x + Math.cos(angle) * (far + more), y + Math.sin(angle) * (far + more)] as const;
  });
  const at = (index: number) => points[(index + points.length) % points.length] ?? [x, y];
  const round = (value: number) => value.toFixed(0);
  const parts = points.map((_, index) => {
    const [before, from, to, after] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    return `C${round(from[0] + (to[0] - before[0]) / 6)} ${round(from[1] + (to[1] - before[1]) / 6)} ${round(to[0] - (after[0] - from[0]) / 6)} ${round(to[1] - (after[1] - from[1]) / 6)} ${round(to[0])} ${round(to[1])}`;
  });
  return `M${round(at(0)[0])} ${round(at(0)[1])}${parts.join("")}`;
}

/** From one disc to the edge of another, through a point that a whole bundle shares. */
function thread([x, y, r]: Disc, gate: readonly [number, number], to: readonly number[]): string {
  const [tx = 0, ty = 0, tr = 0] = to;
  const angle = Math.atan2(gate[1] - y, gate[0] - x);
  const end = Math.atan2(gate[1] - ty, gate[0] - tx);
  return `M${(x + Math.cos(angle) * r).toFixed(1)} ${(y + Math.sin(angle) * r).toFixed(1)}Q${gate[0]} ${gate[1]} ${(tx + Math.cos(end) * (tr + 6)).toFixed(1)} ${(ty + Math.sin(end) * (tr + 6)).toFixed(1)}`;
}

const [blue, gold, coral] = AREAS;
const [main, ...others] = discsOf(coral.discs);
const LINES = [
  {
    hue: "blue",
    path: discsOf(blue.discs)
      .map((disc) => thread(disc, [390, 455], HUB))
      .join(""),
  },
  {
    hue: "gold",
    path: [...discsOf(gold.rings), ...discsOf(gold.discs)]
      .map((disc) => thread(disc, [545, 340], HUB))
      .join(""),
  },
  {
    hue: "coral",
    path: main ? others.map((disc) => thread(main, [735, 640], disc)).join("") : "",
  },
  { hue: "hub", path: main ? thread([...HUB], [530, 520], main) : "" },
];

export function Constellation({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`constellation ${className}`}
      focusable="false"
      viewBox="20 0 960 830"
    >
      <defs>
        {[...AREAS.map(({ hue }) => hue), "hub"].map((hue) => (
          <radialGradient className={`hue-${hue}`} id={`sky-${hue}`} key={hue}>
            <stop offset="0" stopColor="var(--hue)" stopOpacity="var(--glow)" />
            <stop offset="1" stopColor="var(--hue)" stopOpacity="0" />
          </radialGradient>
        ))}
      </defs>
      {AREAS.map(({ hue, center, reach, discs, rings }) => {
        const far = reach.split(" ").map(Number);
        return (
          <g className={`constellation-area hue-${hue}`} key={hue}>
            <path className="constellation-ground" d={shape(center, far, 0)} />
            {[20, 42, 68].map((more, index) => (
              <path
                className="constellation-contour"
                d={shape(center, far, more)}
                key={more}
                opacity={0.3 - index * 0.09}
              />
            ))}
            {discsOf(rings).map(([x, y, r]) => (
              <g key={`${x} ${y}`}>
                <circle className="constellation-ring" cx={x} cy={y} r={r} />
                {[0, 1, 2, 3, 4].slice(0, Math.ceil(r / 8)).map((dot) => (
                  <circle
                    cx={x + Math.cos(dot * 2.4) * r * 0.5}
                    cy={y + Math.sin(dot * 2.4) * r * 0.5}
                    fill="var(--hue)"
                    key={dot}
                    r="2.4"
                  />
                ))}
              </g>
            ))}
            {discsOf(discs).map(([x, y, r]) => (
              <g key={`${x} ${y}`}>
                {r > 12 && <circle cx={x} cy={y} fill={`url(#sky-${hue})`} r={r * 2.2} />}
                <circle cx={x} cy={y} fill="var(--hue)" r={r} />
              </g>
            ))}
          </g>
        );
      })}
      <g className="constellation-lines">
        {LINES.map(({ hue, path }) => (
          <path className={`hue-${hue}`} d={path} key={hue} />
        ))}
      </g>
      <g className="constellation-area hue-hub">
        <circle cx={HUB[0]} cy={HUB[1]} fill="url(#sky-hub)" r="110" />
        <circle cx={HUB[0]} cy={HUB[1]} fill="var(--hue)" r={HUB[2]} />
      </g>
    </svg>
  );
}
