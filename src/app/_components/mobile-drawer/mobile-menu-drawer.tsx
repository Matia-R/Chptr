"use client";

import { useLayoutEffect, type ReactNode } from "react";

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
   * Tall sheets that autofocus an input (search). Sizes for the keyboard from
   * the first frame and paints a solid lip for iOS 26 Safari chrome sampling.
   */
  safariChromeLip?: boolean;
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
  safariChromeLip = false,
}: MobileMenuDrawerProps) {
  const { keyboardOffset, underlayHeight, chromeLipHeight, drawerStyle } =
    useMobileDrawerKeyboardOffset(open, {
      anticipateKeyboard: safariChromeLip,
    });

  // Paint the document background as sidebar before Safari's first keyboard
  // chrome sample. Tall sheets otherwise latch the page color (#1a1a1a).
  useLayoutEffect(() => {
    if (!safariChromeLip || !open) return;
    const html = document.documentElement;
    html.dataset.mobileDrawerSidebarSurface = "";
    return () => {
      delete html.dataset.mobileDrawerSidebarSurface;
    };
  }, [open, safariChromeLip]);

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
        bottomChromeLipHeight={safariChromeLip ? chromeLipHeight : 0}
        bottomChromeLipOffset={keyboardOffset}
        header={header}
        style={{
          ...drawerStyle,
          ...(safariChromeLip && chromeLipHeight
            ? { paddingBottom: chromeLipHeight }
            : {}),
        }}
        className={cn(MOBILE_DRAWER_SHELL_CLASS, className)}
      >
        {children}
      </DrawerContent>
    </Drawer>
  );
}
