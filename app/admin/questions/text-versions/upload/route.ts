// The Hakimov uploads a text pack here (app/admin/questions/text-versions). step = "check" only says what would happen;
// step = "apply" makes the text versions and retires the picture questions. A route handler, because server actions accept only small bodies.
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { isSameOrigin } from "@/lib/origin-check";
import { getSubject } from "@/lib/admin/subjects";
import { parseTextPack } from "@/lib/admin/text-pack";
import { makeTextVersions, planTextVersions, type TextVersionPlan } from "@/lib/admin/text-versions";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export type TextVersionState = {
  fatal?: string; // nothing was changed
  errors?: string[]; // problems inside the file: nothing was changed
  plan?: TextVersionPlan & { subject: string };
  done?: number; // how many questions are text now
};

const answer = (state: TextVersionState, status = 200) => Response.json(state, { status });

export async function GET(): Promise<Response> {
  await requireAdmin();
  return new Response("Method not allowed.", { status: 405 });
}

export async function POST(request: Request): Promise<Response> {
  const admin = await requireAdmin(); // first await: Hakimov only

  // Route handlers have no built-in Origin check (see ../../import-pack/upload/route.ts).
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim() || request.headers.get("host");
    if (!isSameOrigin(origin, host)) return new Response("Forbidden.", { status: 403 });
  }

  const formData = await request.formData();
  const subjectId = String(formData.get("subject_id") ?? "");
  const subject = /^[1-9][0-9]{0,8}$/.test(subjectId) ? await getSubject(Number(subjectId)) : null;
  if (!subject) return answer({ fatal: "Please choose a subject first." });
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return answer({ fatal: "Please choose the text pack file (.json)." });
  if (file.size > MAX_UPLOAD_BYTES) return answer({ fatal: "That file is bigger than 25 MB." });

  const { pack, fatal, errors } = parseTextPack(await file.text());
  if (!pack) return answer(fatal ? { fatal } : { errors });

  try {
    if (formData.get("step") !== "apply") return answer({ plan: { ...(await planTextVersions(subject.id, pack)), subject: subject.name } });

    const expected = String(formData.get("expected") ?? "");
    if (!/^[1-9][0-9]{0,5}$/.test(expected)) return answer({ fatal: "There is nothing to change. Please check again." });
    const result = await makeTextVersions(admin.id, subject.id, pack, Number(expected));
    if (!result.ok) return answer({ fatal: `The questions changed while you were deciding (it would now be ${result.found}). Nothing was changed. Please check again.` });
    revalidatePath("/", "layout"); // topic counts and lists everywhere
    return answer({ done: result.found });
  } catch (err) {
    console.error("[text versions] failed:", err);
    return answer({ fatal: "It did not work because of a database or picture error, so nothing was changed. Please try again." }, 500);
  }
}
