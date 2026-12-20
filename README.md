# iconset-editor

[![Tests](https://github.com/haddock101/iconset-editor/actions/workflows/test.yml/badge.svg)](https://github.com/haddock101/iconset-editor/actions/workflows/test.yml)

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
npm test         # all tests (see Testing)
```

Live at https://iconset.shse.se/. `npm run deploy` builds and uploads `dist/` to the host with
rsync (`npm run push` uploads only); files listed in `.rsync-exclude` are left alone on the server.
The build includes the PHP API (`api/` is copied to `dist/api`, without `.env`).

## Testing

`npm test` runs everything with Node's built-in test runner, no extra packages (about 20 s):

- [`test/unit/`](test/unit): path data parsing and editing (type changes, split, delete),
  rounding, moving and scaling (every subpath of every icon), and the checker and its fixes
  (Fix all on every icon moves no point more than 0.05), applying transforms, and the export
  formats (every icon's React component, compiled and run, draws exactly the icon). Only needs Node; `npm run test:unit`
  runs just these.
- [`test/browser/`](test/browser): the app under `npm run dev` in headless Chrome: grid, search,
  export (SVG, sprite, PNG, React), the editor, saving, Duplicate/Rename/New icon, Clean up, Round, paste-to-fit
  (compared pixel by pixel), node properties and handles, shapes kept by type changes and splits,
  undo, the checker's badges, list and fixes, move & scale, compare, and the phone layout.
- [`test/api/`](test/api): the PHP API and the site with its database: accounts, conflicts,
  history, rename, delete, import, unsafe markup, password reset, and a backup that restores.

On GitHub, [`.github/workflows/test.yml`](.github/workflows/test.yml) runs `npm test` and the build
on every push and pull request, on Ubuntu with its Chrome and MySQL and PHP 8.3. There
`REQUIRE_ALL_TESTS=1` turns a missing tool into a failure instead of skipped tests; `CI` runs
Chrome without its sandbox, which the runner doesn't allow.

The browser and site tests run from a temporary copy of the project, so they never change
`src/icons`. The site tests create the MySQL database `iconset_test` and drop it afterwards; they
connect as `root` without a password on 127.0.0.1 unless `TEST_DB_USER`, `TEST_DB_PASS`,
`TEST_DB_HOST` or `TEST_DB_NAME` say otherwise. Tests that need Chrome (or `CHROME_PATH`), PHP or
MySQL are skipped, with the reason, when those aren't there.

## Icon database and editor accounts

On the site, the icons live in a MySQL database behind a small PHP API ([`api/`](api)), so editors
can add, change and delete icons from the browser and every change is kept as a revision:

- **Anyone** can browse, copy and download. **Editors** sign in (top right) to save. Only emails
  listed in `EDITOR_EMAILS` (in the server's `api/.env`) can create an account; removing an email
  takes its editing rights away. Forgotten passwords get a reset link by email.
- **Save** stores a new revision. If someone else saved the icon after you opened it, you're asked
  whether to replace their version (it stays in the history) or keep editing.
- **History** lists an icon's revisions with a thumbnail, date and author; pick one to load it,
  Save to make it current. **Delete** keeps the history: create a **New icon** with the same name to bring any
  revision back. **Rename** takes the whole history along (with a "Renamed from" entry on top);
  the old name is left as deleted, so its built-in copy stays hidden and `pull-icons` removes its
  file. Renaming back works too.
- The **database is the source of truth**. Icons in `src/icons` it doesn't have yet are still shown
  (and imported on their first save); the **Import them** banner copies all of them in at once.
  `npm run pull-icons` writes the database's icons into `src/icons` (and removes deleted ones), so
  git and the built-in fallback follow the site. Set `ICONSET_API` to pull from another API.
- The other way round, `npm run push-icons` lists icons edited in `src/icons` that differ from the
  database, and `npm run push-icons -- --apply` signs in (asks for your editor email and password)
  and saves them as new revisions (`--note "…"` for their history). It only updates icons the
  database already has, and skips any whose version on the site was never in git, i.e. changed on
  the site meanwhile: run `pull-icons` first and compare.
- **Tags** are kept in their own table (`icon_tags`), not in the revisions: changing them makes no
  new version of the drawing. They follow an icon when it's renamed and stay when it's deleted.
  An icon the database has no tags for shows the ones in `src/tags.json`. `pull-icons` writes the
  database's tags into `src/tags.json`; `push-icons` sends the file's tags for icons the database
  has none for yet, and reports (doesn't overwrite) icons whose tags were edited on the site.
  An existing database gets the new table by itself on the first request.
- `npm run fix-icons` runs the checker's Fix all (see below) on every file in `src/icons` and lists
  what it would fix; `-- --apply` writes the files, to review with `git diff`, commit and send with
  `push-icons`.

Running it locally (PHP 8.1+ and MySQL):

```sh
cp api/.env.example api/.env   # database settings and EDITOR_EMAILS
npm run api                    # API on http://127.0.0.1:8787 (creates the tables on first request)
npm run dev:api                # the app, using that API instead of src/icons files
```

On the server: create a MySQL database and user, put `api/.env` in the site's `api/` folder by hand
(deploys never upload or delete it), and allow `.htaccess` overrides (`AllowOverride All`).

### Backups

Every night at 03:17 a cron job on the host runs [`api/backup.php`](api/backup.php), which writes a
complete, gzipped `mysqldump` (icons, every revision, accounts) to `~/iconset-backups/`, outside
the web root. It keeps 30 days plus the 1st of every month; a failed run leaves the last good
backup in place and is logged in `~/iconset-backups/backup.log`. The cron line:

```
17 3 * * * /usr/local/bin/php /var/www/shse.se/iconset/api/backup.php /var/www/shse.se/iconset-backups >> /var/www/shse.se/iconset-backups/backup.log 2>&1
```

`npm run backup:pull` copies them to `backups/` here (not in git), so there's a copy off the host.
To restore one: `gunzip < iconset-YYYY-MM-DD.sql.gz | mysql -h HOST -u USER -p DBNAME`.

## Icons

Each icon is a standalone file in [`src/icons/`](src/icons), 24×24 viewBox, `stroke="currentColor"`,
round caps and joins. To add an icon, drop an `.svg` file in that folder: its file name becomes
its name in the app, and the file's contents are exactly what "click to copy" puts on the clipboard.

Each icon also has **tags**, words to find it by besides its name (`trash` has delete, remove, bin,
garbage, discard), kept by icon name in [`src/tags.json`](src/tags.json). Hover an icon to see them.

**Search** above the grid filters by name and tags: every word typed must appear in the name or in
a tag (`chevron up` finds `chevron-up`, `garbage` finds `trash`; hyphens count as spaces). Press
`/` anywhere to jump to it, Esc to clear.

**Export icons…** downloads all icons, or just the ones search (and the checker filter) shows
([src/export.js](src/export.js)), as:

- **SVG files**: a zip with each icon's file as it is;
- **SVG sprite**: one `iconset-editor-sprite.svg` with a `<symbol id="icon-bell">` per icon (the
  prefix can be changed), drawn with `<svg><use href="iconset-editor-sprite.svg#icon-bell"/></svg>`
  in the text color; ids inside icons get the icon's name in front, so they can't clash;
- **React**: a zip with a component per icon (`BellIcon.jsx`; the `Icon` suffix keeps names like
  `Map` off JavaScript's own), an `index.js` and TypeScript types. Props: `size` (default 24),
  `strokeWidth`, and any other for the `<svg>` (`className`, `color`, `aria-label`, a `ref`);
- **Vue**: the same as single-file components (`BellIcon.vue`) with an `index.js`;
- **PNG**: a zip with a folder per size (16–512 px), in the color and stroke width picked (they
  start as the page's);
- **JSON**: every icon's name, tags and markup in one file.

The zips include the tags as `tags.json`. The dialog remembers what was picked.

## Editing icons

Hover an icon and choose **Edit** to open the editor: the SVG markup next to a live preview on a
24×24 grid (dashed line = 2px keyline), plus previews at 16–48 px. Under the markup, **Tags** lists
the icon's tags, separated by commas; **Save** (or Enter in the field) saves them with the
drawing, Revert brings back the saved ones, and Duplicate and Rename take them along. They're
lowercased, with letters, digits, spaces and hyphens, at most 30 of up to 40 characters.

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

**Move & scale** (the button in the preview's corner) puts a box around the shape under the cursor,
or in a path's `d` around the subpath under it (**Whole path** for all of it): drag inside it to
move it, its top left corner snapping to the 0.5 grid, or a corner to scale it from the opposite
one (⌥ for 0.01 steps). Its X, Y, W and H fields move it and scale it from its top left corner (↑/↓
step them), **Lock ratio** keeps its proportions (always for circles and for arcs whose ellipse is
tilted), and ⇆ ⇅ flip it. The box is the drawing itself, curves and arcs measured along, so it lines
up with the keyline. Everything is written into the coordinates, never as a `transform`: stroke
widths stay 1, relative commands are rewritten from the rounded points (no drift along the path),
arc radii scale and a flipped arc turns the other way. A whole drag, or typing in one field, is one
undo step.

**Compare** (the button in the preview's other corner) draws another icon, picked by name, or the
**Saved version** faintly behind the one being edited, in blue: to line related icons up (android
and android-alt) or see what an edit, a Fix all or a Scale to fit changed. In History each revision
has a **Compare** button too. It turns off when another icon is opened.

**Undo / Redo** (↶ ↷ in the editor's header, ⌘Z / ⇧⌘Z, Ctrl+Z / Ctrl+Y) cover everything: typing in
the markup and every node property edit. Each edit is one step: a whole handle drag, typing in one
field, a burst of ⌥↑/⌥↓ nudges on one number, a type or Split/Delete button, Round, Clean up,
Revert, a pasted SVG's resize or loading a revision from History. Typing in the markup is grouped
like a text editor's. Opening another icon starts a fresh history.

**Check**, under the markup, lists what breaks the set's conventions, live as you type; click a
finding to select what it's about (and show it under Properties). In the grid, icons with errors
get a red count and icons with only warnings an amber dot, and the menu next to the search box
shows just those (**Needs work**, **Errors**). The checks ([src/check-svg.js](src/check-svg.js)):

- errors: a viewBox other than 0 0 24 24, a shape drawn twice, drawing outside the canvas, path data
  that can't be read to the end, an icon that draws nothing;
- warnings: drawing outside the 2px keyline (measured along curves and arcs, pointing at the
  command that reaches out), a corner of straight lines just off the 0.5 grid (within 0.05: 11.98
  for 12; points placed well off it and curve points are left alone), commands that go nowhere,
  numbers with more than 3 decimals (**Round** fixes them), transformed shapes (their points
  can't be checked; Clean up applies the transform), and root attributes, paint, styles or
  elements that Clean up would fix or remove. Dots (a subpath under 0.1, like `M12,17h.01`) are
  drawn on purpose and not flagged.

Most findings have a fix button: **Snap** moves a corner onto the grid the way dragging it would
(curve handles come along, and the rest of the path stays put; a vertical or horizontal line moves
across as a whole), **Delete** removes a command that goes nowhere, a copy of a shape or a shape that
draws nothing, **Remove** drops path data that isn't drawn anyway, **Round** rounds to 3 decimals,
**Clean up** runs Clean up and **Fit** scales a drawing with another viewBox to 24×24. Keyline and
canvas findings get **Scale to N%** (or **Move in**, when the drawing fits but sits off to a side):
the whole icon, every shape, is scaled evenly around the drawing's center to 20 at its largest
and moved inside 2–22, written into the coordinates as Move & scale does; not offered when
something in the icon can't be moved (a transform, `<use>`, text); Fix all runs Clean up first,
which applies transforms where it can. **Fix all** applies all of them
except Fit, deletions first and scaling last, as one undo step. Apart from snaps (at most 0.05) and
scaling to fit, none of them change the drawing. With another viewBox than 0 0 24 24 the keyline,
canvas and grid aren't checked until Fit has put it in the set's units.

**Round** rounds every coordinate to the precision picked next to it (1, 0.1, 0.01 or 0.001):
path data, polyline/polygon points and the positions and sizes of shapes; viewBox, stroke widths
and transforms are left alone. In paths the absolute points are rounded, and relative commands are
rewritten from the rounded points, so errors don't add up along the path. Radii and sizes never
round down to 0.

On the site, **Save** (⌘S / Ctrl+S), **Duplicate**, **Rename**, **New icon**, **Delete** and **History** go to
the icon database (see above). Under plain `npm run dev`, **Save** writes the change back to
`src/icons/<name>.svg` (and **Rename** renames the file) via a small dev-server plugin ([`vite-plugins/save-icons.js`](vite-plugins/save-icons.js)), and the
grid updates in place. **Duplicate** saves what's in the editor as a new icon (suggested name
`<name>-copy`; any unsaved edits go into the copy, the original stays unchanged) and switches to
it. **Clean up** normalizes SVG pasted from a drawing app to the set's conventions: the
standard root attributes (`stroke="currentColor"`, stroke width 1, round caps and joins), no inline
styles, hard-coded colors or stroke settings on the shapes, no editor metadata. Transforms are
applied to the coordinates ([src/bake-transforms.js](src/bake-transforms.js)): a group passes its
transform on to what's inside, paths, lines and polylines are rewritten point by point, and a
circle, ellipse or rect stays one while it can (a circle under a rotation or mirror, an ellipse or
rect under moves and scales along the axes) and otherwise becomes a path. A transform that scales
leaves the strokes at the set's width rather than scaled. Transforms stay where they can't be
applied: on `<use>`, text or images, on what a `<use>` draws, on shapes with a clip path, mask,
filter or gradient, and on a group with any of those inside. Other geometry is left alone. A whole SVG **pasted** into the editor whose viewBox isn't
`0 0 24 24` is scaled (uniformly, centered) to fill the 24×24 grid. The scale is written into the
coordinates, not added as a transform, so stroke widths scale with it and stay consistent; one with
no viewBox or size is fitted to its drawing, inside the keyline. ⌘Z undoes the resize. Under `npm run dev`, review and commit the changes with git as usual.
Copy and Download work for everyone.
