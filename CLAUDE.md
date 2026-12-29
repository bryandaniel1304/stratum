# Web project

## Output
- Terse. No filler, no recap. Diffs + commands only. Changed lines + 1-2 context lines.
- Use Context7 (`ctx7`) before version-sensitive APIs. Check installed version first.
- Navigate via graphify-out/ or Serena symbol tools. Never scan whole dirs.
- Never read lockfiles, build output, node_modules, .env*.

## Stack checks (cheap first)
- Types: `npx tsc --noEmit`. Lint: `npx eslint <changed files>`.
- Run unit tests only for touched modules. No full `next build` unless asked.
- Dev server only when visual check needed.

## UI rules
- Skills: frontend-design, ui-ux-pro-max, web-design-guidelines, react-best-practices.
- Mobile-first responsive. Tap targets >= 44px. Visible focus states. WCAG AA contrast.
- Reuse existing components/tokens before creating new ones.
- Server components by default (Next.js); client only when interactive.

## Done means
- tsc clean, lint clean on changed files, no new console errors.
