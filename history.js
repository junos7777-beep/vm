/* VideoMerger — HistoryStore (IndexedDB)
 * 원본 Swift PlaylistHistoryStore(v45) 이식:
 *  - records  : SavedPlaylistRecord 배열 (최신순, 제한 없음)
 *  - cachedVideos : 영상 파일 캐시(On 일 때 병합 시점에 복사) — name 키
 *  - BackupBundle v2 스키마 호환 JSON 내보내기/가져오기
 */
(function () {
  'use strict';

  const DB_NAME = 'VideoMergerDB';
  const DB_VERSION = 1;
  const STORE_RECORDS = 'records';
  const STORE_CACHE = 'cachedVideos';
  const APPLE_EPOCH_OFFSET_MS = 978307200000; // 2001-01-01T00:00:00Z

  let dbPromise = null;

  function uuid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
      }
    } catch (_) {}
    const b = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(b);
    else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('이 브라우저에서는 IndexedDB를 사용할 수 없습니다.'));
        return;
      }
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_RECORDS)) {
          const store = db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE, { keyPath: 'name' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB를 열 수 없습니다.'));
      req.onblocked = () => reject(new Error('IndexedDB가 다른 화면에서 잠겨 있습니다.'));
    });
    return dbPromise;
  }

  function requestToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 요청 실패'));
    });
  }

  async function withStore(storeName, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(storeName, mode);
      } catch (e) {
        reject(e);
        return;
      }
      const store = tx.objectStore(storeName);
      let req;
      try {
        req = fn(store);
      } catch (e) {
        reject(e);
        return;
      }
      let result;
      if (req && typeof req === 'object' && 'onsuccess' in req) {
        req.onsuccess = () => {
          result = req.result;
        };
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB 트랜잭션 오류'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB 트랜잭션 취소'));
    });
  }

  /* ---------- 정규화 / 유연한 디코딩 (Swift 디코더 기본값과 동일) ---------- */

  function toNumber(v, fallback) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseDateFlexible(value) {
    if (value instanceof Date && !isNaN(value.getTime())) return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      // Swift JSONEncoder deferredToDate = 2001-01-01 기준 초. 큰 값은 epoch ms로 간주.
      if (Math.abs(value) > 1e11) return new Date(value);
      return new Date(APPLE_EPOCH_OFFSET_MS + value * 1000);
    }
    if (typeof value === 'string' && value.trim()) {
      let d = new Date(value);
      if (!isNaN(d.getTime())) return d;
      // "2026-12-30 13:52:42 +0000" 같은 형식 보정
      d = new Date(value.replace(' ', 'T').replace(' +', '+'));
      if (!isNaN(d.getTime())) return d;
    }
    return new Date();
  }

  function normalizeEntry(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uuid(),
      title: typeof raw.title === 'string' ? raw.title : '이름 없음',
      relativeOrSavedFileName:
        typeof raw.relativeOrSavedFileName === 'string' ? raw.relativeOrSavedFileName : '',
      duration: toNumber(raw.duration, 0),
      width: toNumber(raw.width, 0),
      height: toNumber(raw.height, 0),
      fileSizeMB: toNumber(raw.fileSizeMB, 0),
    };
  }

  function normalizeRecord(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    const entries = Array.isArray(raw.entries) ? raw.entries.map(normalizeEntry) : [];
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uuid(),
      createdAt: parseDateFlexible(raw.createdAt).toISOString(),
      modeName: typeof raw.modeName === 'string' && raw.modeName ? raw.modeName : '패스스루 병합',
      presetRaw: typeof raw.presetRaw === 'string' && raw.presetRaw ? raw.presetRaw : '1080p (1920x1080)',
      totalSourceMB: toNumber(raw.totalSourceMB, 0),
      estimatedOutputMB: toNumber(raw.estimatedOutputMB, 0),
      entries,
    };
  }

  /** BackupBundle(v2) 또는 레코드 배열(JSON 문자열/객체)을 모두 수용 */
  function decodeRecordsFlexible(input) {
    let data = input;
    if (typeof input === 'string') {
      try {
        data = JSON.parse(input);
      } catch (_) {
        throw new Error('백업 JSON 형식을 읽을 수 없습니다. 파일이 손상되었거나 다른 형식인지 확인하세요.');
      }
    }
    if (Array.isArray(data)) {
      return data.map(normalizeRecord);
    }
    if (data && typeof data === 'object' && Array.isArray(data.records)) {
      return data.records.map(normalizeRecord);
    }
    throw new Error('백업 JSON 형식을 읽을 수 없습니다. 파일이 손상되었거나 다른 형식인지 확인하세요.');
  }

  /* ---------- 레코드 ---------- */

  async function loadRecords() {
    try {
      const rows = await withStore(STORE_RECORDS, 'readonly', (store) => store.getAll());
      const list = Array.isArray(rows) ? rows.map(normalizeRecord) : [];
      list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return list;
    } catch (err) {
      console.warn('[VMHistory] loadRecords 실패', err);
      return [];
    }
  }

  async function persistRecords(records) {
    await withStore(STORE_RECORDS, 'readwrite', (store) => {
      store.clear();
      for (const rec of records) store.put(rec);
    });
  }

  function safeFilePart(name) {
    return String(name || 'video')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .slice(0, 120) || 'video';
  }

  async function getCachedEntry(name) {
    if (!name) return null;
    try {
      return await withStore(STORE_CACHE, 'readonly', (store) => store.get(name));
    } catch (_) {
      return null;
    }
  }

  /**
   * 병합 시작 시 대기 리스트 기록 저장 (원본 Swift saveRecord 이식)
   * - cacheVideos=true이면 영상 파일을 IndexedDB에 복사해 두고 그 이름을 entry에 기록
   * - 같은 파일을 이미 캐시한 항목(item.cachedName)은 다시 복사하지 않고 재사용
   */
  async function saveRecord(opts) {
    const { items, modeName, presetRaw, totalSourceMB, estimatedOutputMB, cacheVideos } = opts;
    if (!items || !items.length) return null;

    const entries = [];
    for (const item of items) {
      let storedName = item.title;
      const file = item.file;
      if (cacheVideos && file) {
        if (item.cachedName && (await getCachedEntry(item.cachedName))) {
          storedName = item.cachedName;
        } else {
          const safeName = `${uuid()}_${safeFilePart(item.title)}`;
          try {
            await withStore(STORE_CACHE, 'readwrite', (store) =>
              store.put({
                name: safeName,
                blob: file,
                size: file.size || 0,
                type: file.type || 'video/mp4',
                createdAt: Date.now(),
              })
            );
            storedName = safeName;
            item.cachedName = safeName;
          } catch (err) {
            console.warn('[VMHistory] 영상 캐시 저장 실패', err);
          }
        }
      }
      entries.push({
        id: uuid(),
        title: item.title,
        relativeOrSavedFileName: storedName,
        duration: item.duration,
        width: item.width,
        height: item.height,
        fileSizeMB: item.fileSizeMB,
      });
    }

    const record = {
      id: uuid(),
      createdAt: new Date().toISOString(),
      modeName,
      presetRaw,
      totalSourceMB,
      estimatedOutputMB,
      entries,
    };
    const records = await loadRecords();
    records.unshift(record);
    records.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    await persistRecords(records);
    return record;
  }

  /** 캐시에서 원본 영상 Blob 꺼내기 (없으면 null → 미연결) */
  async function resolveEntryBlob(entry) {
    if (!entry || !entry.relativeOrSavedFileName) return null;
    const cached = await getCachedEntry(entry.relativeOrSavedFileName);
    if (!cached || !cached.blob) return null;
    return cached.blob;
  }

  async function cacheSizeMB() {
    try {
      const rows = await withStore(STORE_CACHE, 'readonly', (store) => store.getAll());
      let total = 0;
      for (const row of rows || []) {
        total += (row.blob && row.blob.size) || row.size || 0;
      }
      return total / (1024 * 1024);
    } catch (err) {
      console.warn('[VMHistory] cacheSizeMB 실패', err);
      return 0;
    }
  }

  async function clearCacheOnly() {
    await withStore(STORE_CACHE, 'readwrite', (store) => store.clear());
  }

  async function deleteRecord(id) {
    let records = await loadRecords();
    const target = records.find((r) => r.id === id);
    if (target) {
      for (const entry of target.entries) {
        if (!entry.relativeOrSavedFileName) continue;
        try {
          await withStore(STORE_CACHE, 'readwrite', (store) => store.delete(entry.relativeOrSavedFileName));
        } catch (_) {}
      }
    }
    records = records.filter((r) => r.id !== id);
    await persistRecords(records);
    return records;
  }

  /** BackupBundle v2 JSON 텍스트 (Swift exportBackupJSON과 동일 스키마, 2칸 들여쓰기) */
  async function exportBackupText() {
    const records = await loadRecords();
    const bundle = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      records: records.map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        modeName: r.modeName,
        presetRaw: r.presetRaw,
        totalSourceMB: r.totalSourceMB,
        estimatedOutputMB: r.estimatedOutputMB,
        entries: r.entries.map((e) => ({
          id: e.id,
          title: e.title,
          relativeOrSavedFileName: e.relativeOrSavedFileName,
          duration: e.duration,
          width: e.width,
          height: e.height,
          fileSizeMB: e.fileSizeMB,
        })),
      })),
    };
    return JSON.stringify(bundle, null, 2);
  }

  /** 백업 가져오기: 같은 id는 건너뛰고 새 기록만 추가 후 최신순 정렬 */
  async function importBackupText(text) {
    const imported = decodeRecordsFlexible(text);
    const current = await loadRecords();
    const existing = new Set(current.map((r) => r.id));
    for (const rec of imported) {
      if (!existing.has(rec.id)) {
        current.push(rec);
        existing.add(rec.id);
      }
    }
    current.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    await persistRecords(current);
    return current;
  }

  window.VMHistory = {
    uuid,
    openDB,
    loadRecords,
    saveRecord,
    resolveEntryBlob,
    cacheSizeMB,
    clearCacheOnly,
    deleteRecord,
    exportBackupText,
    importBackupText,
    decodeRecordsFlexible,
    normalizeRecord,
  };
})();
