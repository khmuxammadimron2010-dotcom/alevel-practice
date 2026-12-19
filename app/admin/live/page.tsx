import { requireStaff } from "@/lib/auth";
import { LiveBoard } from "./LiveBoard";

export const metadata = { title: "Live students" };

// Staff (the Hakimov and approved teachers): which students are on the site right now. The board asks the server every 2 seconds.
export default async function LivePage() {
  const staff = await requireStaff();
  return (
    <div>
      <h1>Live students</h1>
      <LiveBoard />
      {staff.role === "admin" && (
        <>
          <h1>Live teachers</h1>
          <LiveBoard who="teachers" />
        </>
      )}
    </div>
  );
}
