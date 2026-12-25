use std::cmp::Ordering;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

#[derive(Serialize, Default)]
pub struct LibraryTree {
    text: String,
    path: String,
    /// 검색에 쓰는 문자열.
    meta: String,
    children: Vec<LibraryTree>,
}

#[derive(sqlx::FromRow)]
pub(super) struct TreeTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
}

pub(super) fn build_library_tree(
    library_paths: &[String],
    mut tracks: Vec<TreeTrack>,
) -> Vec<LibraryTree> {
    // 같은 폴더의 곡이 이어지도록 정렬해 두면 순서대로 붙이기만 해도 정렬된 트리가 된다.
    tracks.sort_by(|a, b| compare_paths(&a.path, &b.path));

    top_level_paths(library_paths)
        .into_iter()
        .flat_map(|library_path| {
            let mut root = LibraryTree::default();
            for track in &tracks {
                if Path::new(&track.path).starts_with(library_path) {
                    root.insert(track);
                }
            }
            root.skip_single_folders().children
        })
        .collect()
}

/// 화면에 보이는 순서. 같은 폴더 안에서는 폴더가 파일보다 앞에 오고, 이름의 숫자는 크기로 비교한다.
pub(super) fn compare_paths(a: &str, b: &str) -> Ordering {
    let mut a = Path::new(a).iter().peekable();
    let mut b = Path::new(b).iter().peekable();

    loop {
        match (a.next(), b.next()) {
            (Some(x), Some(y)) if x == y => continue,
            (Some(x), Some(y)) => {
                let (a_is_folder, b_is_folder) = (a.peek().is_some(), b.peek().is_some());
                return b_is_folder
                    .cmp(&a_is_folder)
                    .then_with(|| {
                        natord::compare_ignore_case(&x.to_string_lossy(), &y.to_string_lossy())
                    })
                    .then_with(|| x.cmp(y));
            }
            (x, y) => return x.is_some().cmp(&y.is_some()),
        }
    }
}

/// 다른 라이브러리 폴더 안에 있는 폴더를 제외한다. 겹치는 폴더를 각각 트리로 만들면
/// 같은 경로의 항목이 중복되어 화면을 그릴 수 없다.
fn top_level_paths(library_paths: &[String]) -> Vec<&String> {
    library_paths
        .iter()
        .filter(|path| {
            !library_paths
                .iter()
                .any(|other| other != *path && Path::new(path).starts_with(other))
        })
        .collect()
}

impl LibraryTree {
    fn insert(&mut self, track: &TreeTrack) {
        let mut current = self;
        let mut current_path = PathBuf::new();
        let mut components = Path::new(&track.path).components().peekable();

        while let Some(component) = components.next() {
            current_path.push(component);
            if component == Component::RootDir {
                continue;
            }

            let path = current_path.to_string_lossy();
            if current.children.last().is_none_or(|last| last.path != path) {
                let text = component.as_os_str().to_string_lossy().into_owned();
                // 폴더에 곡 정보를 넣으면 그 곡을 검색할 때 폴더 전체가 결과에 포함된다.
                let meta = if components.peek().is_some() {
                    text.clone()
                } else {
                    format!("{},{},{},{}", track.title, track.artist, track.album, text)
                };
                current.children.push(LibraryTree {
                    text,
                    path: path.into_owned(),
                    meta,
                    children: Vec::new(),
                });
            }

            let last = current.children.len() - 1;
            current = &mut current.children[last];
        }
    }

    /// 드라이브부터 라이브러리 폴더까지처럼 폴더 하나만 이어지는 앞부분을 건너뛴다.
    fn skip_single_folders(mut self) -> Self {
        while self.children.len() == 1 && self.children[0].children.len() == 1 {
            self = self.children.remove(0);
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(parts: &[&str]) -> String {
        let path: PathBuf = parts.iter().collect();
        path.to_str().unwrap().to_string()
    }

    fn track(parts: &[&str]) -> TreeTrack {
        TreeTrack {
            path: path(parts),
            title: "Title".to_string(),
            artist: "Artist".to_string(),
            album: "Album".to_string(),
        }
    }

    fn outline(nodes: &[LibraryTree]) -> String {
        nodes
            .iter()
            .map(|node| match node.children.as_slice() {
                [] => node.text.clone(),
                children => format!("{}[{}]", node.text, outline(children)),
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn nested_library_paths_are_excluded_from_tree_roots() {
        let paths = [
            path(&["music"]),
            path(&["music", "album"]),
            path(&["music", "album", "disc"]),
            path(&["music-other"]),
        ];

        assert_eq!(top_level_paths(&paths), [&paths[0], &paths[3]]);
    }

    #[test]
    fn tree_lists_folders_first_in_natural_order() {
        let tracks = vec![
            track(&["music", "a", "10.mp3"]),
            track(&["music", "a", "2.mp3"]),
            track(&["music", "1.mp3"]),
            track(&["music", "a b", "1.mp3"]),
            track(&["music", "B", "1.mp3"]),
            track(&["music-other", "1.mp3"]),
        ];

        let tree = build_library_tree(&[path(&["music"])], tracks);
        assert_eq!(
            outline(&tree),
            "music[a[2.mp3 10.mp3] a b[1.mp3] B[1.mp3] 1.mp3]"
        );
    }

    #[test]
    fn leading_single_folders_are_skipped() {
        let tracks = vec![
            track(&["home", "music", "a", "1.mp3"]),
            track(&["home", "music", "b", "1.mp3"]),
        ];

        let tree = build_library_tree(&[path(&["home", "music"])], tracks);
        assert_eq!(outline(&tree), "music[a[1.mp3] b[1.mp3]]");
        assert_eq!(tree[0].path, path(&["home", "music"]));
    }

    #[test]
    fn only_tracks_carry_track_metadata_in_the_tree() {
        let mut root = LibraryTree::default();
        root.insert(&track(&["music", "album", "track.mp3"]));

        let music = &root.children[0];
        let album = &music.children[0];
        assert_eq!(music.meta, "music");
        assert_eq!(album.meta, "album");
        assert_eq!(album.children[0].meta, "Title,Artist,Album,track.mp3");
    }
}
