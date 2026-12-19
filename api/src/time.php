<?php

// Times are stored as UTC DATETIME and returned as ISO 8601 with a Z suffix.

function utc(): DateTimeZone {
    static $zone = null;
    return $zone ??= new DateTimeZone('UTC');
}

function fromDb(string $value): DateTimeImmutable {
    return new DateTimeImmutable($value, utc());
}

function toDb(DateTimeImmutable $time): string {
    return $time->setTimezone(utc())->format('Y-m-d H:i:s');
}

function iso($time): ?string {
    if ($time === null) {
        return null;
    }
    if (is_string($time)) {
        $time = fromDb($time);
    }
    return $time->setTimezone(utc())->format('Y-m-d\TH:i:s\Z');
}
