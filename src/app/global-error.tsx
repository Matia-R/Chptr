"use client";

import NextError from "next/error";
import posthog from "posthog-js";
import { useEffect } from "react";
// Side-effect import: global-error replaces the root layout, so make sure
// PostHog is initialized even when the layout never rendered.
import "./_components/posthog-init";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    posthog.captureException(error);
  }, [error]);

  return (
    // global-error must include html and body tags
    <html lang="en">
      <body>
        <NextError statusCode={0} />
      </body>
    </html>
  );
}
