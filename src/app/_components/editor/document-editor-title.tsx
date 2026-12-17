"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

import { useDocumentEditorStore } from "~/app/_components/editor/document-editor-store";
import { useDocumentTitle } from "~/hooks/use-document-title";
import { useNewDocumentFlag } from "~/hooks/use-new-document-flag";
import { cn } from "~/lib/utils";

const TITLE_CLASS =
  "document-title w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-3xl font-semibold tracking-tight text-foreground outline-none placeholder:text-foreground/25 md:text-4xl";

/** Cap how long we wait on fonts before revealing the document anyway. */
const LAYOUT_READY_TIMEOUT_MS = 1200;

/** Default name is a placeholder, not characters in the field. */
function titleFieldValue(name: string | undefined) {
  const trimmed = (name ?? "").trim();
  if (!trimmed || trimmed === "Untitled") return "";
  return name ?? "";
}

function adjustTitleHeight(field: HTMLTextAreaElement) {
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

type DocumentEditorTitleProps = {
  editable: boolean;
  /**
   * Document face id. Remeasure when it lands so wrapping matches the real
   * typeface before the document is shown.
   */
  fontKey?: string | null;
  /** True once the parent has revealed the editor (no longer `invisible`). */
  layoutReady?: boolean;
  /** Fires once the title height is stable enough for a single paint. */
  onLayoutReady?: () => void;
};

/** Inline document heading. Same typeface as the editor, without the author row. */
export function DocumentEditorTitle({
  editable,
  fontKey = null,
  layoutReady = true,
  onLayoutReady,
}: DocumentEditorTitleProps) {
  const { isNew } = useNewDocumentFlag();
  const editor = useDocumentEditorStore((state) => state.editor);
  const { name, isLoading, isOffline, commitTitle, cancelTitle, previewTitle } =
    useDocumentTitle();
  const canEdit = editable && !isOffline;
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const focusedRef = useRef(false);
  const didFocusNewTitle = useRef(false);
  const wasEditableRef = useRef(canEdit);
  const readyNotifiedRef = useRef(false);
  const onLayoutReadyRef = useRef(onLayoutReady);
  onLayoutReadyRef.current = onLayoutReady;

  const resize = () => {
    const field = fieldRef.current;
    if (!field) return;
    adjustTitleHeight(field);
  };

  const notifyReady = () => {
    if (readyNotifiedRef.current) return;
    readyNotifiedRef.current = true;
    onLayoutReadyRef.current?.();
  };

  // Sync value + height before paint so multiline titles never flash one line.
  useLayoutEffect(() => {
    if (focusedRef.current) return;
    const field = fieldRef.current;
    if (!field || name === undefined) return;
    const nextValue = titleFieldValue(name);
    if (field.value !== nextValue) field.value = nextValue;
    resize();
  }, [name, fontKey]);

  // Hold the document invisible until fonts + height have settled once.
  // Do not re-run this for live title edits — those already resize on input.
  useLayoutEffect(() => {
    if (readyNotifiedRef.current) return;
    if (name === undefined || fontKey == null) return;

    let cancelled = false;

    const settle = () => {
      if (cancelled || readyNotifiedRef.current) return;
      resize();
      notifyReady();
    };

    resize();

    const timeoutId = window.setTimeout(settle, LAYOUT_READY_TIMEOUT_MS);

    const fontsReady =
      typeof document !== "undefined" && document.fonts
        ? document.fonts.ready
        : Promise.resolve();

    void fontsReady.then(() => {
      if (cancelled || readyNotifiedRef.current) return;
      resize();
      requestAnimationFrame(() => {
        if (cancelled || readyNotifiedRef.current) return;
        resize();
        window.clearTimeout(timeoutId);
        notifyReady();
      });
    });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [name, fontKey]);

  // Width changes (rotate, chrome show/hide) can rewrap the title.
  useEffect(() => {
    const field = fieldRef.current;
    const parent = field?.parentElement;
    if (!field || !parent || typeof ResizeObserver === "undefined") return;

    let lastWidth = parent.getBoundingClientRect().width;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width;
      if (nextWidth == null || nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      resize();
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [isLoading, name]);

  useLayoutEffect(() => {
    if (wasEditableRef.current && !canEdit) {
      const baseline = cancelTitle();
      focusedRef.current = false;
      const field = fieldRef.current;
      if (field) {
        field.value = titleFieldValue(baseline);
        resize();
      }
    }
    wasEditableRef.current = canEdit;
  }, [canEdit, cancelTitle]);

  // Wait until the editor is visible — focus fails while the parent is
  // `invisible`, and marking the attempt done then would skip autofocus.
  useEffect(() => {
    if (
      !isNew ||
      didFocusNewTitle.current ||
      isLoading ||
      !canEdit ||
      !layoutReady
    ) {
      return;
    }
    const field = fieldRef.current;
    if (!field) return;
    const id = window.setTimeout(() => {
      field.focus();
      if (document.activeElement === field) {
        didFocusNewTitle.current = true;
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, [isNew, isLoading, canEdit, layoutReady, editor]);

  // Parent keeps the editor invisible until the real title can measure.
  // Avoid a single-line skeleton → multiline title height jump.
  if (isLoading) {
    return <div className="mb-8" aria-hidden />;
  }

  return (
    <div className="mb-8">
      <textarea
        ref={fieldRef}
        rows={1}
        defaultValue={titleFieldValue(name)}
        disabled={!canEdit}
        aria-label="Document title"
        placeholder="Untitled"
        className={cn(TITLE_CLASS, !canEdit && "cursor-default")}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onInput={(event) => {
          if (!canEdit) return;
          if (!event.currentTarget.value.trim()) {
            event.currentTarget.value = "";
          }
          resize();
          previewTitle(event.currentTarget.value);
        }}
        onBlur={(event) => {
          focusedRef.current = false;
          if (!canEdit) return;
          const committed = commitTitle(event.currentTarget.value);
          event.currentTarget.value = titleFieldValue(committed);
          resize();
        }}
        onKeyDown={(event) => {
          if (!canEdit || event.key !== "Enter") return;
          event.preventDefault();
          if (!event.currentTarget.value.trim()) return;
          event.currentTarget.blur();
          const block = editor?.document[0];
          if (!editor || !block) return;
          editor.setTextCursorPosition(block, "start");
          editor.focus();
        }}
      />
    </div>
  );
}
