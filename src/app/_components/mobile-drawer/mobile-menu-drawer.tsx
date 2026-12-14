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
   * Remove the shell's top margin so a tall sheet stays seated on the
   * keyboard. Field editors leave this off.
   */
  clearTopMargin?: boolean;
  /**
   * Extra drawer-colored strip below the keyboard offset, in px. Covers the
   * gap a tall sheet can leave above Safari's URL field. Field editors leave
   * this at 0; their content already ends on the keyboard.
   */
  surfaceExtension?: number;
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
  clearTopMargin = false,
  surfaceExtension = 0,
}: MobileMenuDrawerProps) {
  const { keyboardOffset, drawerStyle } = useMobileDrawerKeyboardOffset(open, {
    clearTopMargin,
  });
  const underlayHeight = keyboardOffset + (open ? surfaceExtension : 0);

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      repositionInputs={false}
      dismissible={dismissible}
    >
      {trigger ? <DrawerTrigger asChild>{trigger}</DrawerTrigger> : null}

      <DrawerContent
        bottomUnderlay={underlayHeight > 0}
        bottomUnderlayHeight={underlayHeight}
        header={header}
        style={drawerStyle}
        className={cn(MOBILE_DRAWER_SHELL_CLASS, className)}
      >
        {children}
      </DrawerContent>
    </Drawer>
  );
}
