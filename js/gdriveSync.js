/**
 * 日本百名城 巡城録 — Google Drive 自動同期エンジン
 * Google Identity Services (OAuth 2.0) + Google Drive API v3 (drive.file スコープ)
 *
 * 保存構成（ユーザーの Google Drive 内）:
 *   📁 日本百名城_巡城録/
 *     ├── 📄 records.json          （訪問ステータス・訪問記録・保存ルート・写真メタ情報・削除履歴）
 *     └── 🖼️ photo_<id>.jpg        （各写真を増分アップロード・ダウンロード）
 */
window.GDriveSync = (function () {
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const FOLDER_NAME = '日本百名城_巡城録';
  const RECORDS_FILENAME = 'records.json';
  const CLIENT_ID_KEY = 'hyakumeijo_gdrive_client_id';
  const META_STORAGE_KEY = 'hyakumeijo_gdrive_meta_v1';

  let tokenClient = null;
  let accessToken = null;
  let tokenExpiresAt = 0;
  let userEmail = null;
  let folderId = null;
  let recordsFileId = null;
  let status = 'disconnected'; // disconnected | connecting | syncing | synced | error | expired
  let lastSyncAt = null;
  let lastError = '';
  let syncTimer = null;
  let isSyncing = false;
  let pendingResync = false;
  const listeners = [];

  function loadMeta() {
    try {
      const raw = localStorage.getItem(META_STORAGE_KEY);
      if (raw) {
        const m = JSON.parse(raw);
        lastSyncAt = m.lastSyncAt || null;
        userEmail = m.userEmail || null;
      }
    } catch (_) {}
  }

  function saveMeta() {
    try {
      localStorage.setItem(META_STORAGE_KEY, JSON.stringify({ lastSyncAt, userEmail }));
    } catch (_) {}
  }

  function getClientId() {
    const fromConfig = (window.APP_CONFIG && window.APP_CONFIG.GOOGLE_CLIENT_ID || '').trim();
    if (fromConfig) return fromConfig;
    try {
      return (localStorage.getItem(CLIENT_ID_KEY) || '').trim();
    } catch (_) {
      return '';
    }
  }

  function setCustomClientId(id) {
    const clean = (id || '').trim();
    try {
      if (clean) localStorage.setItem(CLIENT_ID_KEY, clean);
      else localStorage.removeItem(CLIENT_ID_KEY);
    } catch (_) {}
    tokenClient = null;
    notify();
  }

  function isClientIdFromConfig() {
    return !!((window.APP_CONFIG && window.APP_CONFIG.GOOGLE_CLIENT_ID) || '').trim();
  }

  function notify() {
    const snapshot = getStatus();
    listeners.forEach((fn) => fn(snapshot));
  }

  function subscribe(fn) {
    listeners.push(fn);
  }

  function getStatus() {
    return {
      status,
      isConnected: !!accessToken && Date.now() < tokenExpiresAt,
      clientId: getClientId(),
      isFromConfig: isClientIdFromConfig(),
      userEmail,
      lastSyncAt,
      lastError
    };
  }

  function setStatus(nextStatus, errorMsg = '') {
    status = nextStatus;
    lastError = errorMsg;
    notify();
  }

  // Google Identity Services スクリプト待機
  function waitForGis(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (window.google && window.google.accounts && window.google.accounts.oauth2) {
        return resolve();
      }
      const start = Date.now();
      const iv = setInterval(() => {
        if (window.google && window.google.accounts && window.google.accounts.oauth2) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(iv);
          reject(new Error('Googleログインライブラリを読み込めませんでした。オンライン環境で開いているかご確認ください。'));
        }
      }, 150);
    });
  }

  // OAuth トークン取得（prompt: '' | 'consent' | 'none'）
  async function requestAccessToken(promptMode = '') {
    const clientId = getClientId();
    if (!clientId) {
      throw new Error('Google OAuth クライアントIDが未設定です。');
    }
    if (window.location.protocol === 'file:') {
      throw new Error('ローカルファイル（file://）からはGoogleログインを利用できません。GitHub Pages等で公開したURL（https://）またはlocalhostから開いてください。');
    }

    await waitForGis();

    return new Promise((resolve, reject) => {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: (resp) => {
          if (resp.error) {
            return reject(new Error(resp.error_description || resp.error));
          }
          accessToken = resp.access_token;
          tokenExpiresAt = Date.now() + (Number(resp.expires_in || 3600) - 90) * 1000;
          resolve(accessToken);
        },
        error_callback: (err) => {
          reject(new Error((err && err.message) || 'Google認証がキャンセルまたはブロックされました。'));
        }
      });

      tokenClient.requestAccessToken({ prompt: promptMode });
    });
  }

  // Google Drive REST API ヘルパー
  async function driveFetch(url, options = {}) {
    if (!accessToken || Date.now() >= tokenExpiresAt) {
      setStatus('expired', 'Google認証の有効期限が切れました。再接続してください。');
      throw new Error('TOKEN_EXPIRED');
    }
    const headers = new Headers(options.headers || {});
    headers.set('Authorization', `Bearer ${accessToken}`);
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) {
      accessToken = null;
      tokenExpiresAt = 0;
      setStatus('expired', 'Google認証の有効期限が切れました。再接続してください。');
      throw new Error('TOKEN_EXPIRED');
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Google Drive API エラー (${res.status}): ${errText.slice(0, 200)}`);
    }
    return res;
  }

  async function fetchDriveAboutEmail() {
    try {
      const res = await driveFetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)');
      const json = await res.json();
      if (json.user && json.user.emailAddress) {
        userEmail = json.user.emailAddress;
        saveMeta();
      }
    } catch (_) {}
  }

  // 専用フォルダ検索・作成
  async function ensureFolder() {
    if (folderId) return folderId;
    const q = encodeURIComponent(
      `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    );
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`);
    const data = await res.json();
    if (data.files && data.files.length > 0) {
      folderId = data.files[0].id;
      return folderId;
    }
    const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder'
      })
    });
    const created = await createRes.json();
    folderId = created.id;
    return folderId;
  }

  // フォルダ内ファイル一覧取得
  async function listFolderFiles(fId) {
    const files = [];
    let pageToken = '';
    do {
      const q = encodeURIComponent(`'${fId}' in parents and trashed=false`);
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime)&pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`;
      const res = await driveFetch(url);
      const data = await res.json();
      if (Array.isArray(data.files)) files.push(...data.files);
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  // マルチパートアップロード（JSONまたはバイナリ）
  async function uploadFile({ fileId, name, parentId, mimeType, blob }) {
    const metadata = fileId ? { name } : { name, parents: [parentId] };
    const boundary = 'hyakumeijo_boundary_' + Math.random().toString(36).slice(2);
    const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`;
    const fileHeader = `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
    const closing = `\r\n--${boundary}--`;

    const body = new Blob([metaPart, fileHeader, blob, closing], {
      type: `multipart/related; boundary=${boundary}`
    });

    const url = fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';

    const res = await driveFetch(url, {
      method: fileId ? 'PATCH' : 'POST',
      body
    });
    const json = await res.json();
    return json.id;
  }

  async function downloadJsonFile(fileId) {
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
    return res.json();
  }

  async function downloadBlobAsDataUrl(fileId) {
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('写真データのデコードに失敗しました'));
      reader.readAsDataURL(blob);
    });
  }

  async function deleteDriveFile(fileId) {
    try {
      await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, { method: 'DELETE' });
    } catch (_) {}
  }

  function dataUrlToBlob(dataUrl) {
    const parts = dataUrl.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(parts[1]);
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
    return new Blob([u8], { type: mime });
  }

  // レコード配列のマージ（updatedAtが新しい方を採用＋削除履歴を尊重）
  function mergeRecords(localArr, remoteArr, keyField, deletedMap) {
    const map = new Map();
    const apply = (item) => {
      const key = item[keyField];
      const delTs = deletedMap[key] || 0;
      const itemTs = item.updatedAt || item.createdAt || 0;
      if (delTs > itemTs) return;
      const existing = map.get(key);
      if (!existing || itemTs >= (existing.updatedAt || existing.createdAt || 0)) {
        map.set(key, item);
      }
    };
    (remoteArr || []).forEach(apply);
    (localArr || []).forEach(apply);
    return Array.from(map.values());
  }

  function mergeDeletedMaps(a, b) {
    const res = { ...(a || {}) };
    Object.entries(b || {}).forEach(([k, ts]) => {
      if (!res[k] || ts > res[k]) res[k] = ts;
    });
    return res;
  }

  // メイン双方向同期処理
  async function syncNow(onDataUpdated) {
    if (!accessToken || Date.now() >= tokenExpiresAt) {
      setStatus('expired', 'Google Driveと再接続してください');
      return false;
    }
    if (isSyncing) {
      pendingResync = true;
      return false;
    }

    isSyncing = true;
    setStatus('syncing');

    try {
      const fId = await ensureFolder();
      const driveFiles = await listFolderFiles(fId);
      const recFile = driveFiles.find((f) => f.name === RECORDS_FILENAME);
      recordsFileId = recFile ? recFile.id : null;

      // 1. ローカル＆リモートデータ取得
      const localSnap = await window.CastleDB.getSyncSnapshot();
      let remoteSnap = {
        castleStates: [],
        visitLogs: [],
        photoMetas: [],
        savedRoutes: [],
        deleted: { visitLogs: {}, photos: {}, savedRoutes: {} }
      };

      if (recordsFileId) {
        try {
          const downloaded = await downloadJsonFile(recordsFileId);
          if (downloaded && typeof downloaded === 'object') {
            remoteSnap = {
              castleStates: downloaded.castleStates || [],
              visitLogs: downloaded.visitLogs || [],
              photoMetas: downloaded.photoMetas || [],
              savedRoutes: downloaded.savedRoutes || [],
              deleted: downloaded.deleted || { visitLogs: {}, photos: {}, savedRoutes: {} }
            };
          }
        } catch (err) {
          console.warn('records.json 読み込み失敗（新規扱いで継続）:', err);
        }
      }

      // 2. 削除マップ統合
      const mergedDeleted = {
        visitLogs: mergeDeletedMaps(localSnap.deleted.visitLogs, remoteSnap.deleted.visitLogs),
        photos: mergeDeletedMaps(localSnap.deleted.photos, remoteSnap.deleted.photos),
        savedRoutes: mergeDeletedMaps(localSnap.deleted.savedRoutes, remoteSnap.deleted.savedRoutes)
      };

      // 3. 構造データ統合
      const mergedStates = mergeRecords(localSnap.castleStates, remoteSnap.castleStates, 'castleId', {});
      const mergedVisits = mergeRecords(localSnap.visitLogs, remoteSnap.visitLogs, 'id', mergedDeleted.visitLogs);
      const mergedRoutes = mergeRecords(localSnap.savedRoutes, remoteSnap.savedRoutes, 'id', mergedDeleted.savedRoutes);

      // 4. 写真の増分同期
      const drivePhotoByName = new Map();
      driveFiles.forEach((f) => {
        if (f.name.startsWith('photo_')) drivePhotoByName.set(f.name, f.id);
      });

      const localPhotoMap = new Map(localSnap.photos.map((p) => [p.id, p]));
      const remoteMetaMap = new Map(remoteSnap.photoMetas.map((m) => [m.id, m]));
      const allPhotoIds = new Set([...localPhotoMap.keys(), ...remoteMetaMap.keys()]);

      const finalPhotos = [];
      const finalPhotoMetas = [];

      for (const pid of allPhotoIds) {
        const localP = localPhotoMap.get(pid);
        const remoteM = remoteMetaMap.get(pid);
        const fileName = `photo_${pid}.jpg`;
        const existingDriveId = (remoteM && remoteM.driveFileId) || drivePhotoByName.get(fileName) || null;
        const delTs = mergedDeleted.photos[pid] || 0;
        const createdTs = (localP && localP.createdAt) || (remoteM && remoteM.createdAt) || 0;

        // 削除済み写真はDriveからも消す
        if (delTs > createdTs) {
          if (existingDriveId) await deleteDriveFile(existingDriveId);
          continue;
        }

        if (localP && !existingDriveId) {
          // ローカルにあるがDrive未送信 -> アップロード
          const blob = dataUrlToBlob(localP.dataUrl);
          const uploadedId = await uploadFile({
            fileId: null,
            name: fileName,
            parentId: fId,
            mimeType: blob.type || 'image/jpeg',
            blob
          });
          finalPhotos.push(localP);
          finalPhotoMetas.push({
            id: localP.id,
            castleId: localP.castleId,
            visitId: localP.visitId,
            caption: localP.caption || '',
            createdAt: localP.createdAt,
            driveFileId: uploadedId
          });
        } else if (!localP && existingDriveId && remoteM) {
          // Driveにあるがローカルに無い -> ダウンロード
          try {
            const dataUrl = await downloadBlobAsDataUrl(existingDriveId);
            finalPhotos.push({
              id: remoteM.id,
              castleId: remoteM.castleId,
              visitId: remoteM.visitId,
              caption: remoteM.caption || '',
              createdAt: remoteM.createdAt,
              dataUrl
            });
            finalPhotoMetas.push({ ...remoteM, driveFileId: existingDriveId });
          } catch (err) {
            console.warn('写真ダウンロード失敗:', pid, err);
          }
        } else if (localP) {
          // 両方に存在
          finalPhotos.push(localP);
          finalPhotoMetas.push({
            id: localP.id,
            castleId: localP.castleId,
            visitId: localP.visitId,
            caption: localP.caption || (remoteM && remoteM.caption) || '',
            createdAt: localP.createdAt,
            driveFileId: existingDriveId
          });
        }
      }

      // 5. ローカルDBへ統合結果を反映
      await window.CastleDB.applySyncSnapshot({
        castleStates: mergedStates,
        visitLogs: mergedVisits,
        photos: finalPhotos,
        savedRoutes: mergedRoutes,
        deleted: mergedDeleted
      });

      // 6. Drive の records.json を最新化
      const payload = {
        app: '日本百名城 巡城録',
        version: 2,
        updatedAt: Date.now(),
        castleStates: mergedStates,
        visitLogs: mergedVisits,
        photoMetas: finalPhotoMetas,
        savedRoutes: mergedRoutes,
        deleted: mergedDeleted
      };
      const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      recordsFileId = await uploadFile({
        fileId: recordsFileId,
        name: RECORDS_FILENAME,
        parentId: fId,
        mimeType: 'application/json',
        blob: jsonBlob
      });

      lastSyncAt = Date.now();
      saveMeta();
      setStatus('synced');
      if (typeof onDataUpdated === 'function') {
        await onDataUpdated();
      }
      return true;
    } catch (err) {
      if (err.message !== 'TOKEN_EXPIRED') {
        setStatus('error', err.message || '同期に失敗しました');
      }
      return false;
    } finally {
      isSyncing = false;
      if (pendingResync && accessToken && Date.now() < tokenExpiresAt) {
        pendingResync = false;
        syncNow(onDataUpdated);
      }
    }
  }

  // ログイン＆初回同期
  async function connect(onDataUpdated, forceConsent = false) {
    setStatus('connecting');
    try {
      await requestAccessToken(forceConsent ? 'consent' : '');
      await fetchDriveAboutEmail();
      return await syncNow(onDataUpdated);
    } catch (err) {
      setStatus('error', err.message || 'Googleログインに失敗しました');
      throw err;
    }
  }

  function disconnect() {
    if (accessToken && window.google && window.google.accounts && window.google.accounts.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(accessToken);
      } catch (_) {}
    }
    accessToken = null;
    tokenExpiresAt = 0;
    folderId = null;
    recordsFileId = null;
    userEmail = null;
    saveMeta();
    setStatus('disconnected');
  }

  // データ変更後の自動同期スケジュール（1.5秒デバウンス）
  function scheduleAutoSync(onDataUpdated) {
    if (!accessToken) return;
    if (Date.now() >= tokenExpiresAt) {
      setStatus('expired', 'Google認証の期限が切れました。再接続すると自動同期されます。');
      return;
    }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncNow(onDataUpdated);
    }, 1500);
  }

  loadMeta();

  return {
    subscribe,
    getStatus,
    getClientId,
    setCustomClientId,
    connect,
    disconnect,
    syncNow,
    scheduleAutoSync,
    FOLDER_NAME
  };
})();
