-- iconset-editor API database. The API creates these tables itself the first time it runs
-- (see src/schema.php); to do it by hand on an empty database:
--   mysql -u <user> -p <database> < schema.sql

-- Accounts (editors only; see EDITOR_EMAILS in .env), from Ink Ninja / calipa.
CREATE TABLE IF NOT EXISTS users (
    id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
    email         VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NULL,
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Only a SHA-256 hash of each token is stored, so a database leak does not leak sessions.
CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64)     NOT NULL,
    user_id    INT UNSIGNED NOT NULL,
    created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME     NOT NULL,
    PRIMARY KEY (token_hash),
    KEY idx_user (user_id),
    KEY idx_expires (expires_at),
    CONSTRAINT fk_session_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Failed sign-ins, used to slow down password guessing
CREATE TABLE IF NOT EXISTS login_attempts (
    id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
    email        VARCHAR(255) NOT NULL,
    attempted_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_email_time (email, attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One-time links for resetting a forgotten password
CREATE TABLE IF NOT EXISTS password_resets (
    token_hash CHAR(64)     NOT NULL,
    user_id    INT UNSIGNED NOT NULL,
    created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME     NOT NULL,
    PRIMARY KEY (token_hash),
    KEY idx_user_created (user_id, created_at),
    CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every version of every icon. Rows are only ever added: saving, restoring and deleting all add
-- a revision (a deletion has svg NULL), so the full history stays.
CREATE TABLE IF NOT EXISTS icon_revisions (
    id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
    icon       VARCHAR(64)  NOT NULL,
    svg        MEDIUMTEXT   NULL,
    user_id    INT UNSIGNED NULL,
    note       VARCHAR(200) NULL,
    created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_icon (icon, id),
    CONSTRAINT fk_revision_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The current revision of each icon (deleted icons point at their deletion).
CREATE TABLE IF NOT EXISTS icons (
    name        VARCHAR(64)  NOT NULL,
    revision_id INT UNSIGNED NOT NULL,
    deleted     TINYINT(1)   NOT NULL DEFAULT 0,
    updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (name),
    CONSTRAINT fk_icon_revision FOREIGN KEY (revision_id) REFERENCES icon_revisions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Each icon's tags (search words), as a JSON list. Kept apart from the revisions: changing tags
-- doesn't make a new version of the drawing. Follows the icon on rename; stays on delete, so
-- bringing an icon back brings its tags. No row: the bundled src/tags.json applies.
CREATE TABLE IF NOT EXISTS icon_tags (
    icon       VARCHAR(64)  NOT NULL,
    tags       TEXT         NOT NULL,
    user_id    INT UNSIGNED NULL,
    updated_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (icon),
    CONSTRAINT fk_tags_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
