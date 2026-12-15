"use client";

import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useLayoutEffect,
} from "react";
import type { ReactNode, RefObject } from "react";
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandItem,
  CommandDialog,
  CommandGroup,
  CommandShortcut,
} from "./command";
import { useOpenDocumentPreview } from "./document-preview";
import { api } from "~/trpc/react";
import { useRouter } from "next/navigation";
import { BookOpen, FileText, SunMoon, FilePlus } from "lucide-react";
import { DialogTitle } from "./dialog";
import { useCommandMenuStore } from "~/hooks/use-command-menu";
import { markDocumentAsNew } from "~/hooks/use-new-document-flag";
import { usePrefetchDocumentState } from "~/hooks/use-prefetch-document-state";
import { useBrowserOffline } from "~/hooks/use-browser-offline";
import { useDocumentList } from "~/hooks/use-known-document-name";
import {
  applyDocumentCreated,
  broadcastDocumentCreated,
} from "~/hooks/use-document-meta-sync";
import { useTheme } from "next-themes";
import { cn, randomUUID } from "~/lib/utils";
import { useIsMobile } from "~/hooks/use-mobile";
import {
  focusMobileDrawerInput,
  MobileDrawerScreenHeader,
  MobileMenuDrawer,
  runWithMobileDrawerOpenSync,
} from "~/app/_components/mobile-drawer";

/**
 * Upper bound while the sheet is first measured. After that the body keeps
 * the opened height; search results only change what scrolls inside it.
 * Follows the shell cap from `MobileMenuDrawer` (including the under-90%
 * keyboard cap). 2.75rem leaves room for the drawer handle.
 */
const MOBILE_COMMAND_BODY_MAX_HEIGHT =
  "min(38rem, calc(var(--mobile-drawer-max-height, calc(100dvh - 16px)) - 2.75rem))";

/**
 * Soft clip above the keyboard / Safari chrome. Matches the old solid bottom
 * pad footprint so the last row fades out instead of meeting a hard edge.
 */
const MOBILE_COMMAND_BOTTOM_FADE_HEIGHT =
  "max(2.5rem, env(safe-area-inset-bottom))";

const MOBILE_COMMAND_CLASS = cn(
  "h-auto min-h-0 flex-1",
  "[&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:pt-2.5",
  "[&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
  "[&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-1",
  "[&_[cmdk-group]]:px-2",
  "[&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-1",
  "[&_[cmdk-input-wrapper]]:shrink-0 [&_[cmdk-input-wrapper]]:border-b [&_[cmdk-input-wrapper]]:border-sidebar-border [&_[cmdk-input-wrapper]]:px-4 [&_[cmdk-input-wrapper]]:pt-3",
  "[&_[cmdk-input]]:h-12 [&_[cmdk-input]]:text-base",
  "[&_[cmdk-item]]:h-12 [&_[cmdk-item]]:px-3 [&_[cmdk-item]]:text-base",
  "[&_[cmdk-item]_svg]:size-5",
);

function MobileCommandDrawerBody({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [lockedHeight, setLockedHeight] = useState<number | null>(null);
  const [seenOpen, setSeenOpen] = useState(open);

  if (open !== seenOpen) {
    setSeenOpen(open);
    // Drop the previous lock before this open paints, so the first layout
    // is the populated list and we can store that height.
    if (open) setLockedHeight(null);
  }

  useLayoutEffect(() => {
    if (!open || lockedHeight != null) return;
    const node = ref.current;
    if (!node) return;

    const lock = () => {
      // `MobileMenuDrawer` with `safariChromeLip` already caps to a
      // keyboard-aware max-height on the first frame, so locking now keeps
      // filtered/empty results from shrinking the sheet without the tall→short
      // snap of locking a full-viewport height first.
      const next = Math.round(node.getBoundingClientRect().height);
      if (next <= 0) return false;
      setLockedHeight(next);
      return true;
    };

    if (lock()) return;

    const observer = new ResizeObserver(() => {
      lock();
    });
    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [open, lockedHeight]);

  return (
    <div
      ref={ref}
      data-command-menu="mobile"
      className="relative flex min-h-0 flex-col overflow-hidden"
      style={{
        maxHeight: MOBILE_COMMAND_BODY_MAX_HEIGHT,
        // minHeight keeps the opened floor if inner content collapses; height
        // makes the sheet take that space so the Vaul shell does not shrink.
        ...(lockedHeight != null
          ? { height: lockedHeight, minHeight: lockedHeight }
          : {}),
      }}
    >
      {children}
      {/*
        Soft clip above the keyboard / Safari chrome. Same footprint as the
        old solid bottom pad, but fades so the last row eases out instead of
        meeting a hard edge.
      */}
      <div
        aria-hidden="true"
        data-command-menu-bottom-fade=""
        className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-sidebar from-30% to-transparent"
        style={{ height: MOBILE_COMMAND_BOTTOM_FADE_HEIGHT }}
      />
    </div>
  );
}

function CommandMenuInputFocus({
  open,
  inputRef,
}: {
  open: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  // Layout effect, not useEffect: iOS only opens the keyboard when focus runs
  // in the same turn as the tap. Open via `runWithMobileDrawerOpenSync`.
  useLayoutEffect(() => {
    if (!open) return;
    focusMobileDrawerInput(inputRef.current);
  }, [open, inputRef]);

  return null;
}

export function CommandMenu() {
  const [search, setSearch] = useState("");
  const router = useRouter();
  const { data: documents } = useDocumentList();
  const utils = api.useUtils();
  const isOpen = useCommandMenuStore((state) => state.isOpen);
  const setOpen = useCommandMenuStore((state) => state.setOpen);
  const closeAll = useCommandMenuStore((state) => state.closeAll);
  const prefetchDocumentState = usePrefetchDocumentState();
  const { theme, setTheme } = useTheme();
  const isOffline = useBrowserOffline();
  const { toggle: togglePreview, available: previewAvailable } =
    useOpenDocumentPreview();
  const isMobile = useIsMobile();
  const inputRef = useRef<HTMLInputElement>(null);

  // Instant document creation - navigate immediately with a new UUID
  const handleCreateDocument = useCallback(() => {
    if (isOffline) return;
    const newId = randomUUID();
    markDocumentAsNew(newId);
    applyDocumentCreated(utils, newId, "Untitled");
    broadcastDocumentCreated(newId, "Untitled");
    router.push(`/documents/${newId}`);
    closeAll();
  }, [router, closeAll, isOffline, utils]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        runWithMobileDrawerOpenSync(() => {
          setOpen(true);
        });
        // Highlight the search text in the sidebar
        const searchButton = document.querySelector("[data-search-button]");
        if (searchButton) {
          searchButton.setAttribute("data-highlight", "true");
          setTimeout(() => {
            searchButton.setAttribute("data-highlight", "false");
          }, 1000);
        }
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [setOpen]);

  const allDocs = documents?.documents ?? [];
  const displayedDocs = search ? allDocs : allDocs.slice(0, 5);

  const openDocument = (id: string) => {
    prefetchDocumentState(id);
    router.push(`/documents/${id}`);
    closeAll();
  };

  const results = (
    <>
      <CommandInput
        ref={inputRef}
        value={search}
        onValueChange={setSearch}
        placeholder="Search or type a command..."
        data-command-menu-input=""
        className={isMobile ? "text-base" : undefined}
        autoCapitalize={isMobile ? "none" : undefined}
        autoCorrect={isMobile ? "off" : undefined}
        spellCheck={isMobile ? false : undefined}
      />
      <CommandList
        className={
          isMobile ? "max-h-none min-h-0 flex-1 overscroll-contain" : undefined
        }
        style={
          isMobile
            ? // Match the bottom fade so the last row can scroll into the clear zone.
              { paddingBottom: MOBILE_COMMAND_BOTTOM_FADE_HEIGHT }
            : undefined
        }
      >
        <CommandEmpty>No results found.</CommandEmpty>
        <CommandGroup heading="Documents">
          {displayedDocs.map((doc) => (
            <CommandItem
              key={doc.id}
              value={doc.name + "_" + doc.id}
              onMouseEnter={() => prefetchDocumentState(doc.id)}
              onSelect={() => openDocument(doc.id)}
            >
              <FileText aria-hidden />
              <span className="min-w-0 flex-1 truncate">{doc.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Quick Actions">
          <CommandItem
            value="new-document"
            disabled={isOffline}
            onSelect={handleCreateDocument}
          >
            <FilePlus aria-hidden />
            New document
          </CommandItem>
          {previewAvailable ? (
            <CommandItem
              value="preview"
              onSelect={() => {
                closeAll();
                togglePreview();
              }}
            >
              <BookOpen aria-hidden />
              Preview
              {isMobile ? null : <CommandShortcut>⌘⇧P</CommandShortcut>}
            </CommandItem>
          ) : null}
          <CommandItem
            value="toggle-theme"
            onSelect={() => {
              setTheme(theme === "dark" ? "light" : "dark");
              closeAll();
            }}
          >
            <SunMoon aria-hidden />
            Toggle theme
            <span className="ml-auto text-xs text-muted-foreground">
              Current: {theme}
            </span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </>
  );

  if (isMobile) {
    return (
      <MobileMenuDrawer
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) setSearch("");
          setOpen(next);
        }}
        safariChromeLip
        header={
          <MobileDrawerScreenHeader
            label="Search"
            description="Search documents or run a command"
          />
        }
      >
        <MobileCommandDrawerBody open={isOpen}>
          <Command className={MOBILE_COMMAND_CLASS}>
            {results}
            <CommandMenuInputFocus open={isOpen} inputRef={inputRef} />
          </Command>
        </MobileCommandDrawerBody>
      </MobileMenuDrawer>
    );
  }

  return (
    <CommandDialog open={isOpen} onOpenChange={setOpen}>
      <DialogTitle className="sr-only">Command Menu</DialogTitle>
      {results}
    </CommandDialog>
  );
}
