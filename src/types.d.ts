export type LibraryTree = {
  text: string;
  path: string;
  meta: string;
  children: LibraryTree[];
};

export type LibraryScanProgress = {
  phase: string;
  current: number;
  total: number | null;
  message: string;
  path: string | null;
};

export type Playlist = {
  name: string;
  uid: string;
  trackList: PlaylistItem[];
};

export type PlaylistItem = {
  playlist_uid: string;
  path: string;
  mtime: number;
  title: string;
  artist: string;
  album: string;
  year: number;
  track_number: number;
  disk: number;
  duration: number;
  bitrate: number;
};

export type Metadata = {
  mtime: number;
  title: string;
  artist: string;
  album: string;
  path: string;
  coverArt?: string;
};

/** 곡 정보 창에 보여줄 내용. 알 수 없는 값은 null이다. */
export type TrackProperties = {
  path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  album_artist: string | null;
  composer: string | null;
  genre: string | null;
  year: number | null;
  track_number: number | null;
  disk: number | null;
  duration: number | null;
  format: string | null;
  tag_types: string[];
  /** kbps */
  bitrate: number | null;
  /** Hz */
  sample_rate: number | null;
  bit_depth: number | null;
  channels: number | null;
  /** 바이트 */
  file_size: number;
};

declare module "alsong" {
  export function alsong(
    title: string,
    artist: string,
    option: {
      playtime: number;
      page: number;
    },
  ): Promise<
    {
      lyricId: number;
      playtime: number;
      title: string;
      artist: string;
      album: string;
      registerDate: Date;
    }[]
  >;
  export function alsong(music: string): Promise<{
    lyricId: number;
    playtime: number;
    title: string;
    artist: string;
    album: string;
    registerDate: Date;
  } | null>;
}
