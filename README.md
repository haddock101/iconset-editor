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

## Icons

Each icon is a standalone file in [`src/icons/`](src/icons), 24×24 viewBox, `stroke="currentColor"`,
round caps and joins. To add an icon, drop an `.svg` file in that folder: its file name becomes
its name in the app, and the file's contents are exactly what "click to copy" puts on the clipboard.

## Editing icons

Hover an icon and choose **Edit** to open the editor: the SVG markup next to a live preview on a
24×24 grid (dashed line = 2px keyline), plus previews at 16–48 px.

Under `npm run dev`, **Save** (or ⌘S / Ctrl+S) writes the change back to `src/icons/<name>.svg`
via a small dev-server plugin ([`vite-plugins/save-icons.js`](vite-plugins/save-icons.js)), and the
grid updates in place. **Duplicate** saves what's in the editor as a new icon (suggested name
`<name>-copy`; any unsaved edits go into the copy, the original stays unchanged) and switches to
it. Review and commit the changes with git as usual. The built static site has no Save or
Duplicate; Copy and Download still work there.
