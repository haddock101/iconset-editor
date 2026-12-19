<?php

class ApiError extends Exception {
    public int $status;

    public function __construct(int $status, string $message) {
        parent::__construct($message);
        $this->status = $status;
    }
}

function respond($data, int $status = 200): void {
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
}

function fail(int $status, string $message): never {
    throw new ApiError($status, $message);
}

function methodNotAllowed(): never {
    fail(405, 'Method not allowed');
}

// The request body as an associative array
function body(): array {
    $input = json_decode(file_get_contents('php://input'), true);
    if (!is_array($input) || ($input !== [] && array_is_list($input))) {
        fail(400, 'Request body must be a JSON object');
    }
    return $input;
}

function queryParam(string $name): ?string {
    $value = $_GET[$name] ?? null;
    return is_string($value) && $value !== '' ? $value : null;
}

// Turns MySQL constraint errors into client errors
function describeDbError(PDOException $e): array {
    switch ($e->errorInfo[1] ?? null) {
        case 1452: return [400, 'A referenced record does not exist'];
        case 1062: return [409, 'A record with these values already exists'];
        default:   return [500, 'Database error'];
    }
}

function pathId(?string $segment): int {
    if ($segment === null || !ctype_digit($segment) || strlen($segment) > 10 || (int) $segment === 0) {
        fail(404, 'Not found');
    }
    return (int) $segment;
}

function requireInt($value, string $field): int {
    if (is_int($value) && $value > 0) {
        return $value;
    }
    if (is_string($value) && ctype_digit($value) && strlen($value) <= 10 && (int) $value > 0) {
        return (int) $value;
    }
    fail(400, "$field must be a positive integer");
}

function boolField($value, string $field): bool {
    if (is_bool($value)) {
        return $value;
    }
    if (in_array($value, [0, 1, '0', '1'], true)) {
        return (bool) $value;
    }
    fail(400, "$field must be true or false");
}

function stringField(array $input, string $field, int $maxLength, bool $nullable = false): ?string {
    $value = $input[$field];
    if ($value === null && $nullable) {
        return null;
    }
    if (!is_string($value)) {
        fail(400, "$field must be a string");
    }
    $value = trim($value);
    if ($value === '') {
        if ($nullable) {
            return null;
        }
        fail(400, "$field must not be empty");
    }
    if (mb_strlen($value) > $maxLength) {
        fail(400, "$field must be at most $maxLength characters");
    }
    return $value;
}

function placeholders(int $count): string {
    return implode(', ', array_fill(0, $count, '?'));
}
