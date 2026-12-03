<!-- clearslop-ignore-file: this file lists trigger patterns as examples -->
# Responsive layout rules (CS-RS)

These rules catch layouts that were built for one screen width and only shrink on a phone. Levels: `block` (must be fixed), `warn` (fix unless there is a recorded reason), `hint` (suggestion).

Principle: a mobile layout is a designed state, not the desktop layout at a smaller size. The scanner reads source text only. It cannot measure overflow or touch targets in a rendered page, so those stay with a human or model check.

| ID | Level | Pattern | Detection |
|---|---|---|---|
| CS-RS-001 | warn | Document with no viewport meta tag | `<html>` with no `<meta name="viewport">` (whole HTML files only) |
| CS-RS-002 | hint | Section height set to `100vh` | `height: 100vh`, `min-height: 100vh`, or the Tailwind class `h-screen` |
| CS-RS-003 | hint | Grid with fixed pixel tracks | `grid-template-columns` holding a track of 100px or more outside `minmax()` |
| CS-RS-004 | hint | Breakpoint copied from a device width | `@media` at exactly 360, 375, 390, 412, 414, or 428 px |
| CS-RS-005 | warn | Tailwind grid columns with no responsive variant | `grid-cols-2` to `grid-cols-12` in a file that has no `sm:`, `md:`, `lg:`, `xl:`, or `2xl:` grid variant |
| CS-RS-006 | hint | Desktop-sized section padding with no mobile step | `py-24` to `py-40` in a file with no responsive `py-` variant |
| CS-RS-007 | warn | Large fixed font size with no scaling | `font-size` of 48px or more in a file with no `@media`, `@container`, or `clamp()` |
| CS-RS-008 | hint | Long stylesheet with no media or container query | A `.css` or `.scss` file of 80 lines or more with no `@media`, `@container`, or `clamp()` |
| CS-RS-009 | hint | Fixed bottom bar with no safe-area padding | `position: fixed` with `bottom: 0`, or Tailwind `fixed` with `bottom-0`, in a file with no `safe-area` |
| CS-RS-010 | hint | Wide fixed minimum width | `min-width` of 500px or more |

## Not detected by the scanner

These need a rendered page. The model reports them as PASS or FAIL with evidence in the judgment gate.

- Horizontal scroll at 360 and 390 px, clipped text, and colliding cards.
- Touch targets under 44 x 44 px, and targets packed with no gap.
- Hover-only menus with no tap equivalent.
- A navigation bar that stays a desktop row on a phone, a bare hamburger with no label, and a fixed bar that covers the last item.
- A two-state layout (phone stack and wide grid, nothing between), which shows up when you drag the viewport through 600 to 1024 px.

## How to fix

1. Place each breakpoint where the content stops working, found by narrowing the window, not from a device list.
2. Size grid tracks with `minmax()` or `auto-fit` so they wrap, and collapse multi-column grids to one column on narrow screens.
3. Use `clamp()` for large type, `dvh` or `auto` instead of `100vh`, and a smaller section padding step on mobile.
4. Reserve space for a fixed bottom bar with padding and `env(safe-area-inset-bottom)`.

## Valid exceptions

Add an entry to `.clearslop/allow.json` with a reason when: the file is a fragment whose parent supplies the responsive rules, the page is a fixed-size canvas by design (a slide or a kiosk), or a full-viewport section is a deliberate hero with `dvh` handled elsewhere.
