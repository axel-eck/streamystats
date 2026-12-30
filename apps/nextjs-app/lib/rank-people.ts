export interface PersonTitleStat {
  personId: string;
  personName: string;
  primaryImageTag: string | null;
  /** Movie or series the watch time belongs to. */
  titleId: string;
  watchTime: number;
  playCount: number;
  /** Billing position in the title's credits, lowest first. */
  sortOrder: number | null;
}

export interface RankedPerson {
  id: string;
  name: string;
  primaryImageTag: string | null;
  totalWatchTime: number;
  totalPlayCount: number;
  itemCount: number;
}

interface Candidate extends RankedPerson {
  mainTitleId: string;
  mainTitleWatchTime: number;
  billing: number;
}

/**
 * Ranks people by how many different titles they were watched in, then by
 * watch time. Expects one row per person and title.
 *
 * Everyone credited on a series gets all of its watch time, so one binge would
 * fill the list with a single cast. Only the first person of each main title
 * (the one they were watched in the most) is kept, and the others come back
 * after them only when there are too few people to reach the limit.
 */
export function rankPeople(
  stats: PersonTitleStat[],
  limit: number,
): RankedPerson[] {
  const candidates = new Map<string, Candidate>();

  for (const stat of stats) {
    const billing = stat.sortOrder ?? Number.MAX_SAFE_INTEGER;
    const existing = candidates.get(stat.personId);

    if (!existing) {
      candidates.set(stat.personId, {
        id: stat.personId,
        name: stat.personName,
        primaryImageTag: stat.primaryImageTag,
        totalWatchTime: stat.watchTime,
        totalPlayCount: stat.playCount,
        itemCount: 1,
        mainTitleId: stat.titleId,
        mainTitleWatchTime: stat.watchTime,
        billing,
      });
      continue;
    }

    existing.totalWatchTime += stat.watchTime;
    existing.totalPlayCount += stat.playCount;
    existing.itemCount += 1;
    if (stat.watchTime > existing.mainTitleWatchTime) {
      existing.mainTitleId = stat.titleId;
      existing.mainTitleWatchTime = stat.watchTime;
      existing.billing = billing;
    }
  }

  const sorted = [...candidates.values()].sort(
    (a, b) =>
      b.itemCount - a.itemCount ||
      b.totalWatchTime - a.totalWatchTime ||
      a.billing - b.billing ||
      a.name.localeCompare(b.name),
  );

  const seenTitles = new Set<string>();
  const leads: Candidate[] = [];
  const others: Candidate[] = [];
  for (const person of sorted) {
    if (seenTitles.has(person.mainTitleId)) {
      others.push(person);
    } else {
      seenTitles.add(person.mainTitleId);
      leads.push(person);
    }
  }

  return [...leads, ...others].slice(0, limit).map((person) => ({
    id: person.id,
    name: person.name,
    primaryImageTag: person.primaryImageTag,
    totalWatchTime: person.totalWatchTime,
    totalPlayCount: person.totalPlayCount,
    itemCount: person.itemCount,
  }));
}
