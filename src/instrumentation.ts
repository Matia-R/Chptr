import { createOnRequestError } from "@posthog/next";

import { getPostHogClient } from "~/lib/posthog-server";

export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    getPostHogClient();
  }
}

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();

export const onRequestError = createOnRequestError({
  projectToken: token,
  host: process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim(),
  disabled: !token,
});
