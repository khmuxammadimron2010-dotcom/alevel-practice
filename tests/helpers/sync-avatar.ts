// react-dom/server's renderToStaticMarkup cannot wait for an ASYNC server component, and the real <Avatar/> is async (it reads
// the cached site settings). Tests that render whole pages to HTML mock "@/components/Avatar" with this synchronous copy:
//   vi.mock("@/components/Avatar", async () => (await import("./helpers/sync-avatar")).syncAvatarModule());
// It draws the same markup through the real AvatarPreview (a picture address when a picture version is given, otherwise
// the built-in icon), so names are still escaped by React exactly as in production.
import { createElement } from "react";
import { AvatarPreview } from "@/components/AvatarPreview";

export function syncAvatarModule() {
  return {
    Avatar: ({ name, role, userId, pictureVersion = null, size = "md" }: { name: string; role: string; userId: number; pictureVersion?: number | null; size?: "sm" | "md" | "lg" }) =>
      createElement(AvatarPreview, {
        src: role !== "admin" && pictureVersion ? `/api/avatars/user/${Number(userId)}?v=${Number(pictureVersion)}` : null,
        role: role === "teacher" ? "teacher" : "student",
        size,
        name,
      }),
  };
}
