import { pendingJobs } from './sync/OfflineSyncManager';
import { toRoutineDateKey } from './routineDate';

const INPUT_DRAFT_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;

function listKeys(storage: Storage, prefix: string) {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function readJson(storage: Storage, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/**
 * Drops per-user local data that is never read again, so localStorage does not grow until the
 * quota is hit and every answer fails to save. Pending sync data is never touched.
 */
export function sweepLocalStorage(userId: string, now = new Date(), storage: Storage = localStorage) {
  let removed = 0;
  const remove = (key: string) => {
    storage.removeItem(key);
    removed += 1;
  };

  // Runs when storage may already be full: free space first, and never let one failed rewrite
  // abort the rest of the sweep (the next sweep tries again).
  const rewrite = (key: string, value: unknown) => {
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      /* retried on the next sweep */
    }
  };

  const overviewPrefix = `lumina:home-overview:v1:${userId}:`;
  for (const key of listKeys(storage, overviewPrefix)) {
    const [routineDate, ...timeZoneParts] = key.slice(overviewPrefix.length).split(':');
    const timeZone = timeZoneParts.join(':');
    let currentDate: string | null;
    try {
      currentDate = toRoutineDateKey(now, timeZone);
    } catch {
      currentDate = null;
    }
    if (routineDate !== currentDate) remove(key);
  }

  const owedGroupIds = new Set(pendingJobs(userId).map((job) => job.id.split(':').slice(1).join(':')));
  const cachePrefix = `lumina.learning-cache.v1.${userId}.`;
  for (const key of listKeys(storage, cachePrefix)) {
    const value = readJson(storage, key) as { completed?: boolean; words?: unknown[]; groupTitle?: string } | null;
    const groupId = key.slice(cachePrefix.length);
    if (!value?.completed || !value.words?.length || owedGroupIds.has(groupId)) continue;
    rewrite(key, { groupTitle: value.groupTitle ?? '', words: [], session: null, completed: true });
  }

  for (const key of listKeys(storage, `lumina.input.v1.${userId}.`)) {
    const draft = readJson(storage, key) as { savedAt?: unknown; showAnswer?: unknown } | null;
    if (typeof draft?.savedAt === 'number') {
      if (now.getTime() - draft.savedAt > INPUT_DRAFT_MAX_AGE_MS) remove(key);
    } else if (draft?.showAnswer === true) {
      // A revealed legacy draft means the answer was already recorded; keep it (stamped, so it
      // expires later) so reopening the card advances instead of recording the answer twice.
      rewrite(key, { ...draft, savedAt: now.getTime() });
    } else {
      remove(key);
    }
  }

  return removed;
}
