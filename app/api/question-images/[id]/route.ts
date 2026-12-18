import { getActiveUser } from "@/lib/auth";
import { getQuestionImage } from "@/lib/student/question-images";

// Serves the question picture to anyone who is LOGGED IN (students and the teacher), never to
// the public. The address contains ?v=<hash> that changes when the picture changes, so browsers
// may keep it for a year: 300 students do not each reload every picture on every visit.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getActiveUser();
  if (!user) return new Response("Please log in.", { status: 401 });

  const id = Number((await params).id);
  const image = Number.isInteger(id) && id > 0 ? await getQuestionImage(id) : null;
  if (!image) return new Response("Not found.", { status: 404 });

  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.type,
      "X-Content-Type-Options": "nosniff", // the stored type is checked at import; never let a browser guess another one
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
