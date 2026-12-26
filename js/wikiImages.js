/**
 * 日本100名城 城写真自動取得＆キャッシュ v3
 * - MediaWiki Action API の 50件一括取得（pilimit=max, piprop=thumbnail|original）
 * - fetch (CORS) に加え、file:// でも確実に通る JSONP フォールバックを内蔵
 * - Wikimedia 2025-2026年仕様に準拠：
 *   1. Referer を隠さない（no-referrer を使わない）
 *   2. 標準サムネイル幅ステップ（330px / 500px）へ自動フォールバック＋original救済
 *   3. 同時3件までのロードキューで 429 Too Many Requests バーストを回避
 */
window.WikiImages = (function () {
  // castleId -> { thumb: string|null, original: string|null }
  const memoryCache = new Map();
  const CACHE_TTL = 1000 * 60 * 60 * 24 * 30;
  const CACHE_VERSION = 3;
  let prefetchPromise = null;
  let jsonpSeq = 0;

  // 画像ロード用スロットリングキュー（同時最大3枚・間隔120ms）
  const loadQueue = [];
  let activeLoads = 0;
  const MAX_CONCURRENT_LOADS = 3;

  function enqueueImageLoad(task) {
    loadQueue.push(task);
    drainQueue();
  }

  function drainQueue() {
    while (activeLoads < MAX_CONCURRENT_LOADS && loadQueue.length > 0) {
      const task = loadQueue.shift();
      activeLoads++;
      task()
        .catch(() => {})
        .finally(() => {
          setTimeout(() => {
            activeLoads--;
            drainQueue();
          }, 120);
        });
    }
  }

  // 和モダンSVGフォールバック（読み込み中・オフライン用）
  function createFallbackSvg(castle) {
    const regionColors = {
      '北海道': ['#24425c', '#3c6b8c', '#c9a66b'],
      '東北': ['#2c3e50', '#4f6d7a', '#d4a373'],
      '関東': ['#2b3445', '#4a5568', '#c89b54'],
      '甲信越': ['#2e4347', '#4f7378', '#d6b47c'],
      '北陸': ['#233b4d', '#3e627a', '#cbb07a'],
      '東海': ['#333b4d', '#546480', '#d4af37'],
      '近畿': ['#3b2a34', '#634353', '#d4a76a'],
      '中国': ['#2c3d38', '#4a695f', '#cfb074'],
      '四国': ['#1f4552', '#396f80', '#d9b873'],
      '九州': ['#3d2e2a', '#694e45', '#d9a86c'],
      '沖縄': ['#1e4d5c', '#2e7d8c', '#e07a5f']
    };
    const [c1, c2, accent] = regionColors[castle.region] || ['#2b3445', '#4a5568', '#c89b54'];
    const isGusuku = castle.type.includes('グスク');
    const isMountain = castle.type.includes('山城') && !castle.type.includes('平山');
    const isAncient = castle.type.includes('古代') || castle.type.includes('環濠') || castle.type.includes('チャシ');

    let silhouette = '';
    if (isGusuku) {
      silhouette = `
        <path d="M40 210 Q140 175 240 190 Q340 200 440 165 L440 250 L40 250 Z" fill="rgba(255,255,255,0.12)"/>
        <path d="M120 195 Q220 160 360 175 L360 220 L120 220 Z" fill="rgba(255,255,255,0.18)"/>
        <path d="M210 185 A26 26 0 0 1 262 185 L262 220 L210 220 Z" fill="${c1}"/>
      `;
    } else if (isMountain || isAncient) {
      silhouette = `
        <path d="M0 240 L120 140 L210 175 L320 115 L480 240 Z" fill="rgba(255,255,255,0.1)"/>
        <path d="M80 240 L240 130 L400 240 Z" fill="rgba(255,255,255,0.16)"/>
        <rect x="205" y="135" width="70" height="22" fill="rgba(255,255,255,0.22)"/>
        <path d="M195 135 L240 112 L285 135 Z" fill="rgba(255,255,255,0.28)"/>
      `;
    } else {
      silhouette = `
        <polygon points="145,230 165,175 315,175 335,230" fill="rgba(255,255,255,0.15)"/>
        <rect x="180" y="145" width="120" height="30" fill="rgba(255,255,255,0.2)"/>
        <path d="M162 148 Q240 132 318 148 L302 135 L178 135 Z" fill="rgba(255,255,255,0.26)"/>
        <rect x="196" y="112" width="88" height="25" fill="rgba(255,255,255,0.22)"/>
        <path d="M180 115 Q240 100 300 115 L286 104 L194 104 Z" fill="rgba(255,255,255,0.28)"/>
        <rect x="214" y="84" width="52" height="21" fill="rgba(255,255,255,0.24)"/>
        <path d="M198 86 Q240 70 282 86 L264 74 L216 74 Z" fill="rgba(255,255,255,0.32)"/>
      `;
    }

    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${c1}"/>
          <stop offset="100%" stop-color="${c2}"/>
        </linearGradient>
      </defs>
      <rect width="480" height="270" fill="url(#g)"/>
      <circle cx="385" cy="66" r="34" fill="${accent}" opacity="0.22"/>
      ${silhouette}
      <text x="24" y="42" fill="${accent}" font-family="serif" font-size="14" letter-spacing="2" opacity="0.9">日本百名城 第${castle.id}番</text>
      <text x="24" y="76" fill="#ffffff" font-family="serif" font-size="26" font-weight="bold" opacity="0.92">${esc(castle.name)}</text>
      <text x="24" y="98" fill="#ffffff" font-family="sans-serif" font-size="12" opacity="0.7">${esc(castle.prefecture)} ・ ${esc(castle.type)}</text>
    </svg>`;

    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  }

  // JSONP リクエスト（file:// でも CORS エラーなしで確実にMediaWiki APIを叩ける）
  function fetchJsonp(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const cbName = '__wikiJsonpCb_' + Date.now() + '_' + (++jsonpSeq);
      const script = document.createElement('script');
      let timer = null;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        delete window[cbName];
        if (script.parentNode) script.parentNode.removeChild(script);
      };

      window[cbName] = (data) => {
        cleanup();
        resolve(data);
      };

      script.onerror = () => {
        cleanup();
        reject(new Error('JSONP failed'));
      };

      timer = setTimeout(() => {
        cleanup();
        reject(new Error('JSONP timeout'));
      }, timeoutMs);

      const sep = url.includes('?') ? '&' : '?';
      script.src = `${url}${sep}callback=${cbName}`;
      document.head.appendChild(script);
    });
  }

  // fetch を試し、失敗時（file:// の CORS 等）は JSONP に自動フォールバック
  async function queryMediaWiki(baseUrl) {
    // file:// の場合は最初から JSONP の方が高速かつ確実
    if (window.location.protocol !== 'file:') {
      try {
        const res = await fetch(`${baseUrl}&origin=*`, { mode: 'cors' });
        if (res.ok) return await res.json();
      } catch (_) {}
    }
    try {
      return await fetchJsonp(baseUrl);
    } catch (_) {
      // 念のためもう一度 fetch
      try {
        const res = await fetch(`${baseUrl}&origin=*`, { mode: 'cors' });
        if (res.ok) return await res.json();
      } catch (__) {}
    }
    return null;
  }

  // MediaWiki Action API で最大50件の城写真を一括取得（pilimit=max 必須）
  async function fetchBatchPageImages(castlesChunk) {
    const titleToCastles = new Map();
    const titles = [];
    castlesChunk.forEach((c) => {
      const t = c.wikiTitle || c.name;
      if (!titleToCastles.has(t)) {
        titleToCastles.set(t, []);
        titles.push(t);
      }
      titleToCastles.get(t).push(c);
    });

    const apiUrl =
      'https://ja.wikipedia.org/w/api.php?action=query&format=json' +
      '&prop=pageimages&piprop=thumbnail|original&pilimit=max&pithumbsize=500&redirects=1' +
      '&titles=' +
      encodeURIComponent(titles.join('|'));

    const json = await queryMediaWiki(apiUrl);
    if (!json || !json.query) return;

    const query = json.query;
    const aliasMap = new Map();
    (query.normalized || []).forEach((n) => aliasMap.set(n.to, n.from));
    (query.redirects || []).forEach((r) => {
      const orig = aliasMap.get(r.from) || r.from;
      aliasMap.set(r.to, orig);
    });

    const pages = Object.values(query.pages || {});
    for (const page of pages) {
      const thumbUrl = (page.thumbnail && page.thumbnail.source) || null;
      const origUrl = (page.original && page.original.source) || null;
      if (!thumbUrl && !origUrl) continue;

      const origTitle = aliasMap.get(page.title) || page.title;
      const matched = titleToCastles.get(origTitle) || titleToCastles.get(page.title) || [];
      const entry = { thumb: thumbUrl, original: origUrl };
      for (const c of matched) {
        memoryCache.set(c.id, entry);
        try {
          await window.CastleDB.setCachedImage(c.id, JSON.stringify(entry), CACHE_VERSION);
        } catch (_) {}
      }
    }
  }

  // pageimages で画像が無かった城のみ Wikimedia Commons 検索で補完
  async function fetchCommonsFallback(castle) {
    const apiUrl =
      'https://commons.wikimedia.org/w/api.php?action=query&format=json' +
      '&generator=search&gsrnamespace=6&gsrlimit=3' +
      '&gsrsearch=' +
      encodeURIComponent(`${castle.name} ${castle.prefecture}`) +
      '&prop=imageinfo&iiprop=url|mime&iiurlwidth=500';

    const json = await queryMediaWiki(apiUrl);
    const pages = Object.values((json && json.query && json.query.pages) || {});
    for (const p of pages) {
      const info = p.imageinfo && p.imageinfo[0];
      if (info && info.mime && info.mime.startsWith('image/') && !info.mime.includes('svg')) {
        return { thumb: info.thumburl || null, original: info.url || null };
      }
    }
    return null;
  }

  function parseCachedEntry(rawUrl) {
    if (!rawUrl) return null;
    if (rawUrl.startsWith('{')) {
      try {
        return JSON.parse(rawUrl);
      } catch (_) {
        return null;
      }
    }
    return { thumb: rawUrl, original: null };
  }

  // 全100城を一括プリフェッチ（50城×2回＝計2リクエスト）
  async function ensurePrefetched(castles) {
    if (prefetchPromise) return prefetchPromise;
    prefetchPromise = (async () => {
      const list = castles || window.CASTLES_DATA || [];
      const missing = [];

      for (const c of list) {
        if (memoryCache.has(c.id)) continue;
        try {
          const cached = await window.CastleDB.getCachedImage(c.id);
          if (
            cached &&
            cached.url &&
            cached.version === CACHE_VERSION &&
            Date.now() - cached.fetchedAt < CACHE_TTL
          ) {
            const parsed = parseCachedEntry(cached.url);
            if (parsed && (parsed.thumb || parsed.original)) {
              memoryCache.set(c.id, parsed);
              continue;
            }
          }
        } catch (_) {}
        missing.push(c);
      }

      for (let i = 0; i < missing.length; i += 50) {
        await fetchBatchPageImages(missing.slice(i, i + 50));
      }
    })();
    return prefetchPromise;
  }

  async function getCastleImageEntry(castle) {
    if (memoryCache.has(castle.id)) return memoryCache.get(castle.id);
    await ensurePrefetched(window.CASTLES_DATA);
    if (memoryCache.has(castle.id)) return memoryCache.get(castle.id);

    const entry = await fetchCommonsFallback(castle);
    if (entry && (entry.thumb || entry.original)) {
      memoryCache.set(castle.id, entry);
      try {
        await window.CastleDB.setCachedImage(castle.id, JSON.stringify(entry), CACHE_VERSION);
      } catch (_) {}
      return entry;
    }
    return null;
  }

  // 候補URLリスト生成（標準幅ステップ 330px / 500px へ正規化＋original救済）
  function buildCandidateUrls(entry) {
    if (!entry) return [];
    const list = [];
    const pushUnique = (u) => {
      if (u && !list.includes(u)) list.push(u);
    };
    if (entry.thumb) {
      // Wikimedia 標準許可幅 330px / 500px に対応
      const match = entry.thumb.match(/\/(\d+)px-/);
      if (match) {
        const w = Number(match[1]);
        const allowed = [250, 330, 500, 960, 1280];
        if (allowed.includes(w)) {
          pushUnique(entry.thumb);
          pushUnique(entry.thumb.replace(/\/\d+px-/, '/330px-'));
        } else {
          // 縦長画像等で非標準幅（例: 375px）が返った場合は標準幅 500px / 330px を優先試行
          pushUnique(entry.thumb.replace(/\/\d+px-/, '/500px-'));
          pushUnique(entry.thumb.replace(/\/\d+px-/, '/330px-'));
          pushUnique(entry.thumb);
        }
      } else {
        pushUnique(entry.thumb);
      }
    }
    if (entry.original) {
      pushUnique(entry.original);
    }
    return list;
  }

  // 候補URLを順番に試して<img>に安全に適用（スロットリングキュー経由）
  function loadIntoImgElement(imgEl, castle, entry) {
    const candidates = buildCandidateUrls(entry);
    if (candidates.length === 0) return;

    enqueueImageLoad(
      () =>
        new Promise((resolve) => {
          if (!imgEl || !document.contains(imgEl) || imgEl.dataset.userPhoto === '1') {
            return resolve();
          }

          let idx = 0;
          const tryNext = () => {
            if (idx >= candidates.length || imgEl.dataset.userPhoto === '1') {
              return resolve();
            }
            const url = candidates[idx++];
            const probe = new Image();
            probe.onload = () => {
              if (imgEl.dataset.userPhoto !== '1') {
                imgEl.src = url;
                imgEl.classList.add('loaded-photo');
              }
              resolve();
            };
            probe.onerror = () => {
              // 少し待ってから次の候補URLを試行
              setTimeout(tryNext, 250);
            };
            probe.src = url;
          };

          tryNext();
        })
    );
  }

  async function getCastleImageUrl(castle) {
    const entry = await getCastleImageEntry(castle);
    const urls = buildCandidateUrls(entry);
    return urls[0] || null;
  }

  function applyCastleHeroImage(imgEl, castle) {
    imgEl.dataset.userPhoto = '0';
    getCastleImageEntry(castle).then((entry) => {
      if (entry && document.contains(imgEl) && imgEl.dataset.userPhoto !== '1') {
        loadIntoImgElement(imgEl, castle, entry);
      }
    });
  }

  let observer = null;
  function observeImage(imgEl, castle) {
    imgEl.src = createFallbackSvg(castle);
    imgEl.dataset.castleId = String(castle.id);
    imgEl.dataset.userPhoto = '0';

    if (memoryCache.has(castle.id)) {
      loadIntoImgElement(imgEl, castle, memoryCache.get(castle.id));
      return;
    }

    if (!('IntersectionObserver' in window)) {
      getCastleImageEntry(castle).then((entry) => {
        if (entry) loadIntoImgElement(imgEl, castle, entry);
      });
      return;
    }

    if (!observer) {
      observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((item) => {
            if (!item.isIntersecting) return;
            const target = item.target;
            observer.unobserve(target);
            const id = Number(target.dataset.castleId);
            const c = window.CASTLES_DATA.find((x) => x.id === id);
            if (!c) return;
            getCastleImageEntry(c).then((entry) => {
              if (entry) loadIntoImgElement(target, c, entry);
            });
          });
        },
        { rootMargin: '200px' }
      );
    }
    observer.observe(imgEl);
  }

  return {
    createFallbackSvg,
    ensurePrefetched,
    getCastleImageUrl,
    applyCastleHeroImage,
    observeImage
  };
})();
