import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { attemptBuffer } from '../../lib/attemptBuffer';
import { flushSyncQueue, pendingJobs } from '../../lib/syncQueue';
import { clearDeadLetters, deadLetterJobs, retryDeadLetters } from '../../lib/sync/OfflineSyncManager';
import { readLocal, writeLocal } from '../../lib/durableStorage';
import { sweepLocalStorage } from '../../lib/storageHygiene';
import { clearWordLookupCache } from '../../lib/wordLookup';
import '../../lib/ieltsSubmission';

export function SyncStatus() {
  const { user } = useAuth();
  const [pending, setPending] = useState(0);
  const [deadLetterCount, setDeadLetterCount] = useState(0);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [storageError, setStorageError] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const userId = user?.id ?? null;
  const previousUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    setStorageError(false);
    if (previousUserIdRef.current !== null && previousUserIdRef.current !== userId) clearWordLookupCache();
    previousUserIdRef.current = userId;
    if (!userId) return;
    try {
      sweepLocalStorage(userId);
    } catch (error) {
      console.warn('Local storage cleanup failed', error);
    }
  }, [userId]);

  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      setOffline(!navigator.onLine);
      setPending(pendingJobs(user.id).length + attemptBuffer.getPendingCount());
      setDeadLetterCount(deadLetterJobs(user.id).length);
    };
    const flush = (force: boolean) => {
      refresh();
      if (navigator.onLine)
        void Promise.all([flushSyncQueue(user.id, { ignoreBackoff: force }), attemptBuffer.flush({ force })]).then(
          refresh,
        );
    };
    const sync = () => flush(false);
    const syncNow = () => flush(true);
    const failed = () => setStorageError(true);
    const recovered = () => setStorageError(false);
    refresh();
    sync();
    const timer = window.setInterval(sync, 30000);
    window.addEventListener('online', syncNow);
    window.addEventListener('offline', refresh);
    window.addEventListener('lumina:resume', syncNow);
    window.addEventListener('lumina:sync-handlers-changed', sync);
    window.addEventListener('lumina:sync-change', refresh);
    window.addEventListener('lumina:sync-dead-letter', refresh);
    window.addEventListener('lumina:storage-error', failed);
    window.addEventListener('lumina:storage-recovered', recovered);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', syncNow);
      window.removeEventListener('offline', refresh);
      window.removeEventListener('lumina:resume', syncNow);
      window.removeEventListener('lumina:sync-handlers-changed', sync);
      window.removeEventListener('lumina:sync-change', refresh);
      window.removeEventListener('lumina:sync-dead-letter', refresh);
      window.removeEventListener('lumina:storage-error', failed);
      window.removeEventListener('lumina:storage-recovered', recovered);
    };
  }, [user]);

  useEffect(() => {
    if (import.meta.env.VITE_NATIVE_APP !== 'true' || !user) return;
    const key = `lumina.last-route.v1.${user.id}`;
    if (location.pathname === '/') {
      const route = readLocal<string>(key);
      navigate(route?.startsWith('/app/') ? route : '/app/home', { replace: true });
    } else if (location.pathname.startsWith('/app/')) {
      try {
        writeLocal(key, location.pathname + location.search);
      } catch {
        // Restoring the last route is a convenience; a full storage must not crash navigation.
      }
    }
  }, [location.pathname, location.search, navigate, user]);

  if (!user || (!storageError && !pending && !offline && !deadLetterCount)) return null;

  return (
    <div role={storageError ? 'alert' : 'status'} className="sync-status">
      {storageError
        ? '本机存储失败，请勿退出，并检查存储空间。'
        : pending > 0
          ? `${pending} 项进度已保存在本机，${offline ? '联网后同步' : '等待同步'}`
          : deadLetterCount > 0
            ? `${deadLetterCount} 项记录同步失败，已暂存在本机`
            : '网络已断开，已加载的答题内容可继续保存'}
      {!offline && !storageError && (pending > 0 || deadLetterCount > 0) && (
        <button
          type="button"
          onClick={() => {
            if (deadLetterCount > 0) {
              retryDeadLetters(user.id);
            }
            void flushSyncQueue(user.id, { ignoreBackoff: true });
            void attemptBuffer.flush({ force: true });
          }}
        >
          重试
        </button>
      )}
      {deadLetterCount > 0 && !pending && (
        <button
          type="button"
          onClick={() => {
            if (window.confirm(`放弃后，这 ${deadLetterCount} 项学习记录将从本机删除，不会再同步。确定放弃吗？`)) {
              clearDeadLetters(user.id);
            }
          }}
        >
          放弃
        </button>
      )}
    </div>
  );
}
