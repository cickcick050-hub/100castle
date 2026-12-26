/**
 * 日本100名城 城写真自動取得＆キャッシュ（Wikipedia / Wikimedia Commons 一括取得 + 和モダンSVGフォールバック）
 * - MediaWiki API の 50件一括バッチ取得でレート制限を回避しつつ全100城の実写真を高速取得
 * - URLの幅書き換えを行わず Wikimedia CDN が返した正規サムネイルURLをそのまま使用
 */
window.WikiImages = (function () {
  const memoryCache = new Map();
  const CACHE_TTL = 1000 * 60 * 60 * 24 * 30; // 30日キャッシュ
  const CACHE_VERSION = 2;
  let prefetchPromise = null;

  // 城郭タイプに応じた和モダンSVGプレースホルダー生成（読み込み中・オフライン用）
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

  // MediaWiki Action API で最大50件の城写真を1リクエストで一括取得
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
      'https://ja.wikipedia.org/w/api.php?action=query&format=json&origin=*' +
      '&prop=pageimages&piprop=thumbnail&pithumbsize=500&redirects=1' +
      '&titles=' +
      encodeURIComponent(titles.join('|'));

    try {
      const res = await fetch(apiUrl, { mode: 'cors' });
      if (!res.ok) return;
      const json = await res.json();
      const query = json.query || {};

      // normalized / redirects マッピングを構築して元のタイトルと照合
      const aliasMap = new Map();
      (query.normalized || []).forEach((n) => aliasMap.set(n.to, n.from));
      (query.redirects || []).forEach((r) => {
        const orig = aliasMap.get(r.from) || r.from;
        aliasMap.set(r.to, orig);
      });

      const pages = Object.values(query.pages || {});
      for (const page of pages) {
        const thumbUrl = page.thumbnail && page.thumbnail.source;
        if (!thumbUrl) continue;
        const origTitle = aliasMap.get(page.title) || page.title;
        const matched = titleToCastles.get(origTitle) || titleToCastles.get(page.title) || [];
        for (const c of matched) {
          memoryCache.set(c.id, thumbUrl);
          try {
            await window.CastleDB.setCachedImage(c.id, thumbUrl, CACHE_VERSION);
          } catch (_) {}
        }
      }
    } catch (_) {
      // オフライン時は無視
    }
  }

  // 個別フォールバック（pageimages で取れなかった城向け：REST API → Wikimedia Commons検索）
  async function fetchSingleFallback(castle) {
    const title = castle.wikiTitle || castle.name;
    // 1. Wikipedia REST Summary API（返却URLをそのまま使用・サイズ改変なし）
    try {
      const restUrl = `https://ja.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
      const res = await fetch(restUrl, { mode: 'cors' });
      if (res.ok) {
        const json = await res.json();
        const url = (json.thumbnail && json.thumbnail.source) || (json.originalimage && json.originalimage.source);
        if (url) return url;
      }
    } catch (_) {}

    // 2. Wikimedia Commons ファイル検索
    try {
      const commonsUrl =
        'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*' +
        '&generator=search&gsrnamespace=6&gsrlimit=3' +
        '&gsrsearch=' +
        encodeURIComponent(`${castle.name} ${castle.prefecture}`) +
        '&prop=imageinfo&iiprop=url|mime&iiurlwidth=500';
      const res = await fetch(commonsUrl, { mode: 'cors' });
      if (res.ok) {
        const json = await res.json();
        const pages = Object.values((json.query && json.query.pages) || {});
        for (const p of pages) {
          const info = p.imageinfo && p.imageinfo[0];
          if (info && info.mime && info.mime.startsWith('image/') && !info.mime.includes('svg')) {
            const url = info.thumburl || info.url;
            if (url) return url;
          }
        }
      }
    } catch (_) {}

    return null;
  }

  // 全100城のキャッシュ読み込み＆未取得分を2リクエストで一括プリフェッチ
  async function ensurePrefetched(castles) {
    if (prefetchPromise) return prefetchPromise;
    prefetchPromise = (async () => {
      const list = castles || window.CASTLES_DATA || [];
      const missing = [];

      // 1. IndexedDB キャッシュ読み込み（v2のみ有効）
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
            memoryCache.set(c.id, cached.url);
            continue;
          }
        } catch (_) {}
        missing.push(c);
      }

      // 2. 50件ずつバッチ取得（100城でもわずか2リクエスト！）
      for (let i = 0; i < missing.length; i += 50) {
        const chunk = missing.slice(i, i + 50);
        await fetchBatchPageImages(chunk);
      }
    })();
    return prefetchPromise;
  }

  async function getCastleImageUrl(castle) {
    if (memoryCache.has(castle.id)) {
      return memoryCache.get(castle.id);
    }
    await ensurePrefetched(window.CASTLES_DATA);
    if (memoryCache.has(castle.id)) {
      return memoryCache.get(castle.id);
    }

    // バッチで画像が無かった城のみ個別フォールバック
    const fallbackUrl = await fetchSingleFallback(castle);
    if (fallbackUrl) {
      memoryCache.set(castle.id, fallbackUrl);
      try {
        await window.CastleDB.setCachedImage(castle.id, fallbackUrl, CACHE_VERSION);
      } catch (_) {}
      return fallbackUrl;
    }
    return null;
  }

  function applyRealImage(imgEl, url) {
    if (!url || !imgEl) return;
    imgEl.referrerPolicy = 'no-referrer';
    const loader = new Image();
    loader.referrerPolicy = 'no-referrer';
    loader.onload = () => {
      // まだ同じ城の要素かつユーザー写真で上書きされていない場合のみ反映
      if (imgEl.dataset.userPhoto === '1') return;
      imgEl.src = url;
      imgEl.classList.add('loaded-photo');
    };
    loader.src = url;
  }

  // 画像要素に実写真を適用
  let observer = null;
  function observeImage(imgEl, castle) {
    imgEl.src = createFallbackSvg(castle);
    imgEl.dataset.castleId = String(castle.id);
    imgEl.dataset.userPhoto = '0';

    if (memoryCache.has(castle.id)) {
      applyRealImage(imgEl, memoryCache.get(castle.id));
      return;
    }

    const loadNow = () => {
      getCastleImageUrl(castle).then((url) => {
        if (url) applyRealImage(imgEl, url);
      });
    };

    if (!('IntersectionObserver' in window)) {
      loadNow();
      return;
    }

    if (!observer) {
      observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const target = entry.target;
            observer.unobserve(target);
            const id = Number(target.dataset.castleId);
            const c = window.CASTLES_DATA.find((x) => x.id === id);
            if (!c) return;
            getCastleImageUrl(c).then((url) => {
              if (url) applyRealImage(target, url);
            });
          });
        },
        { rootMargin: '300px' }
      );
    }
    observer.observe(imgEl);
  }

  return {
    createFallbackSvg,
    ensurePrefetched,
    getCastleImageUrl,
    observeImage
  };
})();
