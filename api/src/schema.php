<?php

// Creates the tables from schema.sql the first time the API runs on a database, and the ones
// added since on a database made by an older version (every statement is CREATE … IF NOT EXISTS).

const NEWEST_TABLE = 'icon_tags';

function ensureSchema(): void {
    if (db()->query("SHOW TABLES LIKE '" . NEWEST_TABLE . "'")->fetchColumn() !== false) {
        return;
    }
    $sql = preg_replace('/^\s*--.*$/m', '', file_get_contents(__DIR__ . '/../schema.sql'));
    foreach (array_filter(array_map('trim', explode(';', $sql))) as $statement) {
        db()->exec($statement);
    }
}
