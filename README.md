# iconset-editor

An extension to the [Feather](https://feathericons.com) iconset: new glyphs drawn in the
original style, plus a small web app to preview them (stroke width, size, color, dark mode)
and copy any icon's SVG to the clipboard.

Originally a [CodePen](https://codepen.io/haddock101/pen/BaLLpbY).

## Development

```sh
npm install
npm run dev      # dev server with hot reload
npm run build    # static site in dist/
npm run preview  # serve the built site
```

Live at https://iconset.shse.se/. `npm run deploy` builds and uploads `dist/` to the host with
rsync (`npm run push` uploads only); files listed in `.rsync-exclude` are left alone on the server.

## Icons

Each icon is a standalone file in [`src/icons/`](src/icons), 24×24 viewBox, `stroke="currentColor"`,
round caps and joins. To add an icon, drop an `.svg` file in that folder: its file name becomes
its name in the app, and the file's contents are exactly what "click to copy" puts on the clipboard.

## Editing icons

Hover an icon and choose **Edit** to open the editor: the SVG markup next to a live preview on a
24×24 grid (dashed line = 2px keyline), plus previews at 16–48 px.

**Node properties**: put the text cursor in an element and its attributes show as fields under the
preview; in a path's `d`, the command under the cursor shows instead (a curve's X1 Y1 X2 Y2 X Y, an
arc's radii and flags…), and in a polyline's `points`, the point. The selection is highlighted in
the preview with handles to drag (end points, curve control points, a circle's radius, a rect's
corner), snapping to 0.5 (⌥ for 0.01). Dragging a path point carries its curve handles along, and
a relative command after it is offset so the rest of the path stays put. For a path command, the
buttons L H V C S Q T A change its type and **Relative** switches it between absolute and relative
coordinates, keeping its start and end: a quadratic or an arc becomes an exact cubic (one per 90°
of arc), a line becomes a straight curve with handles at its thirds, anything becomes a half-circle
arc. H and V keep one coordinate of the end point. A smooth S/T after it is rewritten as C/Q so its
shape doesn't change. **Split** inserts a node in the middle of the command without changing the
shape (a curve is split exactly, an arc into two arcs), ready to drag. **Delete** removes the
command, i.e. its end node: the next command runs from the previous point, and every other node
stays where it is. Fields step with ↑/↓
(⇧ ×10, ⌥ ×0.1); in the markup, ⌥↑/⌥↓ nudges the number at the cursor. Click a shape in the
preview to jump to its markup. Every change is written into the text, at the value's own place.

Under `npm run dev`, **Save** (or ⌘S / Ctrl+S) writes the change back to `src/icons/<name>.svg`
via a small dev-server plugin ([`vite-plugins/save-icons.js`](vite-plugins/save-icons.js)), and the
grid updates in place. **Duplicate** saves what's in the editor as a new icon (suggested name
`<name>-copy`; any unsaved edits go into the copy, the original stays unchanged) and switches to
it. **Clean up** normalizes SVG pasted from a drawing app to the set's conventions: the
standard root attributes (`stroke="currentColor"`, stroke width 1, round caps and joins), no inline
styles, hard-coded colors or stroke settings on the shapes, no editor metadata. Geometry and
transforms are left alone. A whole SVG **pasted** into the editor whose viewBox isn't
`0 0 24 24` is scaled (uniformly, centered) to fill the 24×24 grid. The scale is written into the
coordinates, not added as a transform, so stroke widths scale with it and stay consistent; one with
no viewBox or size is fitted to its drawing, inside the keyline. ⌘Z undoes the resize. Review and commit the changes with git as usual. The built static site has no Save or
Duplicate; Copy and Download still work there.
