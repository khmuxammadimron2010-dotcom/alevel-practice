import { requireStaff } from "@/lib/auth";
import { getSchemeImage } from "@/lib/admin/questions";

// ADMIN ONLY: the official mark scheme picture of a question (shown on the edit page).
// Students can never reach this address: requireStaff sends everyone else away.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const id = Number((await params).id);
  const image = Number.isInteger(id) && id > 0 ? await getSchemeImage(id) : null;
  if (!image) return new Response("Not found.", { status: 404 });

  return new Response(new Uint8Array(image.data), {
    headers: { "Content-Type": image.type, "Cache-Control": "private, no-store" },
  });
}
