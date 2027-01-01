"use client";

import posthog from "posthog-js";
import { PostHogProvider as PHProvider } from "@posthog/react";

const MISSING_TOKEN_MESSAGE =
  "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is configured";

function initPostHog() {
  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  if (!token) {
    if (process.env.NODE_ENV === "development") {
      console.error(MISSING_TOKEN_MESSAGE);
    }
    return;
  }

  if (posthog.__loaded) return;

  const ingestHost = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim();
  posthog.init(token, {
    api_host: "/ingest",
    ui_host: ingestHost?.includes("eu.")
      ? "https://eu.posthog.com"
      : "https://us.posthog.com",
    defaults: "2026-08-30",
    capture_exceptions: true,
    capture_performance: { web_vitals: true },
    tracing_headers:
      typeof window !== "undefined" ? [window.location.hostname] : [],
    debug: process.env.NODE_ENV === "development",
  });
}

initPostHog();

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  return <PHProvider client={posthog}>{children}</PHProvider>;
}
