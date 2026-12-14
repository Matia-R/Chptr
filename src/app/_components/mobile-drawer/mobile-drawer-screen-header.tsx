"use client";

import type { ReactNode } from "react";

import {
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "~/app/_components/drawer";
import { cn } from "~/lib/utils";

import { MOBILE_DRAWER_TITLE_CLASS } from "./constants";

export type MobileDrawerScreenHeaderProps = {
  /**
   * Visible heading. Omit for a headerless screen (search fields, for example).
   * Pass `label` so the drawer still has an accessible name.
   */
  title?: string;
  /** Accessible name when there is no visible `title`. */
  label?: string;
  description?: string;
  subtitle?: ReactNode;
  className?: string;
};

/**
 * Primary screen title for the root view of a mobile drawer menu.
 * The visible header is optional; navigation and body stay in the caller.
 */
export function MobileDrawerScreenHeader({
  title,
  label,
  description,
  subtitle,
  className,
}: MobileDrawerScreenHeaderProps) {
  const accessibleName = title ?? label ?? description;
  const showDescription =
    Boolean(description) && description !== accessibleName;

  return (
    <>
      {title ? (
        <DrawerHeader className={cn("text-left", className)}>
          <DrawerTitle className={MOBILE_DRAWER_TITLE_CLASS}>
            {title}
          </DrawerTitle>
          {description ? (
            <DrawerDescription className="sr-only">
              {description}
            </DrawerDescription>
          ) : null}
        </DrawerHeader>
      ) : accessibleName ? (
        <>
          <DrawerTitle className="sr-only">{accessibleName}</DrawerTitle>
          {showDescription ? (
            <DrawerDescription className="sr-only">
              {description}
            </DrawerDescription>
          ) : null}
        </>
      ) : null}
      {subtitle ? (
        <div className="px-4 pb-4 text-sm text-muted-foreground">
          {subtitle}
        </div>
      ) : null}
    </>
  );
}
