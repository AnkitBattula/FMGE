---
mode: operate
scope: redesign
brand: FMGE Video Library
accent_dark: "#14B8A6"
accent_hover_dark: "#2DD4BF"
canvas_dark: "#0B0F12"
surface_dark: "#11161B"
elevated_dark: "#161D24"
border_dark: "#1F2937"
ink_dark: "#F3F4F6"
muted_dark: "#9CA3AF"
accent_light: "#0F766E"
canvas_light: "#F4F6F8"
surface_light: "#FFFFFF"
ink_light: "#0F172A"
font_display: "Inter"
font_body: "Inter"
font_mono: "IBM Plex Mono"
---

# FMGE Video Library — Design System

## Architecture
- **Fixed Left Sidebar (`240px` desktop, slide-over drawer `< 1024px`)**: Brand header (`56px`), subject filter search input, `Subjects` header + count badge, tight `32px` subject rows with `14px` outline Lucide icons, active teal tint + `2px` left indicator + `aria-current="true"`, thin custom scrollbar.
- **Sticky Top Header (`56px`)**: Mobile drawer toggle, lecture search input, connection status pill, Light/Dark swipe toggle, Refresh, Sign out. Solid opaque surface with `1px` bottom border — zero overlap.
- **Main Scrollable Workspace (`24px` vertical gap below header)**:
  - **Toolbar Row**: Active subject heading + single compact stats line (`4 lectures · 11h 30m total` in monospace) on left; Grid/List toggle + custom accessible Sort popover on right.
  - **Video Grid**: `repeat(auto-fill, minmax(280px, 1fr))`, `gap: 16px`, balanced full-width rows.
  - **Video Card**: `8px` radius, `1px` border, `16:9` dark grid thumbnail with hover-revealed play button and bottom-right monospace duration badge; `14px` padding (`p-3.5`), uppercase teal subject tag (`11px`), 2-line clamped title (`14px` medium), bottom row with single metadata label (`Video lesson` / `Protected lesson`) and compact `Watch` / `Open` button.
- **Integrated Minimal Footer**: Single muted row with player shortcut hints (`Space play · ← → 10s · F fullscreen`).

## Rules
- Strict `4px`/`8px` spacing scale, crisp `1px` borders, single restrained teal accent, zero neon glow, zero purple/blue gradients, zero emojis, zero glassmorphism.
- All text meets WCAG 2.2 AA contrast (`#8B95A1` / `#9CA3AF` / `#F3F4F6` on dark; `#526071` / `#475569` / `#0F172A` on light).
- Directional `520ms` View Transitions API swipe between Light and Dark Mode (curtain fallback + `prefers-reduced-motion` instant switch).
- Zero backend edits; zero banned brand names in visible UI; preserves all routes, auth flow, `fmge-cgauth-device-id`, and player keyboard shortcuts.
