/**
 * 日本100名城 巡城録 - IndexedDB 永続化マネージャー
 * 訪問ステータス、複数回の訪問記録、写真データ（自動リサイズ）、保存ルート、画像キャッシュを管理
 */
window.CastleDB = (function () {
  const DB_NAME = 'HyakumeijoLogDB';
  const DB_VERSION = 1;
  const FALLBACK_KEY = 'hyakumeijo_fallback_store_v1';
  const DELETED_LOG_KEY = 'hyakumeijo_deleted_log_v1';
  let dbPromise = null;
  let useFallback = false;
  let memoryFallback = {
    castleStates: {},
    visitLogs: {},
    photos: {},
    savedRoutes: {},
    imageCache: {}
  };

  function loadDeletedLog() {
    try {
      const raw = localStorage.getItem(DELETED_LOG_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          visitLogs: p.visitLogs || {},
          photos: p.photos || {},
          savedRoutes: p.savedRoutes || {}
        };
      }
    } catch (_) {}
    return { visitLogs: {}, photos: {}, savedRoutes: {} };
  }

  function saveDeletedLog(log) {
    try {
      localStorage.setItem(DELETED_LOG_KEY, JSON.stringify(log));
    } catch (_) {}
  }

  function recordDeleted(category, id) {
    const log = loadDeletedLog();
    log[category] = log[category] || {};
    log[category][id] = Date.now();
    saveDeletedLog(log);
  }

  function loadFallback() {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          memoryFallback = { ...memoryFallback, ...parsed };
        }
      }
    } catch (_) {}
  }

  function saveFallback() {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(memoryFallback));
    } catch (_) {
      // 容量超過時もメモリ上で継続動作
    }
  }

  function openDB() {
    if (useFallback) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        if (!('indexedDB' in window)) {
          useFallback = true;
          loadFallback();
          return resolve(null);
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('castleStates')) {
            db.createObjectStore('castleStates', { keyPath: 'castleId' });
          }
          if (!db.objectStoreNames.contains('visitLogs')) {
            const store = db.createObjectStore('visitLogs', { keyPath: 'id' });
            store.createIndex('castleId', 'castleId', { unique: false });
            store.createIndex('visitDate', 'visitDate', { unique: false });
          }
          if (!db.objectStoreNames.contains('photos')) {
            const store = db.createObjectStore('photos', { keyPath: 'id' });
            store.createIndex('castleId', 'castleId', { unique: false });
            store.createIndex('visitId', 'visitId', { unique: false });
          }
          if (!db.objectStoreNames.contains('savedRoutes')) {
            db.createObjectStore('savedRoutes', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('imageCache')) {
            db.createObjectStore('imageCache', { keyPath: 'castleId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          useFallback = true;
          loadFallback();
          resolve(null);
        };
      } catch (_) {
        useFallback = true;
        loadFallback();
        resolve(null);
      }
    });
    return dbPromise;
  }

  function getKeyPath(storeName) {
    return storeName === 'castleStates' || storeName === 'imageCache' ? 'castleId' : 'id';
  }

  async function withStore(storeName, mode, callback) {
    const db = await openDB();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const result = callback(store);
      tx.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getAll(storeName) {
    const db = await openDB();
    if (!db) return Object.values(memoryFallback[storeName] || {});
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function getOne(storeName, key) {
    const db = await openDB();
    if (!db) return (memoryFallback[storeName] && memoryFallback[storeName][key]) || null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function putOne(storeName, value) {
    const db = await openDB();
    if (!db) {
      const kp = getKeyPath(storeName);
      memoryFallback[storeName] = memoryFallback[storeName] || {};
      memoryFallback[storeName][value[kp]] = value;
      saveFallback();
      return value;
    }
    return withStore(storeName, 'readwrite', (store) => store.put(value));
  }

  async function deleteOne(storeName, key) {
    const db = await openDB();
    if (!db) {
      if (memoryFallback[storeName]) {
        delete memoryFallback[storeName][key];
        saveFallback();
      }
      return;
    }
    return withStore(storeName, 'readwrite', (store) => store.delete(key));
  }

  // 画像から撮影日（EXIF DateTimeOriginal 優先 → ファイル名 → ファイル更新日）を抽出
  function formatYmd(year, month, day) {
    const y = Number(year);
    const m = Number(month);
    const d = Number(day);
    if (y < 1980 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function parseExifDateString(str) {
    if (!str) return null;
    const m = str.match(/(\d{4})[:\-/](\d{2})[:\-/](\d{2})/);
    if (!m) return null;
    return formatYmd(m[1], m[2], m[3]);
  }

  function readAscii(view, offset, length) {
    let out = '';
    const end = Math.min(view.byteLength, offset + length);
    for (let i = offset; i < end; i++) {
      const code = view.getUint8(i);
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out;
  }

  function parseTiffExifDate(view, tiffStart) {
    if (tiffStart + 8 > view.byteLength) return null;
    const endian = view.getUint16(tiffStart, false);
    let littleEndian;
    if (endian === 0x4949) littleEndian = true; // 'II'
    else if (endian === 0x4d4d) littleEndian = false; // 'MM'
    else return null;

    if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return null;
    const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
    const ifd0Start = tiffStart + firstIfdOffset;

    const readIfd = (ifdStart) => {
      const tags = {};
      if (ifdStart + 2 > view.byteLength) return tags;
      const count = view.getUint16(ifdStart, littleEndian);
      for (let i = 0; i < count; i++) {
        const entry = ifdStart + 2 + i * 12;
        if (entry + 12 > view.byteLength) break;
        const tag = view.getUint16(entry, littleEndian);
        const type = view.getUint16(entry + 2, littleEndian);
        const numValues = view.getUint32(entry + 4, littleEndian);
        if (tag === 0x8769) {
          // ExifIFD ポインタ
          tags.exifIfdOffset = view.getUint32(entry + 8, littleEndian);
        } else if (type === 2 && (tag === 0x9003 || tag === 0x9004 || tag === 0x0132)) {
          // ASCII文字列の日時タグ
          const valOffset = numValues > 4 ? tiffStart + view.getUint32(entry + 8, littleEndian) : entry + 8;
          tags[tag] = readAscii(view, valOffset, numValues);
        }
      }
      return tags;
    };

    const ifd0 = readIfd(ifd0Start);
    let exifTags = {};
    if (ifd0.exifIfdOffset) {
      exifTags = readIfd(tiffStart + ifd0.exifIfdOffset);
    }

    // 優先順: DateTimeOriginal (0x9003) -> DateTimeDigitized (0x9004) -> DateTime (0x0132)
    const raw = exifTags[0x9003] || exifTags[0x9004] || ifd0[0x0132] || exifTags[0x0132];
    const parsed = parseExifDateString(raw);
    return parsed ? { date: parsed, source: 'exif', raw } : null;
  }

  function parseExifDateFromBuffer(buffer) {
    const view = new DataView(buffer);
    if (view.byteLength < 12) return null;

    // 1. JPEG の APP1 セグメントを標準走査
    if (view.getUint16(0, false) === 0xffd8) {
      let offset = 2;
      while (offset + 4 < view.byteLength) {
        if (view.getUint8(offset) !== 0xff) break;
        const marker = view.getUint8(offset + 1);
        offset += 2;
        if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        const size = view.getUint16(offset, false);
        if (size < 2 || offset + size > view.byteLength) break;
        if (marker === 0xe1 && size > 8) {
          // 'Exif\0\0' チェック
          if (readAscii(view, offset + 2, 4) === 'Exif' && view.getUint16(offset + 6, false) === 0x0000) {
            const hit = parseTiffExifDate(view, offset + 8);
            if (hit) return hit;
          }
        }
        offset += size;
      }
    }

    // 2. 汎用フォールバック（HEIC / PNG eXIf / WebP 等のバイナリ内 'Exif\0\0' スキャン）
    const bytes = new Uint8Array(buffer);
    const maxScan = Math.min(bytes.length - 14, 512 * 1024);
    for (let i = 0; i < maxScan; i++) {
      if (
        bytes[i] === 0x45 && // E
        bytes[i + 1] === 0x78 && // x
        bytes[i + 2] === 0x69 && // i
        bytes[i + 3] === 0x66 && // f
        bytes[i + 4] === 0x00 &&
        bytes[i + 5] === 0x00
      ) {
        const hit = parseTiffExifDate(view, i + 6);
        if (hit) return hit;
      }
    }
    return null;
  }

  function parseDateFromFilename(name) {
    if (!name) return null;
    // IMG_20240503_123456.jpg / 2024-05-03_castle.png 等
    const m = name.match(/(?:^|[^0-9])(20\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
    if (!m) return null;
    const date = formatYmd(m[1], m[2], m[3]);
    return date ? { date, source: 'filename' } : null;
  }

  async function extractPhotoDate(file) {
    if (!file) return null;
    try {
      // 先頭512KBだけ読み込んで高速EXIF解析（JPEG/HEICのEXIFは通常先頭領域にある）
      const slice = file.slice(0, 512 * 1024);
      const buffer = await slice.arrayBuffer();
      const exifHit = parseExifDateFromBuffer(buffer);
      if (exifHit) return exifHit;
    } catch (_) {}

    const nameHit = parseDateFromFilename(file.name);
    if (nameHit) return nameHit;

    if (file.lastModified && file.lastModified > 0) {
      const dt = new Date(file.lastModified);
      const date = formatYmd(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
      if (date) return { date, source: 'fileModified' };
    }
    return null;
  }

  // 画像リサイズ・圧縮ユーティリティ
  function resizeImageFile(file, maxSide = 1280, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
      reader.onload = (ev) => {
        const img = new Image();
        img.onerror = () => reject(new Error('画像形式のデコードに失敗しました'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxSide || height > maxSide) {
            if (width >= height) {
              height = Math.round((height * maxSide) / width);
              width = maxSide;
            } else {
              width = Math.round((width * maxSide) / height);
              height = maxSide;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(dataUrl);
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function genId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  return {
    openDB,
    genId,
    extractPhotoDate,
    resizeImageFile,

    // 城ステータス
    async getAllStates() {
      const list = await getAll('castleStates');
      const map = {};
      list.forEach((item) => {
        map[item.castleId] = item;
      });
      return map;
    },
    async saveState(state) {
      const record = {
        castleId: state.castleId,
        visited: !!state.visited,
        wantToVisit: !!state.wantToVisit,
        stamped: !!state.stamped,
        coverPhotoId: state.coverPhotoId || null,
        updatedAt: Date.now()
      };
      await putOne('castleStates', record);
      return record;
    },

    // 訪問記録
    async getAllVisits() {
      const list = await getAll('visitLogs');
      return list.sort((a, b) => (b.visitDate || '').localeCompare(a.visitDate || '') || b.createdAt - a.createdAt);
    },
    async getVisitsByCastle(castleId) {
      const all = await this.getAllVisits();
      return all.filter((v) => v.castleId === castleId);
    },
    async saveVisit(visit) {
      const record = {
        id: visit.id || genId('visit'),
        castleId: visit.castleId,
        visitDate: visit.visitDate || new Date().toISOString().slice(0, 10),
        weather: visit.weather || '晴れ',
        rating: Number(visit.rating) || 5,
        note: visit.note || '',
        createdAt: visit.createdAt || Date.now(),
        updatedAt: Date.now()
      };
      await putOne('visitLogs', record);
      return record;
    },
    async deleteVisit(visitId) {
      // 紐づく写真も削除
      const photos = await this.getPhotosByVisit(visitId);
      for (const p of photos) {
        await deleteOne('photos', p.id);
        recordDeleted('photos', p.id);
      }
      await deleteOne('visitLogs', visitId);
      recordDeleted('visitLogs', visitId);
    },

    // 写真
    async getAllPhotos() {
      const list = await getAll('photos');
      return list.sort((a, b) => b.createdAt - a.createdAt);
    },
    async getPhotosByCastle(castleId) {
      const list = await this.getAllPhotos();
      return list.filter((p) => p.castleId === castleId);
    },
    async getPhotosByVisit(visitId) {
      const list = await this.getAllPhotos();
      return list.filter((p) => p.visitId === visitId);
    },
    async addPhoto({ castleId, visitId, dataUrl, caption }) {
      const record = {
        id: genId('photo'),
        castleId,
        visitId: visitId || null,
        dataUrl,
        caption: caption || '',
        createdAt: Date.now()
      };
      await putOne('photos', record);
      return record;
    },
    async updatePhotoCaption(photoId, caption) {
      const existing = await getOne('photos', photoId);
      if (!existing) return null;
      existing.caption = caption;
      await putOne('photos', existing);
      return existing;
    },
    async deletePhoto(photoId) {
      await deleteOne('photos', photoId);
      recordDeleted('photos', photoId);
    },

    // 保存ルート
    async getSavedRoutes() {
      const list = await getAll('savedRoutes');
      return list.sort((a, b) => b.createdAt - a.createdAt);
    },
    async saveRoute(route) {
      const record = {
        id: route.id || genId('route'),
        name: route.name,
        travelMode: route.travelMode || 'driving',
        useCurrentLocation: !!route.useCurrentLocation,
        stops: route.stops || [],
        createdAt: route.createdAt || Date.now(),
        updatedAt: Date.now()
      };
      await putOne('savedRoutes', record);
      return record;
    },
    async deleteRoute(routeId) {
      await deleteOne('savedRoutes', routeId);
      recordDeleted('savedRoutes', routeId);
    },

    // Wikipedia画像キャッシュ
    async getCachedImage(castleId) {
      return getOne('imageCache', castleId);
    },
    async setCachedImage(castleId, url, version = 2) {
      return putOne('imageCache', { castleId, url, version, fetchedAt: Date.now() });
    },

    // Google Drive 同期用スナップショット取得・反映
    async getSyncSnapshot() {
      const [castleStates, visitLogs, photos, savedRoutes] = await Promise.all([
        getAll('castleStates'),
        getAll('visitLogs'),
        getAll('photos'),
        getAll('savedRoutes')
      ]);
      return {
        castleStates,
        visitLogs,
        photos,
        savedRoutes,
        deleted: loadDeletedLog()
      };
    },

    async applySyncSnapshot(snapshot) {
      const clearStore = async (storeName) => {
        const db = await openDB();
        if (!db) {
          memoryFallback[storeName] = {};
          saveFallback();
          return;
        }
        return withStore(storeName, 'readwrite', (store) => store.clear());
      };

      const replaceAll = async (storeName, items) => {
        await clearStore(storeName);
        for (const item of items || []) {
          await putOne(storeName, item);
        }
      };

      await replaceAll('castleStates', snapshot.castleStates);
      await replaceAll('visitLogs', snapshot.visitLogs);
      await replaceAll('photos', snapshot.photos);
      await replaceAll('savedRoutes', snapshot.savedRoutes);
      if (snapshot.deleted) {
        saveDeletedLog(snapshot.deleted);
      }
    },

    // バックアップ（エクスポート / インポート）
    async exportBackup(includePhotos = true) {
      const [states, visits, photos, routes] = await Promise.all([
        getAll('castleStates'),
        getAll('visitLogs'),
        includePhotos ? getAll('photos') : Promise.resolve([]),
        getAll('savedRoutes')
      ]);
      return {
        app: '日本百名城 巡城録',
        version: 1,
        exportedAt: new Date().toISOString(),
        includePhotos,
        castleStates: states,
        visitLogs: visits,
        photos,
        savedRoutes: routes
      };
    },

    async importBackup(data) {
      if (!data || data.app !== '日本百名城 巡城録') {
        throw new Error('バックアップファイルの形式が正しくありません。');
      }
      if (Array.isArray(data.castleStates)) {
        for (const item of data.castleStates) await putOne('castleStates', item);
      }
      if (Array.isArray(data.visitLogs)) {
        for (const item of data.visitLogs) await putOne('visitLogs', item);
      }
      if (Array.isArray(data.photos)) {
        for (const item of data.photos) await putOne('photos', item);
      }
      if (Array.isArray(data.savedRoutes)) {
        for (const item of data.savedRoutes) await putOne('savedRoutes', item);
      }
      return true;
    }
  };
})();
