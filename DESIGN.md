# Chptr design

How Chptr's interface should look and how to keep it consistent. For humans and coding agents.

Narrower conventions live next to the code they govern and are not repeated here:

- Form spacing: `.cursor/rules/form-spacing.mdc` (`~/lib/form-spacing`)
- Save / publish / restore feedback: `.cursor/rules/async-action-feedback.mdc`
- Mobile drill-down drawers: `.cursor/rules/mobile-drawer-menus.mdc`

## Identity

Chptr is a writing tool. The document is the focal point; the interface around it should feel considered without asking for attention.

- Warm and understated: soft neutrals, quiet borders, no loud accents.
- Editorial and literary: typography carries hierarchy, not boxes and dividers.
- Minimal and contemporary: soft corners, generous but not airy spacing.
- Soft, not playful: avoid pill shapes and bouncy oversizing.
- Refined, not corporate: avoid dense, sharp-cornered "admin panel" chrome.

Keep persistent UI such as the sidebar compact, and give transient UI such as the editor toolbar room to breathe (see "Density" below). When in doubt, choose the quieter option.

## Radius scale

Radii are explicit tokens, not derived from a single base. They are defined once as CSS variables in `src/styles/globals.css` and exposed as Tailwind's entire `borderRadius` scale in `tailwind.config.ts`. Tailwind's default steps (`2xl`, `3xl`, …) are intentionally removed.

| Token | Value | Tailwind | Use for |
|---|---|---|---|
| `--radius-xs` | 4px | `rounded-xs` (also bare `rounded`) | Small indicators, skeleton text bars, compact icon-only controls, inline code, editor media |
| `--radius-sm` | 6px | `rounded-sm` | Menu items, sidebar rows, selection states, list rows inside floating surfaces |
| `--radius-md` | 8px | `rounded-md` | Buttons, inputs, search fields, header controls, tooltips, inline notices, code blocks |
| `--radius-lg` | 12px | `rounded-lg` | Popovers, dropdowns, floating menus, the main editor surface, mobile grouped lists |
| `--radius-xl` | 16px | `rounded-xl` | Dialogs, command palette, bottom sheets, full-screen preview sheet |
| — | 9999px | `rounded-full` | Avatars, status dots, switches, intentionally circular icon buttons |

Plain CSS (BlockNote overrides, published-article CSS, inline styles) uses `var(--radius-*)` directly. Don't write raw pixel radii.

### Where each surface gets its radius

| Surface | Token | Set in |
|---|---|---|
| Button (all sizes) | md | `button.tsx` |
| Input, textarea, URL field | md | `input.tsx`, `textarea.tsx`, `url-path-field.tsx` |
| Tooltip | md | `tooltip.tsx` |
| Popover (publish, font picker, title rename) | lg | `popover.tsx` |
| Dropdown menu (account, document overflow, row menu) | lg, items sm | `dropdown-menu.tsx` |
| Dialog (account, trash) | xl | `dialog.tsx` |
| Command palette | xl, items md | `dialog.tsx` + `command.tsx` |
| Sidebar rows and selection | sm | `sidebar.tsx` (`sidebarMenuButtonVariants`) |
| Sidebar account trigger | md | `sidebar.tsx` (`size: "lg"`) |
| Main editor surface | lg | `sidebar.tsx` (`SidebarInset`), `header.tsx` top corners |
| Bottom drawer | xl (top corners) | `drawer.tsx` |
| Mobile grouped rows | lg | `mobile-action-rows.tsx` |
| Editor formatting toolbar | lg, controls sm | `editor/style.css` (`.bn-formatting-toolbar`) |
| Editor slash menu | lg, items sm | `editor/slash-menu.tsx` |
| BlockNote block menus, selects | lg, items sm | `editor/style.css` (`[role="menu"]`, `[role="listbox"]`) |

## Nested radii and spacing

When a rounded element sits near the edge of a rounded container, keep their corners concentric:

```
outer radius = inner radius + inset
```

| Container | Inset | Inner |
|---|---|---|
| Dropdown / editor menu, lg (12) | 6px (`p-1.5`) | Item, sm (6) |
| Title rename popover, lg (12) | 6px (`p-1.5`) | Field, sm (6) |
| Font picker, lg (12) | 8px (`p-2`) | Option, sm (6) — tall two-line rows read better with a little more room |
| Slash menu, lg (12) | 8px (`p-2`) | Item, sm (6) — same reason as the font picker |
| Command palette, xl (16) | 8px (`px-2`) | Item, md (8) |
| Editor toolbar, lg (12) | 6px | Control, sm (6) |
| Preview segmented control, md (8) | 2px (`p-0.5`) | Segment, sm (6) |

This is a guideline. Content-heavy popovers (publish) and dialogs use 20–24px padding; at that distance the inner corners no longer read against the outer edge, so use whatever token fits the inner element's own role.

Spacing defaults:

- Floating menu container inset: 6px. Menu item padding: 8px horizontal.
- Popover content padding: 16–24px. Dialog content padding: 24px.
- Gaps between related controls: 8px. Gaps between distinct sections: 24px.
- Inside forms, use `formSpacing` tokens instead (see the form-spacing rule).

## Density: persistent and transient UI

Decide how much room a surface gets by how long it stays on screen.

- **Persistent UI** (sidebar, app header, navigation) is always taking space from the document, so keep it compact: 28–36px rows and controls, tight insets.
- **Transient UI** (floating toolbars, popovers, menus, dialogs) appears only when asked for, so it can be comfortable: larger hit areas, more generous insets, and visible breathing room around the selected state.

This is a guideline for new work and future refinements, not a reason to restyle existing components. In both cases, compact never means cramped, and comfortable never means oversized.

## Floating toolbars

The editor's formatting toolbar is transient UI. It should feel comfortable and refined, not squeezed into the smallest footprint.

- **Controls:** 36 × 36px icon buttons, `rounded-sm`. Text controls such as the block type selector share the 36px height and size their width to the label.
- **Icons:** 16px. Size them with the control's `font-size` when the icon set uses `1em` (BlockNote's react-icons do), so every glyph scales together. Text-style glyphs (B, I, U, S) are already heavy, so don't enlarge them past the line-based icons to "balance" them.
- **Container:** `rounded-lg`, 6px padding (concentric with `rounded-sm` controls), 2px gap between controls. About 48–50px tall overall.
- **Grouping:** separate functional groups with a 1 × 16px rule in `bg-border`, with about 6px either side (2px gap plus 4px margin). Use separators only where they help scanning, never between every control. In the formatting toolbar: block type | text style | alignment | colour | indentation and link. Link joins indentation because a separator in front of a single trailing control made the bar feel segmented.
- **States:** hover, open and toggled-on share one understated background (`accent` inside the editor, `sidebar-accent` elsewhere). Disabled controls drop to 50% opacity; they don't change colour.
- Don't add pills, extra shadows or new colours to make a toolbar stand out.

For BlockNote, add or reorder groups in `editor/formatting-toolbar.tsx`, which renders BlockNote's own default items, so tooltips, shortcuts and behaviour stay upstream. Keep sizing in `editor/style.css` scoped to `.bn-formatting-toolbar` so the link toolbar and menus are unaffected.

## Menus with many options

Long menus (the slash menu, the command palette) are scanned more than read. Keep them dense, and let typography do the work.

- **Hierarchy:** group heading 12px medium, muted · item name 14px medium · description 12px regular, muted · shortcut 11px regular, muted. Icons are 16px in the foreground colour and stand alone, with no tiles, borders or backgrounds.
- **Spacing:** 8–10px item padding, 12px from icon to text, 2px between name and description, 2px between items, and about 12px above each group heading. Descriptions truncate to one line so rows keep a steady height (about 54px with a description).
- **Shortcuts:** plain, right-aligned, muted text that never wraps. No pills or key caps. Always format with `formatShortcut` from `~/lib/keyboard-shortcuts`, which writes the platform's own notation (`⌥⌘1` and `⇧⌘6` on macOS, `Ctrl+Alt+1` elsewhere). Don't hard-code `⌘`.
- **Selection:** only one item looks selected. The keyboard selection uses the `sidebar-accent` background. If hover can't move the selection (BlockNote's suggestion menus), hover gets a fainter half-strength tint, and only after the pointer actually moves, so a resting cursor never looks like a second selection. Scroll the selection into view with the container's padding intact (`scroll-py-*`).

The slash menu lives in `editor/slash-menu.tsx` as a custom `suggestionMenuComponent`. BlockNote still owns the items, filtering, positioning, keyboard handling and execution, so only change the markup there.

## Responsibility of shared components

1. **Tokens** (`globals.css`, `tailwind.config.ts`) define the available values.
2. **Primitives** (`src/app/_components/*.tsx`: `button`, `input`, `popover`, `dropdown-menu`, `dialog`, `command`, `sidebar`, `drawer`, `tooltip`, …) own radius and default padding.
3. **Features** compose primitives and pass layout classes (width, alignment, colors) only. A feature should not restate `rounded-*` that the primitive already provides, and should not override it without a reason.

If several features need the same override, change the primitive or add a variant. Don't copy the class around.

## Adding components and making exceptions

- Pick the token by role and size using the table above, not by matching a neighbour's pixel value.
- If the component nests inside a rounded container, check the concentric rule above.
- New shadcn components: after `shadcn add`, review their `rounded-*` classes. shadcn assumes `lg` = 8px; here `lg` = 12px. Menus and popovers use `lg`, controls use `md`, and items use `sm`.
- Arbitrary values (`rounded-[…]`) need a reason. The current ones are:
  - `rounded-[inherit]`: scroll viewports and the command root clip to their container.
  - `rounded-[2px]`: landing-demo text-selection highlight, which mimics a native selection.
  - `3px 3px 3px 0`: the collaborator cursor label in `editor/style.css` is a flag attached to the caret.
- Dialogs are square below `sm` on purpose (`sm:rounded-xl`) because they fill the screen edge to edge.
- Content blocks in articles (code, callouts, images) use md so they read as part of the page rather than as UI.
