"use server";
// "Continue with Google" buttons. They only START the sign-in: the real work happens when Google sends the person back
// (app/auth/google/callback/route.ts -> lib/google/complete.ts).
import { redirect } from "next/navigation";
import { getClientIp } from "@/lib/auth";
import { GoogleSignInError } from "@/lib/google/oauth";
import { startGoogleSignIn } from "@/lib/google/complete";
import { checkStudentAccessCode, classExists, cleanContactNumber, cleanTeacherNote, parseAccountType } from "@/lib/registration";
import type { FormState } from "./auth";

/** The button on the log-in page. */
export async function googleLoginAction(): Promise<void> {
  let target: string;
  try {
    target = await startGoogleSignIn({ mode: "login" }, await getClientIp());
  } catch (err) {
    redirect(`/login?google=${err instanceof GoogleSignInError ? err.code : "failed"}`);
  }
  redirect(target);
}

/**
 * The button on the register page. Everything the register form asks for (student or teacher, class, class access code,
 * the teacher's note) is checked HERE, before leaving for Google, and kept on the server for when Google sends the person back.
 * A student without the right access code never gets as far as Google.
 */
export async function googleRegisterAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const accountType = parseAccountType(formData.get("accountType"));
  const code = String(formData.get("code") ?? "").slice(0, 200).trim();
  const classId = Number(String(formData.get("classId") ?? "").slice(0, 10));
  const note = String(formData.get("note") ?? "").slice(0, 600);
  const contactRaw = String(formData.get("contactNumber") ?? "").slice(0, 40);
  const values = { accountType, classId: Number.isInteger(classId) ? String(classId) : "", note, contactNumber: contactRaw };
  const ip = await getClientIp();

  let teacherNote: string | null = null;
  let chosenClass: number | null = null;
  let contactNumber: string | null = null;
  if (accountType === "student") {
    if (!Number.isInteger(classId) || classId <= 0) return { error: "Please tick your class.", values };
    const codeProblem = await checkStudentAccessCode(code, ip);
    if (codeProblem) return { error: codeProblem, values };
    if (!(await classExists(classId))) return { error: "Please tick one of the listed classes.", values };
    chosenClass = classId;
  } else if (accountType === "outside") {
    contactNumber = cleanContactNumber(contactRaw);
    if (!contactNumber) return { error: "Please enter your contact number (7 to 20 digits, for example +998 90 123 45 67).", values };
  } else {
    teacherNote = cleanTeacherNote(note);
  }

  let target: string;
  try {
    target = await startGoogleSignIn({ mode: "register", accountType, classId: chosenClass, teacherNote, contactNumber }, ip);
  } catch (err) {
    redirect(`/register?google=${err instanceof GoogleSignInError ? err.code : "failed"}`);
  }
  redirect(target);
}
