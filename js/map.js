/**
 * 日本100名城 インタラクティブ日本地図（SVGベース・オフライン完全対応）
 * 訪問ステータス色分け・地域フォーカスズーム・ルート経路描画に対応
 */
window.JapanCastleMap = (function () {
  // 日本本土の投影範囲（沖縄は左上インセット枠に配置）
  const MAIN_BOUNDS = { minLat: 30.8, maxLat: 45.8, minLng: 128.8, maxLng: 146.5 };
  const OKINAWA_BOUNDS = { minLat: 25.8, maxLat: 27.1, minLng: 127.4, maxLng: 128.5 };
  const VIEW_W = 860;
  const VIEW_H = 740;

  // 地域別ズームプリセット（viewBox）
  const REGION_VIEWS = {
    all: { label: '全国', vb: [0, 0, 860, 740] },
    '北海道': { label: '北海道', vb: [470, 0, 390, 290] },
    '東北': { label: '東北', vb: [440, 175, 290, 260] },
    '関東': { label: '関東', vb: [400, 345, 230, 195] },
    '甲信越': { label: '甲信越', vb: [330, 315, 230, 200] },
    '北陸': { label: '北陸', vb: [290, 300, 240, 200] },
    '東海': { label: '東海', vb: [305, 400, 225, 175] },
    '近畿': { label: '近畿', vb: [220, 415, 210, 175] },
    '中国': { label: '中国', vb: [100, 420, 220, 165] },
    '四国': { label: '四国', vb: [145, 480, 195, 155] },
    '九州': { label: '九州', vb: [15, 475, 215, 235] },
    '沖縄': { label: '沖縄', vb: [20, 20, 220, 200] }
  };

  function project(lat, lng) {
    if (lat < 29) {
      // 沖縄インセット (x: 45..205, y: 45..195)
      const x = 45 + ((lng - OKINAWA_BOUNDS.minLng) / (OKINAWA_BOUNDS.maxLng - OKINAWA_BOUNDS.minLng)) * 160;
      const y = 195 - ((lat - OKINAWA_BOUNDS.minLat) / (OKINAWA_BOUNDS.maxLat - OKINAWA_BOUNDS.minLat)) * 150;
      return { x, y, isOkinawa: true };
    }
    // 本土（メルカトル補正寄りの比率調整）
    const padX = 50;
    const padY = 30;
    const usableW = VIEW_W - padX * 2;
    const usableH = VIEW_H - padY * 2;
    const x = padX + ((lng - MAIN_BOUNDS.minLng) / (MAIN_BOUNDS.maxLng - MAIN_BOUNDS.minLng)) * usableW;
    const y = padY + (1 - (lat - MAIN_BOUNDS.minLat) / (MAIN_BOUNDS.maxLat - MAIN_BOUNDS.minLat)) * usableH;
    return { x, y, isOkinawa: false };
  }

  // 日本列島の主要ポリゴン（緯度経度座標から投影生成）
  const ISLAND_POLYGONS = [
    // 北海道
    [
      [45.5, 141.9], [44.3, 143.3], [43.9, 144.6], [44.3, 145.3], [43.3, 145.8],
      [43.0, 144.8], [42.0, 143.2], [42.6, 141.6], [42.2, 140.9], [41.7, 141.0],
      [41.4, 140.1], [42.2, 139.8], [43.3, 140.4], [43.2, 141.2], [44.2, 141.6]
    ],
    // 本州
    [
      [41.5, 140.9], [41.3, 141.4], [40.6, 141.5], [39.6, 142.0], [38.3, 141.5],
      [38.0, 140.9], [36.8, 140.8], [35.7, 140.8], [34.9, 139.9], [35.5, 139.8],
      [35.1, 139.6], [35.3, 139.1], [34.6, 138.9], [35.0, 138.4], [34.6, 138.2],
      [34.7, 137.4], [34.6, 137.0], [35.1, 136.8], [34.4, 136.9], [33.4, 135.8],
      [34.2, 135.1], [34.7, 135.4], [34.6, 134.9], [34.7, 134.1], [34.4, 133.2],
      [34.3, 132.4], [33.9, 132.1], [33.9, 130.9], [34.4, 131.0], [34.7, 131.7],
      [35.4, 132.7], [35.5, 133.9], [35.6, 134.9], [35.6, 135.9], [36.2, 136.1],
      [37.4, 137.3], [36.8, 137.0], [37.1, 138.2], [37.9, 139.0], [38.9, 139.8],
      [40.0, 139.9], [41.2, 140.3]
    ],
    // 四国
    [
      [34.3, 134.1], [34.2, 134.6], [33.8, 134.7], [33.2, 134.1], [33.5, 133.5],
      [32.7, 133.0], [33.0, 132.5], [33.4, 132.1], [33.9, 132.7], [34.1, 133.0],
      [34.0, 133.6]
    ],
    // 九州
    [
      [33.9, 130.9], [33.5, 131.7], [33.2, 131.9], [32.7, 131.8], [31.9, 131.5],
      [31.0, 130.7], [31.5, 130.6], [31.2, 130.2], [32.1, 130.1], [32.7, 130.5],
      [32.6, 129.8], [33.3, 129.5], [33.5, 130.1], [33.7, 130.4]
    ],
    // 沖縄本島（インセット内）
    [
      [26.87, 128.25], [26.68, 128.18], [26.42, 128.00], [26.32, 127.85],
      [26.15, 127.78], [26.08, 127.67], [26.25, 127.72], [26.52, 127.82],
      [26.67, 127.88], [26.71, 127.99], [26.83, 128.16]
    ]
  ];

  function polyToPath(coords) {
    return coords
      .map((pt, idx) => {
        const p = project(pt[0], pt[1]);
        return `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ') + ' Z';
  }

  let currentView = 'all';

  function render(container, { castles, states, routeStops, onSelectCastle }) {
    const vb = (REGION_VIEWS[currentView] || REGION_VIEWS.all).vb;

    // 城ルートインデックス辞書
    const routeCastleOrder = new Map();
    let orderNum = 0;
    const routePoints = [];
    (routeStops || []).forEach((stop) => {
      orderNum += 1;
      if (stop.castleId) {
        routeCastleOrder.set(stop.castleId, orderNum);
        const c = castles.find((x) => x.id === stop.castleId);
        if (c) routePoints.push({ ...project(c.lat, c.lng), orderNum, castle: c });
      } else if (stop.lat && stop.lng) {
        routePoints.push({ ...project(stop.lat, stop.lng), orderNum, stop });
      }
    });

    // ルート結線（本土同士・沖縄同士）
    let routeLinesSvg = '';
    for (let i = 0; i < routePoints.length - 1; i++) {
      const a = routePoints[i];
      const b = routePoints[i + 1];
      if (a.isOkinawa === b.isOkinawa) {
        routeLinesSvg += `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" class="map-route-line" />`;
      }
    }

    const islandsSvg = ISLAND_POLYGONS.map((poly) => `<path d="${polyToPath(poly)}" class="map-land" />`).join('');

    const pinScale = currentView === 'all' ? 1 : 0.62;
    const pinsSvg = castles
      .map((c) => {
        const p = project(c.lat, c.lng);
        const st = states[c.id] || {};
        const inRouteIdx = routeCastleOrder.get(c.id);
        let cls = 'map-pin-unvisited';
        if (st.visited) cls = 'map-pin-visited';
        else if (st.wantToVisit) cls = 'map-pin-want';
        if (inRouteIdx) cls += ' map-pin-inroute';

        const r = (inRouteIdx ? 8.5 : st.visited ? 6.5 : 5.2) * pinScale;
        const fontSize = (inRouteIdx ? 9.5 : 8) * pinScale;
        const showLabel = currentView !== 'all' || inRouteIdx;

        return `
          <g class="map-pin ${cls}" data-castle-id="${c.id}" transform="translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})" role="button" tabindex="0">
            <circle r="${r.toFixed(1)}" class="map-pin-dot" />
            ${inRouteIdx ? `<text y="${(fontSize * 0.35).toFixed(1)}" text-anchor="middle" font-size="${fontSize.toFixed(1)}" class="map-pin-order">${inRouteIdx}</text>` : ''}
            ${showLabel ? `<text x="${(r + 3).toFixed(1)}" y="${(3 * pinScale).toFixed(1)}" font-size="${(10 * pinScale).toFixed(1)}" class="map-pin-label">${c.name}</text>` : ''}
          </g>
        `;
      })
      .join('');

    const regionButtons = Object.entries(REGION_VIEWS)
      .map(
        ([key, val]) =>
          `<button class="map-zoom-btn ${currentView === key ? 'active' : ''}" data-view="${key}">${val.label}</button>`
      )
      .join('');

    container.innerHTML = `
      <div class="map-toolbar">
        <div class="map-zoom-group">${regionButtons}</div>
        <div class="map-legend">
          <span class="legend-item"><i class="dot visited"></i>訪問済み</span>
          <span class="legend-item"><i class="dot want"></i>行きたい</span>
          <span class="legend-item"><i class="dot unvisited"></i>未訪問</span>
          <span class="legend-item"><i class="dot route"></i>ルート選択中</span>
        </div>
      </div>
      <div class="map-stage">
        <svg viewBox="${vb.join(' ')}" class="japan-map-svg" aria-label="日本100名城マップ">
          <rect x="0" y="0" width="${VIEW_W}" height="${VIEW_H}" class="map-sea" />
          <!-- 沖縄インセット枠 -->
          <rect x="28" y="28" width="194" height="184" rx="10" class="map-inset-box" />
          <text x="42" y="48" class="map-inset-title">沖縄エリア</text>
          ${islandsSvg}
          ${routeLinesSvg}
          ${pinsSvg}
        </svg>
        <div id="map-tooltip" class="map-tooltip hidden"></div>
      </div>
    `;

    // ズームボタン
    container.querySelectorAll('.map-zoom-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentView = btn.dataset.view;
        render(container, { castles, states, routeStops, onSelectCastle });
      });
    });

    // ピンインタラクション
    const tooltip = container.querySelector('#map-tooltip');
    const stage = container.querySelector('.map-stage');
    container.querySelectorAll('.map-pin').forEach((pin) => {
      const castleId = Number(pin.dataset.castleId);
      const castle = castles.find((c) => c.id === castleId);
      if (!castle) return;

      pin.addEventListener('mouseenter', (ev) => {
        const st = states[castleId] || {};
        const statusText = st.visited ? '訪問済み' : st.wantToVisit ? '行きたい' : '未訪問';
        tooltip.innerHTML = `
          <div class="tt-head">No.${castle.id} ${castle.name}</div>
          <div class="tt-sub">${castle.prefecture} ・ ${statusText}${st.stamped ? ' ・ スタンプ済' : ''}</div>
          <div class="tt-hint">クリックして詳細を開く</div>
        `;
        tooltip.classList.remove('hidden');
        positionTooltip(ev, stage, tooltip);
      });
      pin.addEventListener('mousemove', (ev) => positionTooltip(ev, stage, tooltip));
      pin.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
      pin.addEventListener('click', () => onSelectCastle(castleId));
    });
  }

  function positionTooltip(ev, stage, tooltip) {
    const rect = stage.getBoundingClientRect();
    let left = ev.clientX - rect.left + 14;
    let top = ev.clientY - rect.top - 14;
    if (left + 210 > rect.width) left = ev.clientX - rect.left - 210;
    if (top < 8) top = 8;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  return { render };
})();
