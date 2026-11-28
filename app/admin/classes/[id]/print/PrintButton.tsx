"use client";
// The "Print this report" button: opens the browser's print dialog (where "Save as PDF" is also offered).
// It is hidden on paper by the .no-print class. No data, no database: it only calls window.print().
export function PrintButton() {
  return (
    <button type="button" className="btn" onClick={() => window.print()}>
      Print this report
    </button>
  );
}
