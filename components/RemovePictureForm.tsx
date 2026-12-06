// A plain form with one button: "Remove picture" (Main Admin only; the action itself checks requireAdmin again).
// No client JavaScript. Drop it next to a person's avatar: <RemovePictureForm userId={student.id} />
import { removeAvatarAdminAction } from "@/app/actions/avatars";

export function RemovePictureForm({ userId }: { userId: number }) {
  return (
    <form action={removeAvatarAdminAction} className="pf-remove-form">
      <input type="hidden" name="user_id" value={userId} />
      <button type="submit" className="btn btn-small btn-ghost">
        Remove picture
      </button>
    </form>
  );
}
