"use client";

import type { ReactNode } from "react";

import { Drawer, DrawerContent, DrawerTrigger } from "~/app/_components/drawer";
import { cn } from "~/lib/utils";

import { MOBILE_DRAWER_SHELL_CLASS } from "./constants";
import { useMobileDrawerKeyboardOffset } from "./use-mobile-drawer-keyboard";

export type MobileMenuDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  /** Optional trigger; omit when the drawer is opened from external state. */
  trigger?: ReactNode;
  /**
   * Visible header under the handle. Omit when the screen has no heading
   * (a search field is the heading, for example).
   */
  header?: ReactNode;
  className?: string;
  /**
   * When false, blocks swipe-to-dismiss and outside taps (Vaul `dismissible`).
   * Default true.
   */
  dismissible?: boolean;
  /**
   * Stretch the sheet to the keyboard while it is open so the drawer color
   * continues behind Safari's URL field. The keyboard underlay covers the
   * rest. Field editors leave this off.
   */
  fillToKeyboard?: boolean;
};

/**
 * Opinionated Vaul shell for drill-down mobile menus.
 *
 * Pins above the software keyboard via visual-viewport offset and sizes to
 * content — pair with `useMobileDrawerStage` + `MobileDrawerViewStack`.
 */
export function MobileMenuDrawer({
  open,
  onOpenChange,
  children,
  trigger,
  header,
  className,
  dismissible = true,
  fillToKeyboard = false,
}: MobileMenuDrawerProps) {
  const { keyboardOffset, drawerStyle } = useMobileDrawerKeyboardOffset(open, {
    fillToKeyboard,
  });

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      repositionInputs={false}
      dismissible={dismissible}
    >
      {trigger ? <DrawerTrigger asChild>{trigger}</DrawerTrigger> : null}

      <DrawerContent
        bottomUnderlay={keyboardOffset > 0}
        bottomUnderlayHeight={keyboardOffset}
        header={header}
        style={drawerStyle}
        className={cn(MOBILE_DRAWER_SHELL_CLASS, className)}
      >
        {children}
      </DrawerContent>
    </Drawer>
  );
}
