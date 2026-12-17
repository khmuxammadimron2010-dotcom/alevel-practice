// A person's round picture (SERVER component, no client JavaScript). Shows, in this order:
//   - the Main Admin: the school logo;
//   - a personal picture, when `pictureVersion` is given (the caller must already have filtered it through
//     pictureVersionFor(), which applies the visibility rules; the picture route checks them again);
//   - the uploaded role logo, when the Main Admin chose "upload" for that role;
//   - otherwise the built-in icon the Main Admin chose for that role.
import type { AvatarRole, AvatarSize } from "@/lib/avatars-view";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { siteLogoUrl } from "@/lib/site-settings";
import { AvatarPreview, type AvatarIconKey } from "./AvatarPreview";

export async function Avatar({
  name,
  role,
  userId,
  pictureVersion = null,
  size = "md",
}: {
  name: string;
  role: AvatarRole;
  userId: number;
  pictureVersion?: number | null;
  size?: AvatarSize;
}) {
  const site = await getEffectiveSiteSettings();
  if (role === "admin" && !pictureVersion) return <AvatarPreview src={siteLogoUrl(site)} size={size} name={name} />;
  if (pictureVersion) {
    return <AvatarPreview src={`/api/avatars/user/${Number(userId)}?v=${Number(pictureVersion)}`} size={size} name={name} />;
  }
  if (role === "admin") return <AvatarPreview src={siteLogoUrl(site)} size={size} name={name} />;
  const choice = role === "student" ? site.studentLogo : site.teacherLogo;
  const imageId = role === "student" ? site.studentLogoImageId : site.teacherLogoImageId;
  if (choice === "upload" && imageId) {
    return <AvatarPreview src={`/api/avatars/role/${role}?v=${imageId}`} size={size} name={name} />;
  }
  return <AvatarPreview icon={(choice === "upload" ? "icon-1" : choice) as AvatarIconKey} role={role} size={size} name={name} />;
}
