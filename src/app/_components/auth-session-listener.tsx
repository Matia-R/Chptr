"use client";

import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import posthog from "posthog-js";
import { useEffect, useRef } from "react";
import { createClient } from "~/utils/supabase/client";
import { leaveProtectedSession } from "~/lib/leave-protected-session";

/**
 * Cross-tab (and this-tab) sign-out: leave protected app chrome for /login.
 * Route protection still comes from middleware and server procedures.
 */
export function AuthSessionListener() {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const pathnameRef = useRef(pathname);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    const supabase = createClient();
    const identifyUser = (user: { id: string; email?: string | null }) => {
      if (!posthog.__loaded) return;
      posthog.identify(user.id, user.email ? { email: user.email } : undefined);
    };

    void supabase.auth.getUser().then(({ data }) => {
      if (data.user?.id) identifyUser(data.user);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        if (posthog.__loaded) {
          posthog.capture("user_logged_out");
          posthog.reset();
        }
        leaveProtectedSession(queryClient, router, pathnameRef.current);
        return;
      }

      if (session?.user?.id) {
        identifyUser(session.user);
      }
    });

    return () => subscription.unsubscribe();
  }, [queryClient, router]);

  return null;
}
