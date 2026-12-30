import path from "node:path";
import { db, items, servers } from "@streamystats/database";
import { and, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { requireSession } from "@/lib/api-auth";
import {
  getImageContentType,
  getLivePoster,
  getRemovedPoster,
  getTmdbId,
} from "@/lib/removed-poster";
import { getInternalUrl } from "@/lib/server-url";

// Next to the optimized images, the one directory the Docker image makes
// writable and that a volume can persist.
const CACHE_DIR = path.join(
  /* turbopackIgnore: true */ process.cwd(),
  ".next/cache/removed-posters",
);

const POSTER_COLUMNS = {
  id: items.id,
  name: items.name,
  type: items.type,
  seriesId: items.seriesId,
  providerIds: items.providerIds,
  deletedAt: items.deletedAt,
};

async function findItem({ serverId, id }: { serverId: number; id: string }) {
  const [item] = await db
    .select(POSTER_COLUMNS)
    .from(items)
    .where(and(eq(items.serverId, serverId), eq(items.id, id)))
    .limit(1);
  return item;
}

function notFound() {
  return Response.json(
    { error: "Poster not found" },
    { status: 404, headers: { "Cache-Control": "private, max-age=3600" } },
  );
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ serverId: string; itemId: string }> },
) {
  const { serverId, itemId } = await params;
  const { error } = await requireSession(serverId);
  if (error) return error;

  const id = Number(serverId);
  const item = await findItem({ serverId: id, id: itemId });
  if (!item?.deletedAt) return notFound();

  // Episodes and seasons stand for their series, as they do while it exists.
  const title =
    item.type === "Episode" || item.type === "Season"
      ? item.seriesId
        ? await findItem({ serverId: id, id: item.seriesId })
        : undefined
      : item;
  if (!title) return notFound();

  const [server] = await db
    .select({
      url: servers.url,
      internalUrl: servers.internalUrl,
      apiKey: servers.apiKey,
    })
    .from(servers)
    .where(eq(servers.id, id))
    .limit(1);
  if (!server) return notFound();
  const serverUrl = getInternalUrl(server);

  try {
    let poster = title.deletedAt
      ? null
      : await getLivePoster({ serverUrl, itemId: title.id });

    const tmdbId = getTmdbId(title.providerIds);
    if (
      !poster &&
      tmdbId &&
      (title.type === "Movie" || title.type === "Series")
    ) {
      poster = await getRemovedPoster({
        cacheDir: CACHE_DIR,
        serverUrl,
        apiKey: server.apiKey,
        kind: title.type,
        name: title.name,
        tmdbId,
      });
    }
    if (!poster) return notFound();

    return new Response(new Uint8Array(poster), {
      headers: {
        "Content-Type": getImageContentType(poster),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (cause) {
    console.error(
      `Could not load the poster of removed item ${itemId}:`,
      cause,
    );
    return Response.json(
      { error: "Poster unavailable" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
