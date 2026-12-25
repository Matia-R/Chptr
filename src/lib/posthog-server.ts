import { PostHog } from "posthog-node";

const MISSING_TOKEN_MESSAGE =
  "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is configured";

let posthogClient: PostHog | null = null;
let hasWarnedMissingToken = false;

export function getPostHogClient(): PostHog | null {
  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  if (!token) {
    if (!hasWarnedMissingToken && process.env.NODE_ENV !== "production") {
      hasWarnedMissingToken = true;
      console.warn(MISSING_TOKEN_MESSAGE);
    }
    return null;
  }

  if (!posthogClient) {
    posthogClient = new PostHog(token, {
      host:
        process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() ??
        "https://us.i.posthog.com",
      flushAt: 1,
      flushInterval: 0,
      requestTimeout: 2000,
      fetchRetryCount: 0,
      enableExceptionAutocapture: process.env.NEXT_RUNTIME === "nodejs",
    });
    if (process.env.NODE_ENV === "development") {
      posthogClient.debug(true);
    }
  }

  return posthogClient;
}

export function readPostHogRequestIds(headers: Headers): {
  distinctId: string | undefined;
  sessionId: string | undefined;
} {
  const distinctId = headers.get("x-posthog-distinct-id")?.trim();
  const sessionId = headers.get("x-posthog-session-id")?.trim();
  return {
    distinctId: distinctId === "" ? undefined : distinctId,
    sessionId: sessionId === "" ? undefined : sessionId,
  };
}
