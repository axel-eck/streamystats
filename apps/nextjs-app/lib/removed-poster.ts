import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { jellyfinHeaders } from "@/lib/jellyfin-auth";

const TMDB_IMAGE_HOST = "image.tmdb.org";
const TMDB_PROVIDER = "TheMovieDb";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_POSTER_BYTES = 5 * 1024 * 1024;

export type PosterKind = "Movie" | "Series";

type RemoteSearchResult = {
  ImageUrl?: unknown;
  ProviderIds?: Record<string, unknown> | null;
};

/** The item's TMDB id, or null when it has none that is safe in a file name. */
export function getTmdbId(providerIds: unknown): string | null {
  if (typeof providerIds !== "object" || providerIds === null) return null;
  const entry = Object.entries(providerIds).find(
    ([provider]) => provider.toLowerCase() === "tmdb",
  );
  const id = String(entry?.[1] ?? "").trim();
  return /^\d+$/.test(id) ? id : null;
}

/**
 * Poster URL of the search result that carries the requested TMDB id.
 * The URL comes from the Jellyfin server and is then fetched from here, so
 * anything but TMDB's image host is refused.
 */
export function pickPosterUrl({
  results,
  tmdbId,
}: {
  results: unknown;
  tmdbId: string;
}): string | null {
  if (!Array.isArray(results)) return null;
  const match = results.find(
    (result: RemoteSearchResult | null) =>
      getTmdbId(result?.ProviderIds) === tmdbId,
  );
  if (typeof match?.ImageUrl !== "string" || !URL.canParse(match.ImageUrl)) {
    return null;
  }

  const url = new URL(match.ImageUrl);
  if (url.protocol !== "https:" || url.host !== TMDB_IMAGE_HOST) return null;
  // Jellyfin returns the full-size image, several megabytes for a thumbnail.
  url.pathname = url.pathname.replace(/^\/t\/p\/[^/]+\//, "/t/p/w500/");
  return url.toString();
}

async function readImage(response: Response): Promise<Buffer> {
  if (!response.ok) {
    throw new Error(`Image request returned ${response.status}`);
  }
  if (!response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("Image request did not return an image");
  }
  const image = Buffer.from(await response.arrayBuffer());
  if (image.length === 0 || image.length > MAX_POSTER_BYTES) {
    throw new Error(`Unexpected image size: ${image.length} bytes`);
  }
  return image;
}

async function downloadPoster({
  serverUrl,
  apiKey,
  kind,
  name,
  tmdbId,
}: {
  serverUrl: string;
  apiKey: string;
  kind: PosterKind;
  name: string;
  tmdbId: string;
}): Promise<Buffer | null> {
  const search = await fetch(`${serverUrl}/Items/RemoteSearch/${kind}`, {
    method: "POST",
    headers: jellyfinHeaders(apiKey),
    body: JSON.stringify({
      SearchInfo: { Name: name, ProviderIds: { Tmdb: tmdbId } },
      SearchProviderName: TMDB_PROVIDER,
      IncludeDisabledProviders: true,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!search.ok) {
    throw new Error(`Jellyfin remote search returned ${search.status}`);
  }

  const url = pickPosterUrl({ results: await search.json(), tmdbId });
  if (!url) return null;

  return readImage(
    await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
}

const pendingPosters = new Map<string, Promise<Buffer | null>>();

/**
 * Poster of a title Jellyfin no longer has, looked up on TMDB through
 * Jellyfin's own metadata search so no TMDB key is needed. Kept on disk, since
 * nothing else holds it. Null when TMDB has no poster for the title.
 */
export async function getRemovedPoster({
  cacheDir,
  ...title
}: {
  cacheDir: string;
  serverUrl: string;
  apiKey: string;
  kind: PosterKind;
  name: string;
  tmdbId: string;
}): Promise<Buffer | null> {
  const file = path.join(
    cacheDir,
    `${title.kind.toLowerCase()}-${title.tmdbId}`,
  );
  const cached = await readFile(file).catch(() => null);
  if (cached) return cached;

  // A page can show many episodes of one series; they share a single lookup.
  const pending = pendingPosters.get(file);
  if (pending) return pending;

  const lookup = (async () => {
    const poster = await downloadPoster(title);
    if (poster) await savePoster({ file, poster });
    return poster;
  })().finally(() => pendingPosters.delete(file));
  pendingPosters.set(file, lookup);
  return lookup;
}

async function savePoster({
  file,
  poster,
}: {
  file: string;
  poster: Buffer;
}): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(temporary, poster);
    // Renamed into place so a reader never sees a half-written poster.
    await rename(temporary, file);
  } catch (error) {
    // A full or read-only disk must not hide a poster already downloaded.
    console.warn("Could not save the poster of a removed item:", error);
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** Primary image of an item that is still in Jellyfin, null when it has none. */
export async function getLivePoster({
  serverUrl,
  itemId,
}: {
  serverUrl: string;
  itemId: string;
}): Promise<Buffer | null> {
  const response = await fetch(
    `${serverUrl}/Items/${encodeURIComponent(itemId)}/Images/Primary?fillHeight=750&fillWidth=500&quality=90`,
    { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
  );
  return response.status === 404 ? null : readImage(response);
}

/** Sniffed because Jellyfin may answer with WebP and the cache keeps no type. */
export function getImageContentType(image: Buffer): string {
  if (image.subarray(0, 4).toString("latin1") === "\x89PNG") return "image/png";
  if (image.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return "image/jpeg";
}
