<!-- clearslop-ignore-file: this file lists trigger patterns as examples -->
# Performance and page basics rules (CS-PF)

These rules catch page-level mistakes that do not show in a screenshot but cost users on a slow phone or network. Levels: `block` (must be fixed), `warn` (fix unless there is a recorded reason), `hint` (suggestion).

The scanner reads source text only. It never measures LCP, INP, or CLS, and it never reports a Lighthouse score. A performance number that was not measured must be reported as "not measured".

| ID | Level | Pattern | Detection |
|---|---|---|---|
| CS-PF-001 | warn | Media element with no dimensions | `<img>`, `<video>`, or `<iframe>` with no `width` and `height` pair, no `aspect-` class or style, and no Tailwind `w-`/`h-` pair. Elements that spread props (`{...props}`) are skipped |
| CS-PF-002 | warn | Hero image loaded lazily | `loading="lazy"` on an `<img>` whose tag mentions `hero`, or on the first image of a whole HTML document |
| CS-PF-003 | warn | Render-blocking third-party script in `<head>` | `<script src="https://...">` inside `<head>` with no `async`, `defer`, or `type="module"` (HTML files only) |
| CS-PF-004 | hint | Document with no doctype | `<html>` with no `<!doctype html>` (HTML files only) |
| CS-PF-005 | warn | Insecure `http://` resource on the page | `src`, stylesheet `href`, or CSS `url()` using `http://`. `localhost`, `127.0.0.1`, and `0.0.0.0` are allowed |
| CS-PF-006 | warn | Third-party script with no pinned version | A script from unpkg or jsDelivr (`npm/`) with no `@version`, or any script URL using `@latest` or `/latest/` |

## Not detected by the scanner

- Whether the largest above-the-fold image is an `<img>` in the HTML with `fetchpriority="high"`. The scanner only catches the lazy case.
- Late-loading content that pushes the page down (banners, ads, web fonts) and layout shift in general.
- Real Core Web Vitals. These are field data from real users, so a model that has none must not invent them.

## How to fix

1. Give every media element `width` and `height`, or an `aspect-ratio`, so the browser can reserve space.
2. Keep the hero image eager: an `<img>` in the HTML with `fetchpriority="high"`. Lazy-load only what is below the fold.
3. Add `defer` or `async` to third-party scripts, or load them on interaction.
4. Pin every third-party script to an exact version, and prefer a version that has been public for a while.
5. Serve every resource over `https://`.

## Valid exceptions

Add an entry to `.clearslop/allow.json` with a reason when: a script must run before first paint (for example a theme flash guard that is small and inline), an `http://` URL is an XML namespace or a local development address, or dimensions are supplied by a wrapper component the scanner cannot see.
