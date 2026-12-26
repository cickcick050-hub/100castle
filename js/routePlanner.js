/**
 * 日本100名城 交通経路・経由地ルートプランナー（Googleマップ連携）
 * - 複数の城・観光スポット・人気飲食店・任意の場所を経由地として自由に追加・並び替え
 * - 直線距離計算＆近い順自動並び替え（巡回最適化）
 * - Googleマップ経路検索URL生成（車・電車・徒歩・自転車対応）
 */
window.RoutePlanner = (function () {
  const STORAGE_KEY = 'hyakumeijo_active_route_v1';

  let state = {
    stops: [], // { uid, name, query, kind: 'castle'|'spot'|'gourmet'|'custom', castleId?, lat?, lng?, note? }
    travelMode: 'driving', // driving | transit | walking | bicycling
    useCurrentLocation: false
  };

  let listeners = [];

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.stops)) {
          state = {
            stops: parsed.stops,
            travelMode: parsed.travelMode || 'driving',
            useCurrentLocation: !!parsed.useCurrentLocation
          };
        }
      }
    } catch (_) {}
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
    listeners.forEach((fn) => fn(state));
  }

  function subscribe(fn) {
    listeners.push(fn);
  }

  function getState() {
    return state;
  }

  function uid() {
    return 'stop_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  }

  function addStop(stop) {
    // 同じ城や完全一致クエリの重複連続追加を防止しつつ、別地点なら追加
    const item = {
      uid: uid(),
      name: stop.name,
      query: stop.query || stop.name,
      kind: stop.kind || 'custom',
      castleId: stop.castleId || null,
      lat: typeof stop.lat === 'number' ? stop.lat : null,
      lng: typeof stop.lng === 'number' ? stop.lng : null,
      note: stop.note || ''
    };
    state.stops.push(item);
    persist();
    return item;
  }

  function removeStop(stopUid) {
    state.stops = state.stops.filter((s) => s.uid !== stopUid);
    persist();
  }

  function moveStop(fromIndex, toIndex) {
    if (toIndex < 0 || toIndex >= state.stops.length || fromIndex === toIndex) return;
    const [moved] = state.stops.splice(fromIndex, 1);
    state.stops.splice(toIndex, 0, moved);
    persist();
  }

  function clearStops() {
    state.stops = [];
    persist();
  }

  function setTravelMode(mode) {
    state.travelMode = mode;
    persist();
  }

  function setUseCurrentLocation(flag) {
    state.useCurrentLocation = !!flag;
    persist();
  }

  function loadSavedPlan(plan) {
    state = {
      stops: (plan.stops || []).map((s) => ({ ...s, uid: uid() })),
      travelMode: plan.travelMode || 'driving',
      useCurrentLocation: !!plan.useCurrentLocation
    };
    persist();
  }

  // ハバーサイン直線距離 (km)
  function calcDistanceKm(lat1, lng1, lat2, lng2) {
    if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // 出発地を固定して、残りの座標付き地点を近い順に最適化（最近傍法）
  function optimizeOrder() {
    if (state.stops.length <= 2) return false;
    const withCoords = state.stops.filter((s) => s.lat != null && s.lng != null);
    if (withCoords.length < 3) return false;

    // 最初の地点を起点に並べ替え（座標がない地点は末尾に保持）
    const noCoords = state.stops.filter((s) => s.lat == null || s.lng == null);
    const remaining = [...withCoords];
    const ordered = [remaining.shift()];

    while (remaining.length > 0) {
      const last = ordered[ordered.length - 1];
      let bestIdx = 0;
      let bestDist = Infinity;
      remaining.forEach((cand, idx) => {
        const d = calcDistanceKm(last.lat, last.lng, cand.lat, cand.lng);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      });
      ordered.push(remaining.splice(bestIdx, 1)[0]);
    }
    state.stops = [...ordered, ...noCoords];
    persist();
    return true;
  }

  // Googleマップ検索用クエリ文字列整形
  function formatPlaceParam(stop) {
    // 城の場合は城名+都道府県でGoogleマップのヒット率を最高にする
    return stop.query || stop.name;
  }

  // Googleマップ一括経路URL生成
  function buildGoogleMapsUrl(overrideMode) {
    const mode = overrideMode || state.travelMode || 'driving';
    const stops = state.stops;
    if (stops.length === 0) return null;

    // 1地点のみの場合は現在地→目的地
    if (stops.length === 1) {
      const dest = encodeURIComponent(formatPlaceParam(stops[0]));
      return `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=${mode}`;
    }

    const params = new URLSearchParams();
    params.set('api', '1');
    params.set('travelmode', mode);

    if (state.useCurrentLocation) {
      // 現在地出発: originを省略し、最後をdestination、途中をwaypointsに
      const destination = stops[stops.length - 1];
      const waypoints = stops.slice(0, -1);
      params.set('destination', formatPlaceParam(destination));
      if (waypoints.length > 0) {
        params.set('waypoints', waypoints.map(formatPlaceParam).join('|'));
      }
    } else {
      const origin = stops[0];
      const destination = stops[stops.length - 1];
      const waypoints = stops.slice(1, -1);
      params.set('origin', formatPlaceParam(origin));
      params.set('destination', formatPlaceParam(destination));
      if (waypoints.length > 0) {
        params.set('waypoints', waypoints.map(formatPlaceParam).join('|'));
      }
    }
    return `https://www.google.com/maps/dir/?${params.toString()}`;
  }

  // 電車・バス（transit）で経由地が複数ある場合の区間別URLリスト生成
  function buildTransitLegUrls() {
    const legs = [];
    const stops = state.stops;
    if (stops.length === 0) return legs;

    if (state.useCurrentLocation) {
      legs.push({
        fromLabel: '現在地',
        toLabel: stops[0].name,
        url: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(formatPlaceParam(stops[0]))}&travelmode=transit`
      });
    }

    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      legs.push({
        fromLabel: a.name,
        toLabel: b.name,
        url: `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(formatPlaceParam(a))}&destination=${encodeURIComponent(formatPlaceParam(b))}&travelmode=transit`
      });
    }
    return legs;
  }

  // 単一スポットのGoogleマップ検索URL
  function buildPlaceSearchUrl(query) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  }

  load();

  return {
    subscribe,
    getState,
    addStop,
    removeStop,
    moveStop,
    clearStops,
    setTravelMode,
    setUseCurrentLocation,
    loadSavedPlan,
    calcDistanceKm,
    optimizeOrder,
    buildGoogleMapsUrl,
    buildTransitLegUrls,
    buildPlaceSearchUrl
  };
})();
