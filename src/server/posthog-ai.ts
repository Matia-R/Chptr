import { PostHog } from "posthog-node";

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim();

if (!token && process.env.NODE_ENV !== "production") {
  console.warn(
    "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is configured",
  );
}

// Server-side client used for AI Observability. Request handlers are short-lived,
// so events are sent immediately with a short timeout and no retries.
// Prompt and completion content is captured (privacyMode: false). Set it to true
// to exclude $ai_input and $ai_output_choices from every AI event.
export const posthogAi = token
  ? new PostHog(token, {
      host: host === "" ? undefined : host,
      flushAt: 1,
      flushInterval: 0,
      requestTimeout: 2000,
      fetchRetryCount: 0,
      privacyMode: false,
    })
  : null;
