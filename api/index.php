<?php

require_once __DIR__ . '/src/bootstrap.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization');

$method = $_SERVER['REQUEST_METHOD'];
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Path relative to this script's folder, e.g. /events/5/attendees
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$base = rtrim(dirname($_SERVER['SCRIPT_NAME']), '/');
if ($base !== '' && strpos($path, $base) === 0) {
    $path = substr($path, strlen($base));
}
$segments = array_map('rawurldecode', array_values(array_filter(explode('/', $path), 'strlen')));

try {
    ensureSchema();
    route($method, $segments);
} catch (ConflictError $e) {
    respond(['error' => $e->getMessage(), 'current' => $e->current], 409);
} catch (ApiError $e) {
    respond(['error' => $e->getMessage()], $e->status);
} catch (PDOException $e) {
    [$status, $message] = describeDbError($e);
    if ($status === 500) {
        error_log($e->getMessage());
    }
    respond(['error' => $message], $status);
}
