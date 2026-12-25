use anyhow::{Context, Result};
use serde::Serialize;
use sqlx::{query, query_as};

use super::{Db, Track, track_columns};

#[derive(Serialize)]
pub struct Playlist {
    name: String,
    uid: String,
    #[serde(rename = "trackList")]
    tracks: Vec<Track>,
}

impl Db {
    /// 모든 플레이리스트를 만든 순서대로 반환한다.
    pub async fn get_playlists(&self) -> Result<Vec<Playlist>> {
        let names: Vec<(String, String)> =
            query_as("SELECT uid, name FROM playlists ORDER BY rowid")
                .fetch_all(&self.pool)
                .await?;

        let mut playlists = Vec::with_capacity(names.len());
        for (uid, name) in names {
            let tracks = self.get_playlist_tracks(&uid).await?;
            playlists.push(Playlist { name, uid, tracks });
        }
        Ok(playlists)
    }

    async fn get_playlist_tracks(&self, uid: &str) -> Result<Vec<Track>> {
        let tracks: Vec<Track> = query_as(concat!(
            "SELECT playlist_tracks.playlist_uid, playlist_tracks.path, ",
            track_columns!(),
            " FROM playlist_tracks LEFT JOIN library ON library.path = playlist_tracks.path
            WHERE playlist_tracks.playlist_uid = ?1
            ORDER BY playlist_tracks.position, playlist_tracks.id",
        ))
        .bind(uid)
        .fetch_all(&self.pool)
        .await?;
        Ok(tracks.into_iter().map(Track::with_display_title).collect())
    }

    pub async fn create_playlist(&self, uid: &str, name: &str) -> Result<()> {
        query("INSERT INTO playlists (uid, name) VALUES (?1, ?2)")
            .bind(uid)
            .bind(name)
            .execute(&self.pool)
            .await
            .with_context(|| format!("Failed to create playlist {name}"))?;
        Ok(())
    }

    pub async fn rename_playlist(&self, uid: &str, name: &str) -> Result<()> {
        query("UPDATE playlists SET name = ?2 WHERE uid = ?1")
            .bind(uid)
            .bind(name)
            .execute(&self.pool)
            .await
            .with_context(|| format!("Failed to rename playlist to {name}"))?;
        Ok(())
    }

    /// 플레이리스트를 삭제한다. 들어 있던 곡의 목록도 외래 키를 따라 함께 지워진다.
    pub async fn delete_playlist(&self, uid: &str) -> Result<()> {
        query("DELETE FROM playlists WHERE uid = ?1")
            .bind(uid)
            .execute(&self.pool)
            .await
            .context("Failed to delete playlist")?;
        Ok(())
    }

    /// 파일 하나 또는 폴더 안의 모든 곡을 트리에 보이는 순서대로 맨 뒤에 넣는다. 이미 있는 곡은
    /// 건너뛴다. 바뀐 곡 목록을 반환한다.
    pub async fn add_to_playlist(&self, uid: &str, path: &str) -> Result<Vec<Track>> {
        let tracks = self.get_library_tracks(path).await?;
        let mut transaction = self.pool.begin().await?;
        for track in tracks {
            query(
                "INSERT OR IGNORE INTO playlist_tracks (playlist_uid, position, path) VALUES (
                    ?1,
                    (SELECT COALESCE(MAX(position) + 1, 0) FROM playlist_tracks WHERE playlist_uid = ?1),
                    ?2
                )",
            )
            .bind(uid)
            .bind(&track.path)
            .execute(&mut *transaction)
            .await
            .with_context(|| format!("Failed to add {} to playlist", track.path))?;
        }
        transaction.commit().await?;
        self.get_playlist_tracks(uid).await
    }

    /// 곡 하나를 빼고, 바뀐 곡 목록을 반환한다.
    pub async fn remove_from_playlist(&self, uid: &str, path: &str) -> Result<Vec<Track>> {
        query("DELETE FROM playlist_tracks WHERE playlist_uid = ?1 AND path = ?2")
            .bind(uid)
            .bind(path)
            .execute(&self.pool)
            .await
            .with_context(|| format!("Failed to remove {path} from playlist"))?;
        self.get_playlist_tracks(uid).await
    }
}
