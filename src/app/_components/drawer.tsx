"use client";

import * as React from "react";
import { Drawer as DrawerPrimitive } from "vaul";

import { cn } from "~/lib/utils";
import { drawerOverlayClass, setOverlayOpen } from "./overlay-backdrop";

const Drawer = ({
  shouldScaleBackground = false,
  noBodyStyles = true,
  fixed = true,
  repositionInputs = true,
  chromeSampler = true,
  open,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Root> & {
  /** Tint iOS status-bar chrome to match the scrim (mobile). Default true. */
  chromeSampler?: boolean;
}) => {
  // Acquire once while open; release only in cleanup. Layout effect so the
  // scroll freeze / overlay attrs land before paint — useEffect ran after
  // focus and let iOS pan the document underneath the sheet. Do not also call
  // setOverlayOpen from onOpenChange — Vaul can fire that while another drawer
  // is opening (nav → search), and a bare close used to clear the shared chrome.
  React.useLayoutEffect(() => {
    if (typeof open !== "boolean" || !open) return;

    setOverlayOpen(true, { chromeSampler });
    return () => {
      setOverlayOpen(false, { chromeSampler });
    };
  }, [open, chromeSampler]);

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  return (
    <DrawerPrimitive.Root
      shouldScaleBackground={shouldScaleBackground}
      noBodyStyles={noBodyStyles}
      fixed={fixed}
      repositionInputs={repositionInputs}
      open={open}
      onOpenChange={handleOpenChange}
      {...props}
    />
  );
};

Drawer.displayName = "Drawer";

const DrawerTrigger = DrawerPrimitive.Trigger;
const DrawerPortal = DrawerPrimitive.Portal;
const DrawerClose = DrawerPrimitive.Close;

/** Plain scrim — not Vaul/Radix overlay (opacity + RemoveScroll stacking break on iOS). */
const DrawerOverlay = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    aria-hidden="true"
    className={cn(drawerOverlayClass, className)}
    {...props}
  />
));

DrawerOverlay.displayName = "DrawerOverlay";

const DrawerContent = React.forwardRef<
  React.ElementRef<typeof DrawerPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Content> & {
    overlayClassName?: string;
    showHandle?: boolean;
    /**
     * Visible header under the handle. Omit for a headerless drawer.
     * Position (`side`) and the handle stay independent of this slot.
     */
    header?: React.ReactNode;
    bottomUnderlay?: boolean;
    bottomUnderlayHeight?: number;
    /**
     * Solid drawer-colored strip seated on the keyboard (`bottom` offset).
     * iOS 26 Safari samples this for the URL-field tint; list rows inside a
     * tall sheet do not give it a stable color.
     */
    bottomChromeLipHeight?: number;
    bottomChromeLipOffset?: number;
    /** Visual placement — pair with Drawer `direction` (`left` / `bottom`). */
    side?: "bottom" | "left" | "right";
  }
>(
  (
    {
      className,
      overlayClassName,
      showHandle,
      header,
      bottomUnderlay = false,
      bottomUnderlayHeight,
      bottomChromeLipHeight,
      bottomChromeLipOffset = 0,
      side = "bottom",
      children,
      ...props
    },
    ref,
  ) => {
    const isSideDrawer = side === "left" || side === "right";
    const resolvedShowHandle = showHandle ?? !isSideDrawer;
    const showChromeLip =
      !isSideDrawer && !!bottomChromeLipHeight && bottomChromeLipHeight > 0;

    return (
      <DrawerPortal>
        <DrawerClose asChild>
          <DrawerOverlay className={overlayClassName} />
        </DrawerClose>

        {bottomUnderlay && bottomUnderlayHeight && bottomUnderlayHeight > 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-x-0 bottom-0 z-50 bg-sidebar"
            style={{ height: `${bottomUnderlayHeight}px` }}
          />
        ) : null}

        <DrawerPrimitive.Content
          ref={ref}
          className={cn(
            "z-50 flex flex-col overflow-hidden bg-sidebar",
            isSideDrawer
              ? cn(
                  "fixed inset-y-0 h-full w-[91vw] max-w-[91vw] border-sidebar-border",
                  side === "left" ? "left-0 border-r" : "right-0 border-l",
                )
              : "fixed inset-x-0 bottom-0 mt-24 h-auto max-h-[calc(100dvh-1rem)] rounded-t-xl border-x border-t border-sidebar-border",
            className,
          )}
          {...props}
        >
          {resolvedShowHandle ? (
            <div className="mx-auto mt-4 h-2 w-[100px] shrink-0 rounded-full bg-sidebar-border" />
          ) : null}

          {header}

          {children}
        </DrawerPrimitive.Content>

        {showChromeLip ? (
          <div
            aria-hidden="true"
            data-drawer-chrome-lip=""
            className="pointer-events-none fixed inset-x-0 z-[60]"
            style={{
              bottom: `${bottomChromeLipOffset}px`,
              height: `${bottomChromeLipHeight}px`,
              // Inline so sampling does not depend on inherited CSS variables.
              backgroundColor: "hsl(var(--sidebar-background))",
            }}
          />
        ) : null}
      </DrawerPortal>
    );
  },
);

DrawerContent.displayName = "DrawerContent";

const DrawerHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("grid gap-1.5 p-4 text-center sm:text-left", className)}
    {...props}
  />
);

DrawerHeader.displayName = "DrawerHeader";

const DrawerFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn("mt-auto flex flex-col gap-2 p-4", className)}
    {...props}
  />
);

DrawerFooter.displayName = "DrawerFooter";

const DrawerTitle = React.forwardRef<
  React.ElementRef<typeof DrawerPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DrawerPrimitive.Title
    ref={ref}
    className={cn(
      "text-lg font-semibold leading-none tracking-tight",
      className,
    )}
    {...props}
  />
));

DrawerTitle.displayName = DrawerPrimitive.Title.displayName;

const DrawerDescription = React.forwardRef<
  React.ElementRef<typeof DrawerPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DrawerPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DrawerPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));

DrawerDescription.displayName = DrawerPrimitive.Description.displayName;

export {
  Drawer,
  DrawerPortal,
  DrawerOverlay,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
};
