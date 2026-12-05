"use client";

import { Pencil } from "lucide-react";
import type { ReactNode } from "react";

import { AccountSettings } from "~/app/_components/account-settings";
import { DocumentTrash } from "~/app/_components/document-trash";
import { Toaster } from "~/app/_components/toaster";
import { useAccountSettingsStore } from "~/hooks/use-account-settings";

/**
 * Owner-only edit surface. At rest it matches the public byline.
 * Hover, keyboard focus, or a device without hover reveals the pencil.
 * The pencil is a marker; the whole area is the control.
 */
export function AuthorProfileEditSurface({
  children,
}: {
  children: ReactNode;
}) {
  const openAccountSettings = useAccountSettingsStore((state) => state.open);

  return (
    <div className="group relative -mx-5 -my-4 px-5 py-4">
      {children}
      <button
        type="button"
        aria-label="Edit profile"
        onClick={openAccountSettings}
        className="absolute inset-0 cursor-pointer rounded-md transition-colors duration-150 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <Pencil
        aria-hidden
        className="pointer-events-none absolute right-5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 [@media(hover:none)]:opacity-100"
      />
    </div>
  );
}

/** Account modal (and the trash it opens on mobile) for the profile owner. */
export function AuthorProfileEditModals() {
  return (
    <>
      <AccountSettings />
      <DocumentTrash />
      <Toaster />
    </>
  );
}
