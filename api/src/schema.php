<?php

// Creates the tables from schema.sql the first time the API runs on a database.

function ensureSchema(): void {
    if (db()->query("SHOW TABLES LIKE 'icons'")->fetchColumn() !== false) {
        return;
    }
    $sql = preg_replace('/^\s*--.*$/m', '', file_get_contents(__DIR__ . '/../schema.sql'));
    foreach (array_filter(array_map('trim', explode(';', $sql))) as $statement) {
        db()->exec($statement);
    }
}
