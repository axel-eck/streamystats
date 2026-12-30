import { describe, expect, test } from "bun:test";
import { type PersonTitleStat, rankPeople } from "./rank-people";

function stat(
  person: string,
  titleId: string,
  watchTime: number,
  sortOrder: number | null = 0,
): PersonTitleStat {
  return {
    personId: person,
    personName: person,
    primaryImageTag: null,
    titleId,
    watchTime,
    playCount: 1,
    sortOrder,
  };
}

const names = (stats: PersonTitleStat[], limit = 10) =>
  rankPeople(stats, limit).map((person) => person.name);

describe("rankPeople", () => {
  test("puts the number of titles before watch time", () => {
    expect(
      names([
        stat("binge", "series", 1000),
        stat("regular", "movie-1", 10),
        stat("regular", "movie-2", 10),
      ]),
    ).toEqual(["regular", "binge"]);
  });

  test("adds movies and series together", () => {
    expect(
      rankPeople([stat("a", "series", 100), stat("a", "movie", 20)], 10),
    ).toEqual([
      {
        id: "a",
        name: "a",
        primaryImageTag: null,
        totalWatchTime: 120,
        totalPlayCount: 2,
        itemCount: 2,
      },
    ]);
  });

  test("keeps the best billed person of a series ahead of the other casts", () => {
    expect(
      names(
        [
          stat("guest", "series", 1000, 9),
          stat("lead", "series", 1000, 0),
          stat("unbilled", "series", 1000, null),
          stat("other", "movie", 10),
        ],
        2,
      ),
    ).toEqual(["lead", "other"]);
  });

  test("treats a series and its movie as one cast", () => {
    expect(
      names(
        [
          stat("voice-1", "series", 100, 0),
          stat("voice-1", "movie", 10, 0),
          stat("voice-2", "series", 100, 1),
          stat("voice-2", "movie", 10, 1),
          stat("other", "film", 5),
        ],
        2,
      ),
    ).toEqual(["voice-1", "other"]);
  });

  test("fills the list with the same cast when nothing else was watched", () => {
    expect(
      names([stat("b", "series", 10, 1), stat("a", "series", 10, 0)]),
    ).toEqual(["a", "b"]);
  });

  test("returns nothing without stats", () => {
    expect(rankPeople([], 10)).toEqual([]);
  });
});
