import { PageSkeleton } from "@/components/PageSkeleton";

// Shown at once while the books list loads (see components/PageSkeleton.tsx).
export default function Loading() {
  return <PageSkeleton />;
}
