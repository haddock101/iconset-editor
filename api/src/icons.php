<?php

// Icons and their revisions.
//
//   GET    /icons                      the current set, and the names of deleted icons (public)
//   POST   /icons {name, svg, note?, tags?}   a new icon (or bring back a deleted one)
//   PUT    /icons/{name} {svg, base_revision, note?}   save a new version
//   DELETE /icons/{name} {base_revision}               delete (a revision without svg)
//   GET    /icons/{name}/revisions     every version, newest first
//   POST   /icons/{name}/rename {to}   rename, taking the whole history (and the tags) along
//   PUT    /icons/{name}/tags {tags}   replace its tags (search words)
//   POST   /icons/import {icons: [{name, svg}]}        add icons that the database has never had
//
// Everything but GET /icons needs a signed-in editor. Revisions are only ever added, never
// changed (except for the name they belong to, when an icon is renamed). Saving and deleting name the revision they started from (base_revision): if someone
// else saved in between, the answer is 409 with the current version, so nothing is overwritten
// unseen.

const ICON_NAME = '/^[a-z0-9][a-z0-9-]{0,63}$/';
const MAX_SVG_BYTES = 100000;
const MAX_IMPORT = 2000;
const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 40;

// Tags: words or short phrases to find the icon by. Lowercased, spaces collapsed, no duplicates;
// letters (any script), digits, spaces and hyphens. The same rules as normalizeTags in src/tags.js.
function tagsField($value): array {
    if (!is_array($value) || !array_is_list($value)) {
        fail(400, 'tags must be a list of strings');
    }
    $tags = [];
    foreach ($value as $tag) {
        if (!is_string($tag)) {
            fail(400, 'tags must be a list of strings');
        }
        $tag = mb_strtolower(trim(preg_replace('/\s+/u', ' ', $tag)));
        if ($tag === '') {
            continue;
        }
        if (mb_strlen($tag) > MAX_TAG_LENGTH || !preg_match('/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u', $tag)) {
            fail(400, "\"$tag\" isn't a tag: letters, digits, spaces and hyphens, at most " . MAX_TAG_LENGTH);
        }
        $tags[$tag] = true;
    }
    if (count($tags) > MAX_TAGS) {
        fail(400, 'at most ' . MAX_TAGS . ' tags');
    }
    return array_keys($tags);
}

function setTags(PDO $pdo, string $name, array $tags, int $userId): void {
    $pdo->prepare(
        'INSERT INTO icon_tags (icon, tags, user_id, updated_at) VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE tags = VALUES(tags), user_id = VALUES(user_id), updated_at = NOW()'
    )->execute([$name, json_encode($tags, JSON_UNESCAPED_UNICODE), $userId]);
}

// The icon columns every answer needs: its current revision's markup, and its tags (NULL when
// the database has none for it).
const ICON_SELECT = 'SELECT i.name, i.revision_id, i.deleted, i.updated_at, r.svg, t.tags FROM icons i
     JOIN icon_revisions r ON r.id = i.revision_id LEFT JOIN icon_tags t ON t.icon = i.name';

function iconName(?string $value): string {
    if (!is_string($value) || !preg_match(ICON_NAME, $value)) {
        fail(400, 'name must be lowercase letters, digits and hyphens (at most 64)');
    }
    return $value;
}

// An icon's markup: a whole <svg> document with nothing in it that could run as script,
// since every visitor's browser puts it into the page.
function svgField($value): string {
    if (!is_string($value)) {
        fail(400, 'svg must be a string');
    }
    $svg = trim($value);
    if (strlen($svg) > MAX_SVG_BYTES) {
        fail(400, 'svg is too large');
    }
    if (!preg_match('/^<svg[\s>]/', $svg) || !preg_match('/<\/svg>$/', $svg)) {
        fail(400, 'svg must be a single <svg> … </svg> element');
    }
    $unsafe = '/<\s*(script|foreignObject|iframe|object|embed|style|!DOCTYPE|!ENTITY|\?)|\son[a-z]+\s*=|javascript:|data:text\/html/i';
    if (preg_match($unsafe, $svg)) {
        fail(400, 'svg contains scripts, styles or other content that is not allowed');
    }
    return $svg;
}

function noteField(array $input): ?string {
    return array_key_exists('note', $input) && $input['note'] !== null ? stringField($input, 'note', 200, true) : null;
}

function formatIcon(array $row): array {
    return [
        'name' => $row['name'],
        'svg' => $row['svg'],
        'revision' => (int) $row['revision_id'],
        'updated_at' => iso($row['updated_at']),
        'tags' => $row['tags'] === null ? null : json_decode($row['tags'], true),
    ];
}

// The icon row with its current revision, locked for the rest of the transaction
function lockIcon(PDO $pdo, string $name): ?array {
    $stmt = $pdo->prepare(ICON_SELECT . ' WHERE i.name = ? FOR UPDATE');
    $stmt->execute([$name]);
    return $stmt->fetch() ?: null;
}

// Every revision moves to the new name, and gets a "Renamed from" revision on top so the history
// shows who renamed it when. The old name keeps a deletion revision ("Renamed to"), so the
// built-in copy of the icon under the old name stays hidden and pull-icons removes its file.
function renameIcon(PDO $pdo, string $from, string $to, int $userId): array {
    // Lock both names in a fixed order, so two renames can't deadlock each other
    $names = [$from, $to];
    sort($names);
    $locked = array_combine($names, array_map(fn ($n) => lockIcon($pdo, $n), $names));
    $icon = $locked[$from];
    if (!$icon || $icon['deleted']) {
        fail(404, "No icon named \"$from\"");
    }
    if ($locked[$to] && !$locked[$to]['deleted']) {
        fail(409, "An icon named \"$to\" already exists");
    }
    if ($locked[$to]) {
        // A deleted name can be taken over if it never had a drawing of its own, e.g. renaming
        // back after a rename: its "Renamed to" entries then become part of this history.
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM icon_revisions WHERE icon = ? AND svg IS NOT NULL');
        $stmt->execute([$to]);
        if ((int) $stmt->fetchColumn() > 0) {
            fail(409, "\"$to\" was used before and has its own history: pick another name");
        }
        $pdo->prepare('DELETE FROM icons WHERE name = ?')->execute([$to]);
    }
    $pdo->prepare('DELETE FROM icon_tags WHERE icon = ?')->execute([$to]);
    $pdo->prepare('UPDATE icon_tags SET icon = ? WHERE icon = ?')->execute([$to, $from]);
    $pdo->prepare('UPDATE icon_revisions SET icon = ? WHERE icon = ?')->execute([$to, $from]);
    $pdo->prepare('DELETE FROM icons WHERE name = ?')->execute([$from]);
    addRevision($pdo, $to, $icon['svg'], $userId, "Renamed from \"$from\"");
    addRevision($pdo, $from, null, $userId, "Renamed to \"$to\"");
    return lockIcon($pdo, $to);
}

function addRevision(PDO $pdo, string $name, ?string $svg, int $userId, ?string $note): int {
    $pdo->prepare('INSERT INTO icon_revisions (icon, svg, user_id, note) VALUES (?, ?, ?, ?)')
        ->execute([$name, $svg, $userId, $note]);
    $revision = (int) $pdo->lastInsertId();
    $pdo->prepare(
        'INSERT INTO icons (name, revision_id, deleted, updated_at) VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE revision_id = VALUES(revision_id), deleted = VALUES(deleted), updated_at = NOW()'
    )->execute([$name, $revision, $svg === null ? 1 : 0]);
    return $revision;
}

function checkBase(array $input, array $icon): void {
    $base = requireInt($input['base_revision'] ?? null, 'base_revision');
    if ($base !== (int) $icon['revision_id']) {
        throw new ConflictError(formatIcon($icon));
    }
}

class ConflictError extends ApiError {
    public array $current;

    public function __construct(array $current) {
        parent::__construct(409, 'Someone else changed this icon since you opened it');
        $this->current = $current;
    }
}

function iconsRoute(string $method, array $segments): void {
    $name = $segments[0] ?? null;
    $sub = $segments[1] ?? null;
    if (count($segments) > 2) {
        fail(404, 'Not found');
    }

    if ($name === null) {
        if ($method === 'GET') {
            $rows = db()->query(ICON_SELECT . ' ORDER BY i.name')->fetchAll();
            respond([
                'icons' => array_map('formatIcon', array_values(array_filter($rows, fn ($r) => !$r['deleted']))),
                'deleted' => array_values(array_map(fn ($r) => $r['name'], array_filter($rows, fn ($r) => $r['deleted']))),
            ]);
            return;
        }
        if ($method === 'POST') {
            $user = requireEditor();
            $input = body();
            $iconName = iconName($input['name'] ?? null);
            $svg = svgField($input['svg'] ?? null);
            $note = noteField($input);
            $tags = array_key_exists('tags', $input) ? tagsField($input['tags']) : null;
            $icon = transaction(function (PDO $pdo) use ($iconName, $svg, $user, $note, $tags) {
                $existing = lockIcon($pdo, $iconName);
                if ($existing && !$existing['deleted']) {
                    fail(409, "An icon named \"$iconName\" already exists");
                }
                addRevision($pdo, $iconName, $svg, (int) $user['id'], $note);
                if ($tags !== null) {
                    setTags($pdo, $iconName, $tags, (int) $user['id']);
                }
                return lockIcon($pdo, $iconName);
            });
            respond(formatIcon($icon), 201);
            return;
        }
        methodNotAllowed();
    }

    if ($name === 'import' && $sub === null) {
        if ($method !== 'POST') {
            methodNotAllowed();
        }
        $user = requireEditor();
        $list = body()['icons'] ?? null;
        if (!is_array($list) || !array_is_list($list) || count($list) > MAX_IMPORT) {
            fail(400, 'icons must be a list of at most ' . MAX_IMPORT . ' {name, svg}');
        }
        $icons = array_map(fn ($i) => [iconName($i['name'] ?? null), svgField($i['svg'] ?? null)], $list);
        $revisions = transaction(function (PDO $pdo) use ($icons, $user) {
            $known = array_flip($pdo->query('SELECT name FROM icons FOR UPDATE')->fetchAll(PDO::FETCH_COLUMN));
            $revisions = [];
            foreach ($icons as [$iconName, $svg]) {
                if (isset($known[$iconName])) {
                    continue; // the database already has (or had) it: never overwrite
                }
                $revisions[$iconName] = addRevision($pdo, $iconName, $svg, (int) $user['id'], 'Imported from the built-in set');
                $known[$iconName] = true;
            }
            return $revisions;
        });
        respond([
            'imported' => count($revisions),
            'skipped' => count($icons) - count($revisions),
            'revisions' => (object) $revisions, // name → new revision id
        ]);
        return;
    }

    $name = iconName($name);

    if ($sub === 'revisions') {
        if ($method !== 'GET') {
            methodNotAllowed();
        }
        requireEditor();
        $stmt = db()->prepare(
            'SELECT r.id, r.svg, r.note, r.created_at, u.email FROM icon_revisions r
             LEFT JOIN users u ON u.id = r.user_id WHERE r.icon = ? ORDER BY r.id DESC LIMIT 500'
        );
        $stmt->execute([$name]);
        respond(['revisions' => array_map(fn ($r) => [
            'id' => (int) $r['id'],
            'svg' => $r['svg'],
            'deleted' => $r['svg'] === null,
            'note' => $r['note'],
            'created_at' => iso($r['created_at']),
            'author' => $r['email'],
        ], $stmt->fetchAll())]);
        return;
    }
    if ($sub === 'rename') {
        if ($method !== 'POST') {
            methodNotAllowed();
        }
        $user = requireEditor();
        $to = iconName(body()['to'] ?? null);
        if ($to === $name) {
            fail(400, 'The new name is the same as the old one');
        }
        $icon = transaction(fn (PDO $pdo) => renameIcon($pdo, $name, $to, (int) $user['id']));
        respond(formatIcon($icon));
        return;
    }
    if ($sub === 'tags') {
        if ($method !== 'PUT') {
            methodNotAllowed();
        }
        $user = requireEditor();
        $tags = tagsField(body()['tags'] ?? null);
        $icon = transaction(function (PDO $pdo) use ($name, $tags, $user) {
            $icon = lockIcon($pdo, $name);
            if (!$icon || $icon['deleted']) {
                fail(404, "No icon named \"$name\"");
            }
            setTags($pdo, $name, $tags, (int) $user['id']);
            return lockIcon($pdo, $name);
        });
        respond(formatIcon($icon));
        return;
    }
    if ($sub !== null) {
        fail(404, 'Not found');
    }

    if ($method === 'PUT' || $method === 'DELETE') {
        $user = requireEditor();
        $input = body();
        $svg = $method === 'PUT' ? svgField($input['svg'] ?? null) : null;
        $note = noteField($input);
        $icon = transaction(function (PDO $pdo) use ($name, $svg, $input, $user, $note) {
            $icon = lockIcon($pdo, $name);
            if (!$icon || $icon['deleted']) {
                fail(404, "No icon named \"$name\"");
            }
            checkBase($input, $icon);
            if ($svg !== $icon['svg']) {
                addRevision($pdo, $name, $svg, (int) $user['id'], $note);
            }
            return $svg === null ? null : lockIcon($pdo, $name);
        });
        respond($icon ? formatIcon($icon) : ['success' => true]);
        return;
    }
    methodNotAllowed();
}
