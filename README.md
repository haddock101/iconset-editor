# Iconset extension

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
