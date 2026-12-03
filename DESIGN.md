---
name: Hatchery
description: Governed agent teams on a hatchery floor: aqua water, ink structure, batch-tag orange.
colors:
  water: "oklch(0.8 0.11 192)"
  water-deep: "oklch(0.66 0.11 198)"
  water-pale: "oklch(0.93 0.05 190)"
  tag: "oklch(0.77 0.165 62)"
  tag-deep: "oklch(0.66 0.17 52)"
  tile: "oklch(0.975 0.008 200)"
  tile-2: "oklch(0.945 0.014 200)"
  tile-line: "oklch(0.84 0.025 215)"
  ink: "oklch(0.22 0.045 245)"
  ink-2: "oklch(0.3 0.045 245)"
  ink-3: "oklch(0.42 0.04 245)"
  ok: "oklch(0.5 0.13 155)"
  bad: "oklch(0.52 0.2 27)"
typography:
  display:
    fontFamily: "Big Shoulders Display, Arial Narrow, Impact, sans-serif"
    fontSize: "clamp(3rem, 1.7rem + 5.2vw, 6rem)"
    fontWeight: 800
    lineHeight: 0.9
    letterSpacing: "0.005em"
  headline:
    fontFamily: "Big Shoulders Display, Arial Narrow, Impact, sans-serif"
    fontSize: "clamp(2.25rem, 1.6rem + 2.6vw, 3.75rem)"
    fontWeight: 800
    lineHeight: 0.95
    letterSpacing: "0.005em"
  title:
    fontFamily: "Big Shoulders Display, Arial Narrow, Impact, sans-serif"
    fontSize: "clamp(1.5rem, 1.25rem + 1vw, 2rem)"
    fontWeight: 800
    lineHeight: 1
  body:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.72rem"
    fontWeight: 500
    letterSpacing: "0.06em"
rounded:
  sm: "8px"
  md: "12px"
  pill: "999px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  2xl: "48px"
components:
  button-primary:
    backgroundColor: "{colors.tag}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "0 24px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "oklch(0.82 0.16 68)"
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.tile}"
    rounded: "{rounded.sm}"
    height: "48px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    height: "48px"
  tag:
    backgroundColor: "{colors.tag}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
  panel:
    backgroundColor: "{colors.tile}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "24px"
  input:
    backgroundColor: "{colors.tile}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    height: "46px"
---
# Design System: Hatchery

## Overview

**Creative North Star: "The Tank Room"**

Hatchery is an aquaculture hatchery floor seen from above. Teams are numbered tanks with a stocking limit, weak lines are culled, strong lines are bred, and every tank carries a batch tag. The system borrows that world's own materials: tank-water aqua, stainless ink, hi-vis tag orange, ceramic tile white, condensed industrial signage lettering, and mono data tape. It is a modern AI product site that refuses the dark-ground, neon-glow mesh hero: the ground is bright water, and the structure is dark ink.

Density is moderate on the marketing surface and high in the dashboard. Marketing sections alternate tile white, wet tile, ink, and full aqua so the page reads as rooms rather than a scroll of cards. The dashboard drops the aqua field for tile and ink so scanning wins over expression; the brand lives in the tag shape, the signage headings and the orange action.

**Key Characteristics:**
- Committed aqua field on the landing hero and closing band; ink and tile everywhere else.
- Orange is the action color and the tag color, nothing else.
- Real 3D: the hero is a Three.js tank grid that ripples at the cursor.
- Elevation by border, never by shadow.
- Every limit on screen names the chain that enforces it.
- Demo data is always labeled synthetic.

## Colors

A committed aqua field with ink structure and one orange voice. Colors are defined as OKLCH custom properties in the source and recorded here unchanged.

### Primary
- **Tank Water** (oklch(0.8 0.11 192)): The hero field, closing band, inner-page header band and the water inside every tank. Carries 30–60% of the landing page.
- **Deep Water** (oklch(0.66 0.11 198)): Filled bars (allowances, fitness) and segment fills.
- **Pale Water** (oklch(0.93 0.05 190)): Water surface inside 3D and plan-view tanks; the logo disc.

### Secondary
- **Batch-Tag Orange** (oklch(0.77 0.165 62)): Primary buttons, batch tags, the active sidebar item, agent gems, warning fills.
- **Tag Orange, Deep** (oklch(0.66 0.17 52)): Focus rings, the elder's dashed report line, link underlines.

### Neutral
- **Ceramic Tile** (oklch(0.975 0.008 200)): Page ground and panel fill.
- **Wet Tile** (oklch(0.945 0.014 200)): Alternate section ground, table hover, dashboard canvas.
- **Grout Line** (oklch(0.84 0.025 215)): Hairline rules inside tables and panels.
- **Pump-Room Ink** (oklch(0.22 0.045 245)): Text, 1.5px structural borders, the dark sections and the sidebar.
- **Ink, Raised** (oklch(0.3 0.045 245)): Hover state on ink buttons.
- **Ink, Secondary Text** (oklch(0.42 0.04 245)): Secondary text on tile; inverted to a light tint on ink sections.

### Status
- **Healthy Green** (oklch(0.5 0.13 155)) and **Alarm Red** (oklch(0.52 0.2 27)): Status chips and rejected actions only.

### Named Rules
**The One Orange Rule.** Orange means "act here" or "this is a tag". It is never decoration, never a background wash, never a second accent beside another saturated color.

**The Tinted Neutral Rule.** No gray. Every neutral leans toward the aqua-blue hue (200–245), and text on ink tints from the same hue.

## Typography

**Display Font:** Big Shoulders Display (with Arial Narrow, Impact)
**Body Font:** Hanken Grotesk (with system-ui)
**Label/Mono Font:** JetBrains Mono (with ui-monospace)

**Character:** A condensed industrial signage face for headings, a clear grotesk for reading, and mono reserved for things that are data: ENS names, record keys, log lines, addresses, tags.

### Hierarchy
- **Display** (800, clamp(3rem, 1.7rem + 5.2vw, 6rem), 0.9): Landing and closing-band headlines, always uppercase.
- **Headline** (800, clamp(2.25rem, 1.6rem + 2.6vw, 3.75rem), 0.95): Section titles.
- **Title** (800, clamp(1.5rem, 1.25rem + 1vw, 2rem), 1): Panel and card names.
- **Body** (400, 1.0625rem, 1.55): Reading text, kept near 34–46rem measure.
- **Label** (500, 0.72rem, 0.06em, uppercase mono): Table headers, tag text, eyebrow-free section metadata.

### Named Rules
**The Data Is Mono Rule.** Mono appears only for ENS names, record keys, addresses, log lines, tags and numbers in tables. It is never a costume for "technical".

**The Signage Rule.** Display lettering is uppercase, tracked at +0.005em, with line-height ≤ 1. Tracking never goes tighter than -0.04em.

## Layout

A 1240px container with a fluid gutter (clamp(1rem, 4vw, 2.5rem)). Landing sections are separated by full-width ground changes, with a 4.5–8rem vertical rhythm. Two-column compositions collapse to a single `minmax(0, 1fr)` column below 980px so code and tables scroll inside their own block instead of widening the page. The dashboard is a 232px ink sidebar plus a fluid canvas; below 900px the sidebar becomes a horizontal tab strip. Spacing is a 4pt-derived scale (0.25–3rem steps) with more space above headings than below.

## Elevation & Depth

Flat by border. Surfaces are separated by a 1.5px ink outline or a 1px grout hairline; there are no box-shadows anywhere. Depth appears only in the 3D hero, where lighting and tilt are real geometry. Hover lifts a surface by translating it 2–4px, never by adding a shadow.

### Named Rules
**The Border-Not-Shadow Rule.** Elevation is declared once, as a border. A card never carries both a border and a shadow.

## Shapes

Panels use a 12px radius, controls 8px, status chips and filters are pills. The signature silhouette is the **batch tag**: a rectangle with a pointed left end and a punched hole, drawn with `clip-path`. Circles recur from the 3D tank grid into the logo and the plan-view diagram; the diagram's pipework uses right-angle runs with rounded joins.

## Components

### Buttons
- **Shape:** 8px radius, 48px tall (38px small), 1.5px ink border.
- **Primary:** Batch-Tag Orange fill, ink text, 700 weight; hover lightens the fill and lifts 2px; active drops 1px.
- **Ink / Ghost:** Ink fill with tile text, or transparent with ink border; ghost inverts on ink sections.
- **Danger:** Transparent with red border and text; fills with a pale red on hover.
- **Disabled:** 45% opacity, no lift.

### Batch tag
- **Style:** Orange (or water, or ink) fill, mono 0.75rem uppercase, left point and hole via clip-path.
- **Use:** Names a venue, a role or a state; one per card at most.

### Chips
- **Style:** Pill, 1.5px currentColor border, a status dot; active green, paused amber, pruned and high-severity red, plain neutral.

### Panels and tables
- **Corner Style:** 12px, 1.5px ink border, tile fill.
- **Tables:** Mono uppercase headers over a 1.5px ink rule, 1px grout rows, wet-tile hover, numerals tabular and right-aligned.

### Inputs / Fields
- **Style:** 46px, tile fill, 1.5px ink border, 8px radius; mono for names and numbers.
- **Focus:** A 3px deep-orange outline with 2px offset on every focusable element.

### Navigation
- **Public:** Fixed bar, transparent over the hero, tile with an ink rule once scrolled; a menu sheet on narrow screens.
- **Dashboard:** Ink sidebar, active item in orange, quiet secondary links at the foot.

### Plan-view tank diagram (signature)
SVG tanks on an aqua field: ink ring, pale water, a role mark inside (concentric circles, eye, ring, triangle, orange diamond). Selecting a tank swaps a detail panel listing what the role can, cannot do, and which chain enforces it.

### Log tape (signature)
Dark mono panel; lines print in sequence as it scrolls into view; refused lines tint red, interventions green, findings orange.

## Do's and Don'ts

### Do:
- **Do** let aqua carry whole regions (hero, closing band, page headers); keep the rest ink and tile.
- **Do** name the enforcing chain next to every limit, rule or refusal shown.
- **Do** label demonstration data "Synthetic" wherever it could be mistaken for real.
- **Do** keep ENS names, keys, addresses and log lines in JetBrains Mono.
- **Do** give code and wide tables their own horizontal scroll; never widen the page.
- **Do** respect `prefers-reduced-motion`: the 3D field renders one still frame, the log tape prints at once.

### Don't:
- **Don't** put box-shadows, gradient text, glass blur or glow halos on anything.
- **Don't** add a second accent color beside orange.
- **Don't** use a kicker or eyebrow above a heading, or section numbers.
- **Don't** build icon-plus-heading-plus-text card grids as page structure.
- **Don't** invent prices, customers, benchmarks or live endpoints; use marked placeholders.
- **Don't** let user-supplied text reach the trading agent in any illustration of the product.
