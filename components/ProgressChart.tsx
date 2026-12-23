// Progress charts drawn as plain inline SVG on the SERVER: no chart library, no client
// JavaScript, tiny pages. Reusable: the student dashboard passes one student's numbers;
// the teacher's student page passes any student's, and the class chart reuses LineChart.
//
//   <ProgressChart points={...} averages={[{ title: "Average per subject", rows: [...] }]} />
//
// `points`   = one dot per finished test (score %, oldest first), joined by a line with a soft
//              area under it. A hollow dot means "provisional" (a teacher still has to confirm a mark).
//              A dashed guide marks the average; the latest dot is highlighted.
// `averages` = lists of horizontal bars, e.g. average % per subject / per topic.
//
// Colours live ONLY in the `.chart-*` classes of app/globals.css (variables, both themes).
import { describeLine, formatChartDate, meanPercent, spansYears } from "@/lib/progress";
import type { AverageRow, ChartPoint } from "@/lib/progress";

type Props = {
  points: ChartPoint[];
  averages?: { title: string; rows: AverageRow[] }[];
  title?: string;
  /** Needed only if two charts are on one page (keeps the SVG ids unique). */
  idPrefix?: string;
  /** What to say when there is nothing to draw (the default is written for students). */
  emptyText?: string;
};

// Geometry of the line chart (SVG units; the picture scales to the page width).
const W = 640;
const H = 252;
const LEFT = 48;
const RIGHT = 22;
const TOP = 24;
const BOTTOM = 34;
const PLOT_W = W - LEFT - RIGHT;
const PLOT_H = H - TOP - BOTTOM;
const MAX_POINTS = 60; // draw the most recent 60 tests; older ones still count in the averages
const MAX_BARS = 15;
const GRID = [0, 25, 50, 75, 100];

const yOf = (percent: number) => TOP + PLOT_H * (1 - percent / 100);
const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The key under a chart: a small sample of each mark, then what it means. */
export type LegendItem = { kind: "dot" | "hollow" | "dash" | "column" | "column-hollow"; text: string };

export function ChartLegend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="chart-legend">
      {items.map((item) => (
        <li key={item.text}>
          <span className={`chart-key chart-key-${item.kind}`} aria-hidden="true" />
          {item.text}
        </li>
      ))}
    </ul>
  );
}

/** A friendly empty state: a faint sketch of a chart and one sentence. */
export function ChartEmpty({ text }: { text: string }) {
  return (
    <div className="chart-empty">
      <svg viewBox="0 0 240 90" className="chart-empty-art" aria-hidden="true" focusable="false">
        {[15, 45, 75].map((y) => (
          <line key={y} x1={8} x2={232} y1={y} y2={y} className="chart-grid" />
        ))}
        <path d="M12 68 C 50 62, 70 30, 105 42 S 160 66, 228 20" className="chart-ghost" />
        {[
          [12, 68],
          [105, 42],
          [228, 20],
        ].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r={5} className="chart-ghost-dot" />
        ))}
      </svg>
      <p className="muted">{text}</p>
    </div>
  );
}

/**
 * The line chart. Exported so the teacher's class chart can draw its own line the same way.
 * `averagePercent`: the dashed guide. Left out = the plain average of the dots; null = no guide.
 */
export function LineChart({
  points,
  id,
  title = "Score per finished test",
  averagePercent,
  averageLabel = "average",
}: {
  points: ChartPoint[];
  id: string;
  title?: string;
  averagePercent?: number | null;
  averageLabel?: string;
}) {
  const shown = points.slice(-MAX_POINTS);
  const xOf = (i: number) => (shown.length === 1 ? LEFT + PLOT_W / 2 : LEFT + (PLOT_W * i) / (shown.length - 1));
  const latest = shown[shown.length - 1];
  const average = averagePercent === undefined ? meanPercent(points) : averagePercent;
  const withYear = spansYears(shown);

  // Dates under the first, middle and last dot.
  const labelled = [...new Set([0, Math.floor((shown.length - 1) / 2), shown.length - 1])];

  const linePoints = shown.map((p, i) => `${xOf(i)},${yOf(p.percent)}`).join(" ");
  // The area: along the line, then down to the 0% axis and back.
  const areaPath = `M${xOf(0)},${yOf(0)} ${shown.map((p, i) => `L${xOf(i)},${yOf(p.percent)}`).join(" ")} L${xOf(shown.length - 1)},${yOf(0)} Z`;
  const latestY = yOf(latest.percent);

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`${title}. ${describeLine(points, average)}`}>
        <defs>
          {/* The soft fill under the line: a gradient from the chart colour to nothing (the colours are in the CSS classes). */}
          <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="chart-stop-top" />
            <stop offset="1" className="chart-stop-bottom" />
          </linearGradient>
        </defs>

        {GRID.map((g) => (
          <g key={g}>
            <line x1={LEFT} x2={W - RIGHT} y1={yOf(g)} y2={yOf(g)} className={g === 0 ? "chart-grid chart-baseline" : "chart-grid"} />
            <text x={LEFT - 8} y={yOf(g) + 4} textAnchor="end" className="chart-axis">{g}%</text>
          </g>
        ))}

        {shown.length > 1 && <path d={areaPath} fill={`url(#${id}-fill)`} className="chart-area" />}

        {average !== null && shown.length > 1 && (
          <g>
            <line x1={LEFT} x2={W - RIGHT} y1={yOf(average)} y2={yOf(average)} className="chart-class-average" />
            <text x={LEFT + 8} y={average > 88 ? yOf(average) + 15 : yOf(average) - 6} className="chart-axis chart-halo-text">{`${averageLabel} ${average}%`}</text>
          </g>
        )}

        {shown.length > 1 && <polyline className="chart-line" fill="none" pathLength={1} points={linePoints} />}

        {shown.map((p, i) => {
          const isLatest = i === shown.length - 1;
          return (
            <g key={p.id} className="chart-point">
              {/* Hover text (native tooltip, no JavaScript): date, test and score. */}
              <title>{`${formatChartDate(p.at, true)}: ${p.label} - ${p.percent}%${p.provisional ? " (provisional)" : ""}`}</title>
              <circle cx={xOf(i)} cy={yOf(p.percent)} r={14} className="chart-hit" />
              {isLatest && <circle cx={xOf(i)} cy={yOf(p.percent)} r={13} className="chart-halo" />}
              <circle cx={xOf(i)} cy={yOf(p.percent)} r={isLatest ? 7 : 5.5} className={p.provisional ? "chart-dot chart-dot-provisional" : "chart-dot"} />
            </g>
          );
        })}

        {/* The latest score, written next to its dot (below it when the dot is near the top). */}
        <text
          x={xOf(shown.length - 1)}
          y={latestY < TOP + 14 ? latestY + 25 : latestY - 14}
          textAnchor={shown.length > 1 ? "end" : "middle"}
          className="chart-value chart-halo-text"
        >
          {`${latest.percent}%`}
        </text>

        {labelled.map((i) => (
          <text key={i} x={xOf(i)} y={H - 9} textAnchor={i === 0 && shown.length > 1 ? "start" : i === shown.length - 1 && shown.length > 1 ? "end" : "middle"} className="chart-axis">
            {formatChartDate(shown[i].at, withYear)}
          </text>
        ))}
      </svg>

      {/* The same numbers as a table for screen readers (kept off-screen, no layout cost). */}
      {/* The class is on a wrapper: a table ignores width: 1px, and it made the page wider than a phone screen. */}
      <div className="chart-sr-only">
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Test</th>
              <th scope="col">Score</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id}>
                <td>{formatChartDate(p.at, true)}</td>
                <td>{p.label}</td>
                <td>{`${p.percent}%${p.provisional ? " (provisional)" : ""}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Horizontal bars, one row per subject / topic: the name on top (it can be long, even on a phone), the bar below. */
function AverageBars({ rows, id }: { rows: AverageRow[]; id: string }) {
  const rowH = 46;
  const shown = rows.slice(0, MAX_BARS);

  return (
    <svg viewBox={`0 0 ${W} ${shown.length * rowH}`} className="chart" role="img" aria-label={`Average scores: ${shown.map((r) => `${r.label} ${r.percent}%`).join(", ")}`} id={id}>
      {shown.map((r, i) => (
        <g key={r.label} transform={`translate(0 ${i * rowH})`}>
          <title>{`${r.label}: ${r.percent}% average over ${r.count} test${r.count === 1 ? "" : "s"}`}</title>
          <text x={2} y={16} className="chart-label">{shorten(r.label, 40)}</text>
          <text x={W - 2} y={16} textAnchor="end">
            <tspan className="chart-axis">{`${r.count} test${r.count === 1 ? "" : "s"}  `}</tspan>
            <tspan className="chart-value">{`${r.percent}%`}</tspan>
          </text>
          <rect x={2} y={24} width={W - 4} height={12} rx={6} className="chart-bar-bg" />
          <rect x={2} y={24} width={Math.max(0, ((W - 4) * r.percent) / 100)} height={12} rx={6} className="chart-bar" />
        </g>
      ))}
    </svg>
  );
}

export function ProgressChart({
  points,
  averages = [],
  title = "Your progress",
  idPrefix = "progress",
  emptyText = "Nothing to show yet. Finish a test and your scores will appear here.",
}: Props) {
  const average = meanPercent(points);
  const latest = points[points.length - 1];
  const hasProvisional = points.some((p) => p.provisional);

  return (
    <section className="card section chart-card">
      <h2>{title}</h2>
      {points.length === 0 ? (
        <ChartEmpty text={emptyText} />
      ) : (
        <>
          <ul className="chart-stats">
            <li>
              <strong>{average}%</strong>
              <span>average</span>
            </li>
            <li>
              <strong>{latest.percent}%</strong>
              <span>latest</span>
            </li>
            <li>
              <strong>{points.length}</strong>
              <span>{`finished test${points.length === 1 ? "" : "s"}`}</span>
            </li>
          </ul>
          <LineChart points={points} id={`${idPrefix}-line`} averagePercent={average} />
          <ChartLegend
            items={[
              { kind: "dot", text: "A finished test (score %)" },
              ...(hasProvisional ? [{ kind: "hollow" as const, text: "Provisional: a teacher still has to confirm a mark" }] : []),
              ...(points.length > 1 ? [{ kind: "dash" as const, text: "Your average" }] : []),
            ]}
          />
          {averages
            .filter((group) => group.rows.length > 0)
            .map((group, i) => (
              <div key={group.title}>
                <h3>{group.title}</h3>
                <AverageBars rows={group.rows} id={`${idPrefix}-avg-${i}`} />
                {group.rows.length > MAX_BARS && <p className="muted chart-note">…and {group.rows.length - MAX_BARS} more.</p>}
              </div>
            ))}
        </>
      )}
    </section>
  );
}
