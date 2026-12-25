-- 마이그레이션 도입 전에 만들어진 DB도 그대로 이어받을 수 있도록 IF NOT EXISTS를 쓴다.
CREATE TABLE IF NOT EXISTS library(
    id INTEGER PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    mtime INTEGER,
    title TEXT,
    artist TEXT,
    album TEXT,
    year INTEGER,
    track INTEGER,
    disk INTEGER,
    duration INTEGER,
    bitrate INTEGER
);

CREATE TABLE IF NOT EXISTS library_paths(
    id INTEGER PRIMARY KEY,
    path TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS playlists(
    id TEXT PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    uid TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS tracks(
    id INTEGER PRIMARY KEY,
    playlist_uid TEXT NOT NULL,
    path TEXT NOT NULL,
    mtime INTEGER,
    title TEXT,
    artist TEXT,
    album TEXT,
    year INTEGER,
    track INTEGER,
    disk INTEGER,
    duration INTEGER,
    bitrate INTEGER,
    FOREIGN KEY(playlist_uid) REFERENCES playlists(uid) ON UPDATE CASCADE ON DELETE CASCADE
);
