<?php

// Email + password sign-in (from Ink Ninja / calipa). Signing in returns a random token; clients
// send it as "Authorization: Bearer <token>" on every other request.
//
// Only editors can have an account: EDITOR_EMAILS in .env (comma-separated) lists them.
// Registering needs an email on that list, and taking an email off it takes away editing at once.

const SESSION_DAYS = 30;
const MAX_FAILED_LOGINS = 5;      // per email ...
const FAILED_LOGIN_WINDOW = 15;   // ... within this many minutes
const RESET_MINUTES = 60;         // how long a reset link works
const MAX_RESETS_PER_HOUR = 3;    // reset emails per account
// Sites allowed to receive reset links. A link pointing anywhere else could hand the token to a stranger.
const DEFAULT_RESET_ORIGINS = 'https://iconset.shse.se,http://localhost:5173';

function bearerToken(): ?string {
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? null;
    if ($header === null && function_exists('getallheaders')) {
        $headers = array_change_key_case(getallheaders());
        $header = $headers['authorization'] ?? null;
    }
    if (!is_string($header) || !preg_match('/^Bearer\s+([0-9a-f]{64})$/i', trim($header), $match)) {
        return null;
    }
    return strtolower($match[1]);
}

// The signed-in user, or null
function currentUser(): ?array {
    static $user = false;
    if ($user !== false) {
        return $user;
    }
    $user = null;
    $token = bearerToken();
    if ($token === null) {
        return null;
    }
    $hash = hash('sha256', $token);
    $stmt = db()->prepare(
        'SELECT u.*, s.expires_at AS session_expires_at FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > NOW()'
    );
    $stmt->execute([$hash]);
    $row = $stmt->fetch();
    if (!$row) {
        return null;
    }
    // Sessions stay alive while in use: extend at most once a day
    if (fromDb($row['session_expires_at']) < new DateTimeImmutable('+' . (SESSION_DAYS - 1) . ' days', utc())) {
        db()->prepare('UPDATE sessions SET expires_at = NOW() + INTERVAL ' . SESSION_DAYS . ' DAY WHERE token_hash = ?')
            ->execute([$hash]);
    }
    return $user = $row;
}

function requireUser(): array {
    return currentUser() ?? fail(401, 'Sign in required');
}

function editorEmails(): array {
    return array_values(array_filter(array_map(fn ($e) => strtolower(trim($e)), explode(',', getenv('EDITOR_EMAILS') ?: ''))));
}

function isEditor(?array $user): bool {
    return $user !== null && in_array(strtolower($user['email']), editorEmails(), true);
}

// The signed-in user, who must be an editor
function requireEditor(): array {
    $user = requireUser();
    return isEditor($user) ? $user : fail(403, 'This account may not edit icons');
}

function formatUser(array $row): array {
    return ['id' => (int) $row['id'], 'email' => $row['email'], 'editor' => isEditor($row)];
}

function loadUser(int $id): array {
    $stmt = db()->prepare('SELECT * FROM users WHERE id = ?');
    $stmt->execute([$id]);
    return $stmt->fetch() ?: fail(404, 'Account not found');
}

function passwordField(array $input, string $field): string {
    $password = $input[$field] ?? null;
    if (!is_string($password) || mb_strlen($password) < 8) {
        fail(400, "$field must be at least 8 characters");
    }
    if (mb_strlen($password) > 200) {
        fail(400, "$field must be at most 200 characters");
    }
    return $password;
}

function hashPassword(string $password): string {
    return password_hash($password, PASSWORD_ARGON2ID);
}

function checkPassword(array $user, $password): bool {
    return is_string($password) && $user['password_hash'] !== null && password_verify($password, $user['password_hash']);
}

function startSession(int $userId): array {
    $token = bin2hex(random_bytes(32));
    $pdo = db();
    $pdo->prepare('DELETE FROM sessions WHERE expires_at <= NOW()')->execute();
    $pdo->prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, NOW() + INTERVAL ' . SESSION_DAYS . ' DAY)')
        ->execute([hash('sha256', $token), $userId]);
    return [
        'token' => $token,
        'expires_at' => iso(new DateTimeImmutable('+' . SESSION_DAYS . ' days', utc())),
        'user' => formatUser(loadUser($userId)),
    ];
}

function normalizeEmail($value): string {
    $email = is_string($value) ? strtolower(trim($value)) : '';
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 255) {
        fail(400, 'email must be a valid email address');
    }
    return $email;
}

// The page the reset link opens, checked against RESET_ORIGINS (comma-separated, in .env)
function resetPageUrl($value): string {
    $parts = is_string($value) ? parse_url($value) : false;
    if (!$parts || !isset($parts['scheme'], $parts['host'])) {
        fail(400, 'reset_url must be a URL');
    }
    $origin = strtolower($parts['scheme'] . '://' . $parts['host']) . (isset($parts['port']) ? ':' . $parts['port'] : '');
    $allowed = array_map(fn ($o) => rtrim(strtolower(trim($o)), '/'), explode(',', getenv('RESET_ORIGINS') ?: DEFAULT_RESET_ORIGINS));
    if (!in_array($origin, $allowed, true)) {
        fail(400, 'reset_url is not an allowed site');
    }
    return $origin . ($parts['path'] ?? '/') . (isset($parts['query']) ? '?' . $parts['query'] : '');
}

function sendResetEmail(string $to, string $link): bool {
    $from = getenv('MAIL_FROM') ?: 'noreply@shse.se';
    $body = "Someone asked to reset the iconset-editor password for $to.\r\n\r\n"
        . 'Open this link within ' . RESET_MINUTES . " minutes to choose a new password:\r\n$link\r\n\r\n"
        . "If you didn't ask for this, you can ignore this email. Your password stays the same.\r\n";
    $headers = [
        'From' => $from,
        'MIME-Version' => '1.0',
        'Content-Type' => 'text/plain; charset=UTF-8',
    ];
    // -f sets the envelope sender, which many hosts need for the mail to be delivered
    return mail($to, 'Reset your iconset-editor password', $body, $headers, '-f' . $from);
}

// /auth/register, /auth/login, /auth/logout, /auth/me, /auth/password,
// /auth/forgot-password, /auth/reset-password
function authRoute(string $method, array $segments): void {
    $action = count($segments) === 1 ? $segments[0] : null;
    $pdo = db();

    switch ($action) {
        case 'register':
            if ($method !== 'POST') {
                methodNotAllowed();
            }
            // {"email": "...", "password": "..."}
            $input = body();
            $email = normalizeEmail($input['email'] ?? null);
            if (!in_array($email, editorEmails(), true)) {
                fail(403, 'Only editors can create an account, and this email is not one of them');
            }
            $password = passwordField($input, 'password');
            $pdo->prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)')
                ->execute([$email, hashPassword($password)]);
            respond(startSession((int) $pdo->lastInsertId()), 201);
            return;

        case 'login':
            if ($method !== 'POST') {
                methodNotAllowed();
            }
            // {"email": "...", "password": "..."}
            $input = body();
            $email = normalizeEmail($input['email'] ?? null);
            $stmt = $pdo->prepare(
                'SELECT COUNT(*) FROM login_attempts WHERE email = ? AND attempted_at > NOW() - INTERVAL ' . FAILED_LOGIN_WINDOW . ' MINUTE'
            );
            $stmt->execute([$email]);
            if ((int) $stmt->fetchColumn() >= MAX_FAILED_LOGINS) {
                fail(429, 'Too many failed sign-in attempts. Try again in ' . FAILED_LOGIN_WINDOW . ' minutes.');
            }
            $stmt = $pdo->prepare('SELECT * FROM users WHERE email = ?');
            $stmt->execute([$email]);
            $user = $stmt->fetch();
            if (!$user || !checkPassword($user, $input['password'] ?? null)) {
                if (!$user) {
                    // Take as long as a real check, so response times don't reveal which emails exist
                    password_verify('x', hashPassword('timing'));
                }
                $pdo->prepare('INSERT INTO login_attempts (email) VALUES (?)')->execute([$email]);
                $pdo->prepare('DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL 1 DAY')->execute();
                fail(401, 'Wrong email or password');
            }
            $pdo->prepare('DELETE FROM login_attempts WHERE email = ?')->execute([$email]);
            if (password_needs_rehash($user['password_hash'], PASSWORD_ARGON2ID)) {
                $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')
                    ->execute([hashPassword($input['password']), $user['id']]);
            }
            respond(startSession((int) $user['id']));
            return;

        case 'logout':
            if ($method !== 'POST') {
                methodNotAllowed();
            }
            requireUser();
            $pdo->prepare('DELETE FROM sessions WHERE token_hash = ?')->execute([hash('sha256', bearerToken())]);
            respond(['success' => true]);
            return;

        case 'me':
            if ($method !== 'GET') {
                methodNotAllowed();
            }
            respond(formatUser(requireUser()));
            return;

        case 'password':
            if ($method !== 'PUT' && $method !== 'PATCH') {
                methodNotAllowed();
            }
            // {"current_password": "...", "new_password": "..."}. Signs out all other sessions.
            $user = requireUser();
            $input = body();
            if (!checkPassword($user, $input['current_password'] ?? null)) {
                fail(403, 'current_password is wrong');
            }
            $password = passwordField($input, 'new_password');
            transaction(function (PDO $pdo) use ($user, $password) {
                $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([hashPassword($password), $user['id']]);
                $pdo->prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?')
                    ->execute([$user['id'], hash('sha256', bearerToken())]);
            });
            respond(['success' => true]);
            return;

        case 'forgot-password':
            if ($method !== 'POST') {
                methodNotAllowed();
            }
            // {"email": "...", "reset_url": "https://iconset.shse.se/"}
            // Emails a link to reset_url#reset=<token>. Always answers the same way,
            // so the response doesn't reveal which emails have an account.
            $input = body();
            $email = normalizeEmail($input['email'] ?? null);
            $page = resetPageUrl($input['reset_url'] ?? null);
            $pdo->prepare('DELETE FROM password_resets WHERE expires_at <= NOW() - INTERVAL 1 DAY')->execute();
            $stmt = $pdo->prepare('SELECT id FROM users WHERE email = ?');
            $stmt->execute([$email]);
            $userId = $stmt->fetchColumn();
            if ($userId) {
                $stmt = $pdo->prepare('SELECT COUNT(*) FROM password_resets WHERE user_id = ? AND created_at > NOW() - INTERVAL 1 HOUR');
                $stmt->execute([$userId]);
                // Over the limit: quietly skip, so nobody can flood an inbox
                if ((int) $stmt->fetchColumn() < MAX_RESETS_PER_HOUR) {
                    $token = bin2hex(random_bytes(32));
                    $pdo->prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, NOW() + INTERVAL ' . RESET_MINUTES . ' MINUTE)')
                        ->execute([hash('sha256', $token), $userId]);
                    // The token goes in the #fragment, which browsers never send to servers or in referrers
                    if (!sendResetEmail($email, "$page#reset=$token")) {
                        error_log("Could not send password reset email to $email");
                    }
                }
            }
            respond(['success' => true]);
            return;

        case 'reset-password':
            if ($method !== 'POST') {
                methodNotAllowed();
            }
            // {"token": "<from the emailed link>", "new_password": "..."}
            // Sets the password, signs out every session and returns a new one.
            $input = body();
            $password = passwordField($input, 'new_password');
            $token = $input['token'] ?? null;
            $userId = null;
            if (is_string($token) && preg_match('/^[0-9a-f]{64}$/i', $token)) {
                $stmt = $pdo->prepare('SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > NOW()');
                $stmt->execute([hash('sha256', strtolower($token))]);
                $userId = $stmt->fetchColumn();
            }
            if (!$userId) {
                fail(400, 'This reset link is invalid or has expired. Ask for a new one.');
            }
            transaction(function (PDO $pdo) use ($userId, $password) {
                $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([hashPassword($password), $userId]);
                $pdo->prepare('DELETE FROM sessions WHERE user_id = ?')->execute([$userId]);
                // Every outstanding link for this user stops working
                $pdo->prepare('DELETE FROM password_resets WHERE user_id = ?')->execute([$userId]);
                $pdo->prepare('DELETE FROM login_attempts WHERE email = (SELECT email FROM users WHERE id = ?)')->execute([$userId]);
            });
            respond(startSession((int) $userId));
            return;
    }
    fail(404, 'Not found');
}
