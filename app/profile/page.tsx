import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";
import { avatarPropsFor, personalPicturesOn } from "@/lib/avatars";
import { getFreshSiteSettings } from "@/lib/site-settings-server";
import { ProfileForm } from "./ProfileForm";

export const metadata = { title: "My profile" };

const ROLE_TEXT = { student: "Student", teacher: "Teacher", admin: "Main Admin" } as const;

// "My profile": any logged-in person who is allowed in (requireUser: a teacher waiting for approval or a user who must
// change their password is sent elsewhere). Shows who you are and your picture; when the Main Admin has switched personal
// pictures on for your role you can also add, replace or remove your own. Everything is about the SESSION user only.
export default async function ProfilePage() {
  const user = await requireUser();
  const site = await getFreshSiteSettings();
  const canUpload = (user.role === "student" || user.role === "teacher") && personalPicturesOn(user.role, site);

  // Only the version of the picture (a number) is needed, never the picture itself; the session lookup of this very
  // request already read it.
  const person = { id: user.id, role: user.role, name: user.name, avatarVersion: user.avatarVersion };
  const avatar = avatarPropsFor({ id: user.id, role: user.role }, person, site);
  const hasVisiblePicture = avatar.pictureVersion !== null;

  return (
    <div className="pf-page">
      <h1>My profile</h1>
      <div className="card section pf-card">
        <div className="pf-identity">
          <Avatar {...avatar} size="lg" />
          <div>
            <p className="pf-name">{user.name}</p>
            <p className="muted">
              {ROLE_TEXT[user.role]}
              {user.className ? ` · ${user.className}` : ""}
            </p>
          </div>
        </div>

        {user.role === "admin" ? (
          <p className="muted">The Main Admin has no personal picture: the school logo is shown instead.</p>
        ) : canUpload ? (
          <ProfileForm hasPicture={hasVisiblePicture} />
        ) : (
          <p className="muted">
            Your school uses the standard {user.role === "teacher" ? "teacher" : "student"} logo, so you cannot add a picture of your own.
          </p>
        )}
        <p className="muted pf-privacy">
          <Link href="/privacy">Privacy</Link>: who can see what is explained there.
        </p>
      </div>
    </div>
  );
}
