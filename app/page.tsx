import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/auth";

// The home page just sends people to the right place.
export default async function HomePage() {
  const user = await getCurrentUser();
  redirect(user ? homePathFor(user) : "/login");
}
