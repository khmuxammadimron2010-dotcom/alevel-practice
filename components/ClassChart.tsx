// The MAIN CLASS CHART for the teacher: how the whole class is doing over time, and how each student
// compares. Plain inline SVG drawn on the server (no chart library, no client JavaScript).
//
//   1. A line: the class average % per day (the same line drawing as the student's own chart).
//   2. Side-by-side columns: every student's average %, best first. A dashed outline = provisional
//      (a teacher still has to confirm some mark). A dashed line marks the class average.
//
// Only finished ('done') tests are in the numbers; lib/class-progress.ts works them out.
import type { ChartPoint } from "@/lib/progress";
import { roundedTopBar } from "@/lib/progress";
import type { StudentSummary } from "@/lib/class-progress";
import { ChartEmpty, ChartLegend, LineChart } from "./ProgressChart";

type Props = {
  title: string;
  points: ChartPoint[]; // class average per day
  students: StudentSummary[];
  averagePercent: number | null; // class average
  idPrefix?: string;
};

// Geometry of the column chart (SVG units; the picture scales to the page width).
const W = 640;
const LEFT = 48;
const RIGHT = 22;
const TOP = 24;
const PLOT_H = 190;
const PLOT_W = W - LEFT - RIGHT;
const MAX_COLUMNS = 40; // the table below lists everybody; the picture shows the first 40
const LABEL_ON_TOP_MAX = 20; // write each score above its column when there are at most this many
const FLAT_NAMES_MAX = 6; // with few students the names are written flat; with more they are slanted to fit

const yOf = (percent: number) => TOP + PLOT_H * (1 - percent / 100);
const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function StudentColumns({ students, averagePercent, id }: { students: StudentSummary[]; averagePercent: number | null; id: string }) {
  const shown = students.slice(0, MAX_COLUMNS);
  const slot = PLOT_W / shown.length;
  const barW = Math.min(36, slot * 0.7);
  const floor = TOP + PLOT_H;
  const flat = shown.length <= FLAT_NAMES_MAX;
  const H = floor + (flat ? 34 : 106); // room for the names under the columns

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="chart"
      role="img"
      aria-label={`Average score of each student${averagePercent !== null ? ` (class average ${averagePercent}%)` : ""}: ${shown.map((s) => `${s.name} ${s.averagePercent}%`).join(", ")}`}
      id={id}
    >
      {[0, 25, 50, 75, 100].map((g) => (
        <g key={g}>
          <line x1={LEFT} x2={W - RIGHT} y1={yOf(g)} y2={yOf(g)} className={g === 0 ? "chart-grid chart-baseline" : "chart-grid"} />
          <text x={LEFT - 8} y={yOf(g) + 4} textAnchor="end" className="chart-axis">{g}%</text>
        </g>
      ))}

      {shown.map((s, i) => {
        const percent = s.averagePercent ?? 0;
        const x = LEFT + slot * i + (slot - barW) / 2;
        const height = Math.max(2, (PLOT_H * percent) / 100);
        return (
          <g key={s.id}>
            <path d={roundedTopBar(x, floor - height, barW, height, 6)} className={s.provisional ? "chart-bar chart-col chart-bar-provisional" : "chart-bar chart-col"}>
              {/* Hover text (native tooltip, no JavaScript). */}
              <title>{`${s.name}: ${percent}% average over ${s.testsFinished} test${s.testsFinished === 1 ? "" : "s"}${s.provisional ? " (provisional)" : ""}`}</title>
            </path>
            {shown.length <= LABEL_ON_TOP_MAX && (
              <text x={x + barW / 2} y={floor - height - 6} textAnchor="middle" className="chart-value chart-value-small">{`${percent}%`}</text>
            )}
            {flat ? (
              <text x={x + barW / 2} y={floor + 20} textAnchor="middle" className="chart-axis">{shorten(s.name, 14)}</text>
            ) : (
              <text transform={`translate(${x + barW / 2} ${floor + 14}) rotate(-45)`} textAnchor="end" className="chart-axis">
                {shorten(s.name, 13)}
              </text>
            )}
          </g>
        );
      })}

      {/* The dashed class-average guide is drawn over the columns, with a pale line under it so it shows on them too. */}
      {averagePercent !== null && (
        <g>
          <line x1={LEFT} x2={W - RIGHT} y1={yOf(averagePercent)} y2={yOf(averagePercent)} className="chart-class-average-halo" />
          <line x1={LEFT} x2={W - RIGHT} y1={yOf(averagePercent)} y2={yOf(averagePercent)} className="chart-class-average" />
          <text x={W - RIGHT} y={averagePercent > 88 ? yOf(averagePercent) + 15 : yOf(averagePercent) - 6} textAnchor="end" className="chart-axis chart-halo-text">{`Class average ${averagePercent}%`}</text>
        </g>
      )}
    </svg>
  );
}

export function ClassChart({ title, points, students, averagePercent, idPrefix = "class" }: Props) {
  // Students with at least one finished test, best average first.
  const withAverage = students
    .filter((s) => s.averagePercent !== null)
    .sort((a, b) => (b.averagePercent ?? 0) - (a.averagePercent ?? 0) || a.name.localeCompare(b.name));
  const hasProvisional = points.some((p) => p.provisional);
  const columnsProvisional = withAverage.some((s) => s.provisional);

  return (
    <section className="card section chart-card">
      <h2>{title}</h2>
      {points.length === 0 ? (
        <ChartEmpty text="No finished tests in this class yet. The chart appears when students finish tests and they are marked." />
      ) : (
        <>
          <h3>Class average over time</h3>
          <LineChart points={points} id={`${idPrefix}-line`} title="Class average per day" averagePercent={averagePercent} averageLabel="class average" />
          <ChartLegend
            items={[
              { kind: "dot", text: "One day: average score % of the tests finished that day" },
              ...(hasProvisional ? [{ kind: "hollow" as const, text: "Provisional" }] : []),
              ...(averagePercent !== null ? [{ kind: "dash" as const, text: "Class average (all tests)" }] : []),
            ]}
          />

          <h3>Each student&apos;s average</h3>
          <StudentColumns students={withAverage} averagePercent={averagePercent} id={`${idPrefix}-students`} />
          <ChartLegend
            items={[
              { kind: "column", text: "A student's average, best first" },
              ...(columnsProvisional ? [{ kind: "column-hollow" as const, text: "Provisional: some answer waits for a teacher's check" }] : []),
              ...(averagePercent !== null ? [{ kind: "dash" as const, text: "Class average" }] : []),
            ]}
          />
          {withAverage.length > MAX_COLUMNS && (
            <p className="muted chart-note">{`Showing the first ${MAX_COLUMNS} of ${withAverage.length} students; the table below has everyone.`}</p>
          )}
        </>
      )}
    </section>
  );
}
