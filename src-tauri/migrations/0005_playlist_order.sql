-- 탭의 순서를 바꿀 수 있게 한다. 지금까지는 만든 순서대로 보여주었다.
ALTER TABLE playlists ADD COLUMN position INTEGER NOT NULL DEFAULT 0;

UPDATE playlists SET position = rowid;
