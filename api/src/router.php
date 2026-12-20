<?php

function route(string $method, array $segments): void {
    $resource = array_shift($segments);
    match ($resource) {
        null => $method === 'GET' ? respond(apiIndex()) : methodNotAllowed(),
        'auth' => authRoute($method, $segments),
        'icons' => iconsRoute($method, $segments),
        default => fail(404, 'Resource not found'),
    };
}

function apiIndex(): array {
    return [
        'name' => 'iconset-editor API',
        'auth' => 'POST /auth/login returns a token. Send it as "Authorization: Bearer <token>". Only emails in EDITOR_EMAILS can register.',
        'endpoints' => [
            'GET /icons (public)',
            'POST /icons {name, svg, note?, tags?}',
            'PUT /icons/{name} {svg, base_revision, note?}',
            'DELETE /icons/{name} {base_revision}',
            'GET /icons/{name}/revisions',
            'POST /icons/{name}/rename {to}',
            'PUT /icons/{name}/tags {tags}',
            'POST /icons/import {icons: [{name, svg}]}',
            'POST /auth/register {email, password}',
            'POST /auth/login {email, password}',
            'POST /auth/logout',
            'GET /auth/me',
            'PUT /auth/password {current_password, new_password}',
            'POST /auth/forgot-password {email, reset_url}',
            'POST /auth/reset-password {token, new_password}',
        ],
    ];
}
