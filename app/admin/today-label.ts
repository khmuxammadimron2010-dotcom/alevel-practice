// "Saturday 28 November 2026": the date shown in the header of the two admin dashboards.
// It is the UTC day, the same day the AI usage is counted in. Display only.
export function todayLabel(): string {
  return new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
