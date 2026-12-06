// The pure, CLIENT-SAFE avatar: draws a round picture from an explicit `src` or a built-in icon key. It reads no
// settings and no database, so the admin page's live preview can use it too. The real, settings-aware version is
// components/Avatar.tsx (a server component) which decides what to show and then renders this.
import type { AvatarSize } from "@/lib/avatars-view";

export type AvatarIconKey = "icon-1" | "icon-2" | "icon-3";
const PIXELS: Record<AvatarSize, number> = { sm: 28, md: 40, lg: 64 };

/** The built-in icon designs (simple shapes; colours come only from CSS classes that use theme variables). */
function IconShapes({ role, icon }: { role: "student" | "teacher"; icon: AvatarIconKey }) {
  if (role === "teacher") {
    if (icon === "icon-2") {
      // open book
      return (
        <>
          <path className="avatar-ico-fill" d="M15 9 C12 7 7 7 4 8 V24 C7 23 12 23 15 25 Z" />
          <path className="avatar-ico-fill" d="M17 9 C20 7 25 7 28 8 V24 C25 23 20 23 17 25 Z" />
        </>
      );
    }
    if (icon === "icon-3") {
      // apple
      return (
        <>
          <path className="avatar-ico-fill" d="M16 11 C12 8 5 10 6 18 C7 25 12 28 16 26 C20 28 25 25 26 18 C27 10 20 8 16 11 Z" />
          <path className="avatar-ico-line" d="M16 11 C16 8 17 6 19 5" />
          <path className="avatar-ico-fill" d="M19 7 C22 5 24 6 24 6 C23 9 20 9 19 7 Z" />
        </>
      );
    }
    // bust with a tie
    return (
      <>
        <circle className="avatar-ico-fill" cx="16" cy="11" r="5" />
        <path className="avatar-ico-fill" d="M5 29 C5 21 10 18 16 18 C22 18 27 21 27 29 Z" />
        <path className="avatar-ico-cut" d="M15 18.5 H17 L18.2 23 L16 27 L13.8 23 Z" />
      </>
    );
  }
  if (icon === "icon-2") {
    // graduation cap
    return (
      <>
        <path className="avatar-ico-fill" d="M16 6 L30 13 L16 20 L2 13 Z" />
        <path className="avatar-ico-fill" d="M8 17.5 V22 C8 24 12 26 16 26 C20 26 24 24 24 22 V17.5 L16 21.5 Z" />
        <path className="avatar-ico-line" d="M28 14 V22" />
      </>
    );
  }
  if (icon === "icon-3") {
    // star
    return <path className="avatar-ico-fill" d="M16 4 L19.5 12 L28 12.8 L21.5 18.5 L23.5 27 L16 22.5 L8.5 27 L10.5 18.5 L4 12.8 L12.5 12 Z" />;
  }
  // person bust
  return (
    <>
      <circle className="avatar-ico-fill" cx="16" cy="11" r="5" />
      <path className="avatar-ico-fill" d="M5 29 C5 21 10 18 16 18 C22 18 27 21 27 29 Z" />
    </>
  );
}

export function AvatarIcon({ role, icon, label }: { role: "student" | "teacher"; icon: AvatarIconKey; label: string }) {
  return (
    <span className="avatar-ico" role="img" aria-label={label}>
      <svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true" focusable="false">
        <IconShapes role={role} icon={icon} />
      </svg>
    </span>
  );
}

/** Round avatar from an explicit picture address (`src`) or a built-in icon. Fixed size, so the layout never shifts. */
export function AvatarPreview({
  src,
  icon = "icon-1",
  role = "student",
  size = "md",
  name = "",
}: {
  src?: string | null;
  icon?: AvatarIconKey;
  role?: "student" | "teacher";
  size?: AvatarSize;
  name?: string;
}) {
  const px = PIXELS[size] ?? PIXELS.md;
  return (
    <span className={`avatar avatar-${size}`}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="avatar-img" src={src} alt={name} width={px} height={px} loading="lazy" decoding="async" />
      ) : (
        <AvatarIcon role={role} icon={icon} label={name} />
      )}
    </span>
  );
}
