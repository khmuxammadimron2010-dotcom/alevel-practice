import { requireStaff } from "@/lib/auth";
import { LiveBoard } from "./LiveBoard";

export const metadata = { title: "Live students" };

// Staff (the Hakimov and approved teachers): which students are on the site right now. The board asks the server every 2 seconds.
export default async function LivePage() {
  await requireStaff();
  return (
    <div>
      <h1>Live students</h1>
      <p className="muted">
        Green = the site is open in front. Violet = the student switched to another tab or window. Grey = not on the site. Updates every 2 seconds.
      </p>
      <LiveBoard />
    </div>
  );
}
