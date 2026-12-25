import { withPostHogProxy } from "@posthog/next";
import { type NextRequest } from "next/server";
import { applyPublishedDocumentSecurityHeaders } from "~/lib/published-csp";
import { updateSession } from "./utils/supabase/middleware";

async function authMiddleware(request: NextRequest) {
  const response = await updateSession(request);
  applyPublishedDocumentSecurityHeaders(
    request.nextUrl.pathname,
    response,
    request,
  );
  return response;
}

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();

export const middleware = withPostHogProxy(authMiddleware, {
  projectToken: token,
  host: process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim(),
  disabled: !token,
});

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - ingest (PostHog reverse proxy)
     * Feel free to modify this pattern to include more paths.
     */
    "/((?!_next/static|_next/image|favicon.ico|ingest|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
