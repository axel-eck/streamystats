import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  getImageContentType,
  getRemovedPoster,
  getTmdbId,
  pickPosterUrl,
} from "./removed-poster";

const poster = "https://image.tmdb.org/t/p/original/abc.jpg";
const result = (id: string, ImageUrl: unknown) => ({
  ProviderIds: { Tmdb: id },
  ImageUrl,
});

describe("getTmdbId", () => {
  test("reads the id whatever the provider's case", () => {
    expect(getTmdbId({ Imdb: "tt1", Tmdb: "86031" })).toBe("86031");
    expect(getTmdbId({ tmdb: 86031 })).toBe("86031");
  });

  test("refuses a missing id and one unsafe in a file name", () => {
    for (const ids of [null, {}, { Tmdb: "" }, { Tmdb: "../../etc" }]) {
      expect(getTmdbId(ids)).toBeNull();
    }
  });
});

describe("pickPosterUrl", () => {
  test("takes the result with the requested id, resized", () => {
    const results = [
      result("1", "https://image.tmdb.org/t/p/original/other.jpg"),
      result("2", poster),
    ];
    expect(pickPosterUrl({ results, tmdbId: "2" })).toBe(
      "https://image.tmdb.org/t/p/w500/abc.jpg",
    );
    expect(pickPosterUrl({ results, tmdbId: "3" })).toBeNull();
  });

  test("refuses any other host or protocol", () => {
    for (const url of [
      "http://image.tmdb.org/t/p/original/abc.jpg",
      "https://image.tmdb.org.evil.test/abc.jpg",
      "http://169.254.169.254/",
      "not a url",
      null,
    ]) {
      expect(
        pickPosterUrl({ results: [result("2", url)], tmdbId: "2" }),
      ).toBeNull();
    }
  });
});

describe("getRemovedPoster", () => {
  const image = Buffer.from("poster bytes");
  let cacheDir: string;
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
  let searchStatus: number;
  const title = () => ({
    cacheDir,
    serverUrl: "http://jellyfin.test",
    apiKey: "key",
    kind: "Series" as const,
    name: "Dr. STONE",
    tmdbId: "86031",
  });

  beforeEach(async () => {
    cacheDir = await mkdtemp(path.join(tmpdir(), "removed-poster-"));
    searchStatus = 200;
    const respond = async (url: unknown) =>
      String(url).startsWith("http://jellyfin.test/")
        ? Response.json([result("86031", poster)], { status: searchStatus })
        : new Response(image, { headers: { "content-type": "image/jpeg" } });
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(respond, { preconnect: () => undefined }),
    );
  });

  afterEach(async () => {
    fetchSpy.mockRestore();
    await rm(cacheDir, { recursive: true, force: true });
  });

  test("downloads once for simultaneous requests, then reads the disk", async () => {
    const posters = await Promise.all([
      getRemovedPoster(title()),
      getRemovedPoster(title()),
    ]);
    expect(posters).toEqual([image, image]);
    expect(await getRemovedPoster(title())).toEqual(image);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(await readdir(cacheDir)).toEqual(["series-86031"]);
  });

  test("reports a failed search and tries again on the next request", async () => {
    searchStatus = 500;
    expect(getRemovedPoster(title())).rejects.toThrow("500");
    await Bun.sleep(0);
    searchStatus = 200;
    expect(await getRemovedPoster(title())).toEqual(image);
  });

  test("still returns the poster when it cannot be saved", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const file = path.join(cacheDir, "file");
    await writeFile(file, "");
    expect(await getRemovedPoster({ ...title(), cacheDir: file })).toEqual(
      image,
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

test("getImageContentType recognizes PNG and WebP", () => {
  expect(getImageContentType(Buffer.from("\x89PNG....", "latin1"))).toBe(
    "image/png",
  );
  expect(getImageContentType(Buffer.from("RIFF1234WEBP"))).toBe("image/webp");
  expect(getImageContentType(Buffer.from("\xff\xd8\xff", "latin1"))).toBe(
    "image/jpeg",
  );
});
