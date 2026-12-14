"use client";

import {
  type BlockSchema,
  type DefaultProps,
  type InlineContentSchema,
  type StyleSchema,
} from "@blocknote/core";
import {
  FormattingToolbar,
  mergeRefs,
  useBlockNoteEditor,
  useEditorContentOrSelectionChange,
  useUIElementPositioning,
  useUIPluginState,
  type FormattingToolbarProps,
} from "@blocknote/react";
import {
  flip,
  offset,
  shift,
  type UseFloatingOptions,
} from "@floating-ui/react";
import { isEventTargetWithin } from "@floating-ui/react/utils";
import { type FC, useMemo, useRef, useState } from "react";
import { getClosingToolbarHtml } from "./formatting-toolbar-close-snapshot";

const textAlignmentToPlacement = (
  textAlignment: DefaultProps["textAlignment"],
) => {
  switch (textAlignment) {
    case "left":
      return "top-start";
    case "center":
      return "top";
    case "right":
      return "top-end";
    default:
      return "top-start";
  }
};

/**
 * App-owned copy of BlockNote's FormattingToolbarController with a sanitized
 * close snapshot. Keep behavior aligned with @blocknote/react when upgrading.
 */
export function EditorFormattingToolbarController(props: {
  formattingToolbar?: FC<FormattingToolbarProps>;
  floatingOptions?: Partial<UseFloatingOptions>;
}) {
  const divRef = useRef<HTMLDivElement>(null);

  const editor = useBlockNoteEditor<
    BlockSchema,
    InlineContentSchema,
    StyleSchema
  >();

  const [placement, setPlacement] = useState<"top-start" | "top" | "top-end">(
    () => {
      const block = editor.getTextCursorPosition().block;

      if (!("textAlignment" in block.props)) {
        return "top-start";
      }

      return textAlignmentToPlacement(
        block.props.textAlignment as DefaultProps["textAlignment"],
      );
    },
  );

  useEditorContentOrSelectionChange(() => {
    const block = editor.getTextCursorPosition().block;

    if (!("textAlignment" in block.props)) {
      setPlacement("top-start");
    } else {
      setPlacement(
        textAlignmentToPlacement(
          block.props.textAlignment as DefaultProps["textAlignment"],
        ),
      );
    }
  }, editor);

  const state = useUIPluginState(
    editor.formattingToolbar.onUpdate.bind(editor.formattingToolbar),
  );

  const { isMounted, ref, style, getFloatingProps } = useUIElementPositioning(
    state?.show ?? false,
    state?.referencePos ?? null,
    3000,
    {
      placement,
      middleware: [offset(10), shift(), flip()],
      onOpenChange: (open) => {
        if (!open) {
          editor.formattingToolbar.closeMenu();
          editor.focus();
        }
      },
      canDismiss: {
        enabled: true,
        escapeKey: true,
        outsidePress: (e) => {
          const view = editor._tiptapEditor?.view;
          if (!view) {
            return false;
          }

          const target = e.target;
          if (!target) {
            return false;
          }

          return !isEventTargetWithin(e, view.dom.parentElement);
        },
      },
      ...props.floatingOptions,
    },
  );

  const combinedRef = useMemo(() => mergeRefs([divRef, ref]), [ref]);

  if (!isMounted || !state) {
    return null;
  }

  if (!state.show && divRef.current) {
    return (
      <div
        ref={combinedRef}
        style={style}
        data-formatting-toolbar-closing=""
        dangerouslySetInnerHTML={{
          __html: getClosingToolbarHtml(divRef.current),
        }}
      />
    );
  }

  const Component = props.formattingToolbar ?? FormattingToolbar;

  return (
    <div ref={combinedRef} style={style} {...getFloatingProps()}>
      <Component />
    </div>
  );
}
