<?php

// Nightly database backup, run by cron on the host (see README):
//   php api/backup.php /var/www/shse.se/iconset-backups
// Writes iconset-YYYY-MM-DD.sql.gz (a complete mysqldump: icons, every revision, accounts)
// into the given folder, which must not be inside a web root. Keeps the last KEEP_DAYS days,
// plus the backup from the 1st of every month for good.
// Restore: gunzip < iconset-YYYY-MM-DD.sql.gz | mysql -h HOST -u USER -p DBNAME

const KEEP_DAYS = 30;

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/db.php';
loadEnv(__DIR__ . '/.env');

function stop(string $message): never {
    fwrite(STDERR, date('c') . " backup failed: $message\n");
    exit(1);
}

$dir = rtrim($argv[1] ?? '', '/');
if ($dir === '') {
    stop('usage: php backup.php <backup folder>');
}
if (!is_dir($dir) && !mkdir($dir, 0700, true)) {
    stop("can't create $dir");
}

// The password goes in a private options file, not on the command line (where `ps` shows it)
$options = tempnam(sys_get_temp_dir(), 'iconset-my');
chmod($options, 0600);
file_put_contents($options, sprintf(
    "[client]\nhost=%s\nport=%s\nuser=%s\npassword=\"%s\"\n",
    getenv('DB_HOST') ?: 'localhost',
    getenv('DB_PORT') ?: '3306',
    getenv('DB_USER'),
    addcslashes((string) getenv('DB_PASS'), '"\\'),
));

$file = sprintf('%s/iconset-%s.sql.gz', $dir, gmdate('Y-m-d'));
$partial = "$file.partial";
$command = sprintf(
    'mysqldump --defaults-extra-file=%s --single-transaction --no-tablespaces --set-gtid-purged=OFF %s | gzip -9 > %s; echo "${PIPESTATUS[0]}"',
    escapeshellarg($options),
    escapeshellarg((string) getenv('DB_NAME')),
    escapeshellarg($partial),
);
$output = trim((string) shell_exec('bash -c ' . escapeshellarg($command) . ' 2>&1'));
$lines = explode("\n", $output);
$status = array_pop($lines); // the exit status of mysqldump, after any messages it printed
unlink($options);

// mysqldump writes "-- Dump completed" last; without it the dump is cut short
$tail = shell_exec('gzip -dc ' . escapeshellarg($partial) . ' 2>/dev/null | tail -c 200');
if ($status !== '0' || !str_contains((string) $tail, 'Dump completed')) {
    @unlink($partial);
    stop("mysqldump exited with $status: " . implode(' ', $lines));
}
rename($partial, $file);
chmod($file, 0600);

// Prune: keep recent days and every 1st of the month
$removed = 0;
foreach (glob("$dir/iconset-*.sql.gz") as $old) {
    if (!preg_match('/iconset-(\d{4}-\d{2}-(\d{2}))\.sql\.gz$/', $old, $m)) {
        continue;
    }
    $age = (time() - strtotime($m[1] . ' UTC')) / 86400;
    if ($age > KEEP_DAYS && $m[2] !== '01') {
        unlink($old);
        $removed++;
    }
}

printf("%s backup ok: %s (%d bytes)%s\n", date('c'), basename($file), filesize($file), $removed ? ", removed $removed old" : '');
