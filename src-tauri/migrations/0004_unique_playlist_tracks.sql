-- 플레이리스트에 같은 곡을 두 번 넣지 않는다.
DELETE FROM playlist_tracks
WHERE id NOT IN (SELECT MIN(id) FROM playlist_tracks GROUP BY playlist_uid, path);

CREATE UNIQUE INDEX idx_playlist_tracks_path ON playlist_tracks(playlist_uid, path);
