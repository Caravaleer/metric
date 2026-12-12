import { Suspense } from "react";
import VouchComponent, { VouchSkeleton } from "./VouchComponent";

export default function VouchPage() {
  return (
    <Suspense fallback={<VouchSkeleton />}>
      <VouchComponent />
    </Suspense>
  );
}
