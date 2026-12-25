-- 플레이리스트에는 곡의 경로와 순서만 저장하고, 곡 정보는 library에서 가져온다.
ALTER TABLE playlists RENAME TO old_playlists;

CREATE TABLE playlists(
    uid TEXT PRIMARY KEY NOT NULL,
    name TEXT UNIQUE NOT NULL
);

INSERT INTO playlists(uid, name) SELECT uid, name FROM old_playlists;

-- 같은 곡을 여러 번 넣을 수 있다. 라이브러리에서 빠진 곡도 목록에 남도록 path에는 외래 키를 걸지 않는다.
CREATE TABLE playlist_tracks(
    id INTEGER PRIMARY KEY,
    playlist_uid TEXT NOT NULL REFERENCES playlists(uid) ON UPDATE CASCADE ON DELETE CASCADE,
    position INTEGER NOT NULL,
    path TEXT NOT NULL
);

CREATE INDEX idx_playlist_tracks_position ON playlist_tracks(playlist_uid, position);

INSERT INTO playlist_tracks(playlist_uid, position, path)
SELECT playlist_uid, ROW_NUMBER() OVER (PARTITION BY playlist_uid ORDER BY path) - 1, path
FROM tracks
WHERE playlist_uid IN (SELECT uid FROM playlists);

DROP TABLE tracks;
DROP TABLE old_playlists;
