import type { VideoThumbnail } from "expo-video";

type Poster = { frame: VideoThumbnail; users: number };
const posters = new Map<string, Poster>();
export let posterGeneration = 0;

function release(poster: Poster) {
  if (--poster.users === 0) poster.frame.release();
}

export function rememberVideoPoster(key: string, frame: VideoThumbnail) {
  const old = posters.get(key);
  if (old) release(old);
  posters.set(key, { frame, users: 1 });
  if (posters.size > 12) {
    const [oldest, poster] = posters.entries().next().value!;
    posters.delete(oldest);
    release(poster);
  }
}

export function borrowVideoPoster(key: string) {
  const poster = posters.get(key);
  if (!poster) return;
  posters.delete(key);
  posters.set(key, poster);
  poster.users++;
  return { frame: poster.frame, release: () => release(poster) };
}

export function clearVideoPosters() {
  posterGeneration++;
  for (const poster of posters.values()) release(poster);
  posters.clear();
}
