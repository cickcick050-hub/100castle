/**
 * 日本百名城 巡城録 — メインアプリケーション
 */
(function () {
  const REGIONS = ['すべて', '北海道', '東北', '関東', '甲信越', '北陸', '東海', '近畿', '中国', '四国', '九州', '沖縄'];
  const TENSHU_12_IDS = new Set([4, 29, 36, 43, 50, 59, 64, 68, 78, 81, 83, 84]);
  const KOKUHOU_5_IDS = new Set([29, 43, 50, 59, 64]);

  const appState = {
    castles: [],
    castleStates: {}, // castleId -> { visited, wantToVisit, stamped }
    visits: [],
    photos: [],
    savedRoutes: [],
    activeTab: 'explore',
    journalSubtab: 'timeline',
    viewMode: 'grid', // 'grid' | 'stamp'
    filters: {
      search: '',
      region: 'すべて',
      status: 'all',
      feature: 'all',
      sort: 'id-asc'
    },
    activeModalCastleId: null,
    activeModalTab: 'overview',
    modalHeroPreferWiki: false,
    editingVisitId: null,
    pendingUploadPhotos: [] // 編集中フォームの一時写真
  };

  // ==========================================================
  // 初期化
  // ==========================================================
  async function init() {
    const hotelsMap = window.CASTLE_HOTELS || {};
    appState.castles = (window.CASTLES_DATA || [])
      .map((c) => ({ ...c, hotels: hotelsMap[c.id] || [] }))
      .sort((a, b) => a.id - b.id);
    try {
      await reloadDB();
    } catch (err) {
      console.error('DB load fallback:', err);
    }
    buildRegionChips();
    buildCastleStopSelect();
    bindGlobalEvents();
    window.RoutePlanner.subscribe(() => {
      updateRouteBadgesAndBar();
      if (appState.activeTab === 'route') renderRoutePlanner();
      if (appState.activeTab === 'map') renderMap();
      if (appState.activeTab === 'explore') renderCastleList();
      if (appState.activeModalCastleId) updateModalRouteSection();
    });
    if (window.GDriveSync) {
      window.GDriveSync.subscribe(renderDriveStatusUI);
      renderDriveStatusUI(window.GDriveSync.getStatus());
    }
    updateHeaderStats();
    updateRouteBadgesAndBar();
    renderCastleList();
    // バックグラウンドで全100城のWikipedia実写真URLを一括プリフェッチ
    window.WikiImages.ensurePrefetched(appState.castles);
  }

  async function onDriveDataMerged() {
    await reloadDB();
    updateHeaderStats();
    renderCastleList();
    if (appState.activeTab === 'map') renderMap();
    if (appState.activeTab === 'journal') renderJournal();
    if (appState.activeTab === 'route') renderSavedRoutes();
    if (appState.activeModalCastleId) renderCastleModal();
  }

  function triggerAutoSync() {
    if (window.GDriveSync) {
      window.GDriveSync.scheduleAutoSync(onDriveDataMerged);
    }
  }

  async function reloadDB() {
    const [states, visits, photos, routes] = await Promise.all([
      window.CastleDB.getAllStates(),
      window.CastleDB.getAllVisits(),
      window.CastleDB.getAllPhotos(),
      window.CastleDB.getSavedRoutes()
    ]);
    appState.castleStates = states;
    appState.visits = visits;
    appState.photos = photos;
    appState.savedRoutes = routes;
  }

  function getCastleState(castleId) {
    return appState.castleStates[castleId] || { castleId, visited: false, wantToVisit: false, stamped: false, coverPhotoId: null };
  }

  // 城の表紙に使う自分の写真を取得（明示指定された coverPhotoId 優先、なければ最新の自分の写真）
  function getCoverUserPhoto(castleId) {
    const castlePhotos = appState.photos.filter((p) => p.castleId === castleId);
    if (castlePhotos.length === 0) return null;
    const st = getCastleState(castleId);
    if (st.coverPhotoId) {
      const explicit = castlePhotos.find((p) => p.id === st.coverPhotoId);
      if (explicit) return explicit;
    }
    return castlePhotos[0];
  }

  function showToast(message) {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ==========================================================
  // グローバルイベント紐付け
  // ==========================================================
  function bindGlobalEvents() {
    // ブランドクリックでホーム
    document.getElementById('brand-home').addEventListener('click', () => switchTab('explore'));

    // ナビゲーションタブ
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 検索・フィルタ
    const searchInput = document.getElementById('search-input');
    const searchClear = document.getElementById('search-clear');
    searchInput.addEventListener('input', (e) => {
      appState.filters.search = e.target.value.trim();
      searchClear.classList.toggle('hidden', !appState.filters.search);
      renderCastleList();
    });
    searchClear.addEventListener('click', () => {
      searchInput.value = '';
      appState.filters.search = '';
      searchClear.classList.add('hidden');
      renderCastleList();
    });

    document.getElementById('status-filter').addEventListener('change', (e) => {
      appState.filters.status = e.target.value;
      renderCastleList();
    });
    document.getElementById('feature-filter').addEventListener('change', (e) => {
      appState.filters.feature = e.target.value;
      renderCastleList();
    });
    document.getElementById('sort-select').addEventListener('change', (e) => {
      appState.filters.sort = e.target.value;
      renderCastleList();
    });

    // 表示切替（カード / 印帳）
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        appState.viewMode = btn.dataset.viewmode;
        renderCastleList();
      });
    });

    // 訪問記録サブタブ
    document.querySelectorAll('.subtab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.subtab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        appState.journalSubtab = btn.dataset.jsub;
        renderJournalContent();
      });
    });

    // ルートプランナーUIイベント
    document.querySelectorAll('.travel-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.RoutePlanner.setTravelMode(btn.dataset.mode);
      });
    });

    document.getElementById('chk-use-current-loc').addEventListener('change', (e) => {
      window.RoutePlanner.setUseCurrentLocation(e.target.checked);
    });

    document.querySelectorAll('.mini-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.mini-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const type = btn.dataset.addtype;
        document.getElementById('add-stop-custom').classList.toggle('hidden', type !== 'custom');
        document.getElementById('add-stop-castle').classList.toggle('hidden', type !== 'castle');
      });
    });

    document.getElementById('btn-add-custom-stop').addEventListener('click', addCustomStopFromInput);
    document.getElementById('custom-stop-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addCustomStopFromInput();
    });

    document.getElementById('castle-stop-select').addEventListener('change', renderCastleStopNearbyChips);
    document.getElementById('btn-add-castle-stop').addEventListener('click', () => {
      const sel = document.getElementById('castle-stop-select');
      const id = Number(sel.value);
      const castle = appState.castles.find((c) => c.id === id);
      if (!castle) return;
      addCastleToRoute(castle);
    });

    document.getElementById('btn-route-optimize').addEventListener('click', () => {
      const ok = window.RoutePlanner.optimizeOrder();
      if (ok) showToast('出発地を起点に近い順に並び替えました');
      else showToast('座標付きの城・スポットが3か所以上あると自動並替できます');
    });

    document.getElementById('btn-route-clear').addEventListener('click', () => {
      if (window.RoutePlanner.getState().stops.length === 0) return;
      if (confirm('現在の経由地リストをすべてクリアしますか？')) {
        window.RoutePlanner.clearStops();
        showToast('経由地をクリアしました');
      }
    });

    document.getElementById('btn-save-route').addEventListener('click', async () => {
      const nameInput = document.getElementById('save-route-name');
      const name = nameInput.value.trim();
      const rState = window.RoutePlanner.getState();
      if (rState.stops.length === 0) {
        showToast('保存する経由地を1件以上追加してください');
        return;
      }
      const planName = name || `${rState.stops[0].name} ほか${rState.stops.length}か所`;
      await window.CastleDB.saveRoute({
        name: planName,
        travelMode: rState.travelMode,
        useCurrentLocation: rState.useCurrentLocation,
        stops: rState.stops
      });
      nameInput.value = '';
      appState.savedRoutes = await window.CastleDB.getSavedRoutes();
      renderSavedRoutes();
      triggerAutoSync();
      showToast(`旅プラン「${planName}」を保存しました`);
    });

    document.getElementById('frb-open-planner').addEventListener('click', () => switchTab('route'));

    // モーダル閉じる
    document.getElementById('castle-modal-close').addEventListener('click', closeCastleModal);
    document.getElementById('castle-modal').addEventListener('click', (e) => {
      if (e.target.id === 'castle-modal') closeCastleModal();
    });

    document.getElementById('lightbox-close').addEventListener('click', closeLightbox);
    document.getElementById('lightbox-modal').addEventListener('click', (e) => {
      if (e.target.id === 'lightbox-modal') closeLightbox();
    });

    // Google Drive 同期モーダル
    document.getElementById('btn-drive-open').addEventListener('click', () => {
      openDriveModal();
    });
    document.getElementById('drive-modal-close').addEventListener('click', () => {
      document.getElementById('drive-modal').classList.add('hidden');
    });
    document.getElementById('drive-modal').addEventListener('click', (e) => {
      if (e.target.id === 'drive-modal') document.getElementById('drive-modal').classList.add('hidden');
    });
    document.getElementById('btn-save-client-id').addEventListener('click', () => {
      const val = document.getElementById('drive-client-id-input').value.trim();
      window.GDriveSync.setCustomClientId(val);
      showToast(val ? 'GoogleクライアントIDを保存しました' : 'カスタムクライアントIDをクリアしました');
    });

    // バックアップモーダル
    document.getElementById('btn-backup-open').addEventListener('click', () => {
      document.getElementById('backup-modal').classList.remove('hidden');
    });
    document.getElementById('backup-modal-close').addEventListener('click', () => {
      document.getElementById('backup-modal').classList.add('hidden');
    });
    document.getElementById('backup-modal').addEventListener('click', (e) => {
      if (e.target.id === 'backup-modal') document.getElementById('backup-modal').classList.add('hidden');
    });

    document.getElementById('btn-export-full').addEventListener('click', () => exportData(true));
    document.getElementById('btn-export-lite').addEventListener('click', () => exportData(false));
    document.getElementById('import-file-input').addEventListener('change', importData);

    // ESCキーでモーダルを閉じる
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!document.getElementById('lightbox-modal').classList.contains('hidden')) {
          closeLightbox();
        } else if (!document.getElementById('castle-modal').classList.contains('hidden')) {
          closeCastleModal();
        } else if (!document.getElementById('drive-modal').classList.contains('hidden')) {
          document.getElementById('drive-modal').classList.add('hidden');
        } else if (!document.getElementById('backup-modal').classList.contains('hidden')) {
          document.getElementById('backup-modal').classList.add('hidden');
        }
      }
    });
  }

  function addCustomStopFromInput() {
    const input = document.getElementById('custom-stop-input');
    const kind = document.getElementById('custom-stop-kind').value;
    const val = input.value.trim();
    if (!val) return;
    window.RoutePlanner.addStop({ name: val, query: val, kind });
    input.value = '';
    showToast(`「${val}」を経由地に追加しました`);
  }

  function addCastleToRoute(castle) {
    window.RoutePlanner.addStop({
      name: castle.name,
      query: `${castle.name} ${castle.prefecture}`,
      kind: 'castle',
      castleId: castle.id,
      lat: castle.lat,
      lng: castle.lng
    });
    showToast(`「${castle.name}」をルートに追加しました`);
  }

  function switchTab(tabName) {
    appState.activeTab = tabName;
    document.querySelectorAll('.nav-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === tabName);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${tabName}`);
    });
    if (tabName === 'map') renderMap();
    if (tabName === 'journal') renderJournal();
    if (tabName === 'route') renderRoutePlanner();
    updateRouteBadgesAndBar();
  }

  function buildRegionChips() {
    const container = document.getElementById('region-chips');
    container.innerHTML = REGIONS.map(
      (r) => `<button class="chip ${r === appState.filters.region ? 'active' : ''}" data-region="${r}">${r}</button>`
    ).join('');
    container.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.filters.region = btn.dataset.region;
        container.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderCastleList();
      });
    });
  }

  function buildCastleStopSelect() {
    const sel = document.getElementById('castle-stop-select');
    sel.innerHTML = appState.castles
      .map((c) => `<option value="${c.id}">No.${c.id} ${escapeHtml(c.name)}（${escapeHtml(c.prefecture)}）</option>`)
      .join('');
    renderCastleStopNearbyChips();
  }

  function renderCastleStopNearbyChips() {
    const sel = document.getElementById('castle-stop-select');
    const chipsWrap = document.getElementById('castle-stop-nearby-chips');
    if (!sel || !chipsWrap) return;
    const castle = appState.castles.find((c) => c.id === Number(sel.value));
    if (!castle) {
      chipsWrap.innerHTML = '';
      return;
    }
    chipsWrap.innerHTML = `
      <span class="nearby-quick-label">周辺も一緒に追加：</span>
      ${castle.spots
        .map(
          (s, i) =>
            `<button type="button" class="nearby-quick-chip spot" data-qspot="${i}">＋⛩️ ${escapeHtml(s.name)}</button>`
        )
        .join('')}
      ${castle.gourmet
        .map(
          (g, i) =>
            `<button type="button" class="nearby-quick-chip gourmet" data-qgourmet="${i}">＋🍽️ ${escapeHtml(g.name)}</button>`
        )
        .join('')}
      ${(castle.hotels || [])
        .map(
          (h, i) =>
            `<button type="button" class="nearby-quick-chip hotel" data-qhotel="${i}">＋🏨 ${escapeHtml(h.name)}</button>`
        )
        .join('')}
    `;
    chipsWrap.querySelectorAll('[data-qspot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = castle.spots[Number(btn.dataset.qspot)];
        window.RoutePlanner.addStop({ name: s.name, query: s.query, kind: 'spot' });
        showToast(`観光スポット「${s.name}」を経由地に追加しました`);
      });
    });
    chipsWrap.querySelectorAll('[data-qgourmet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = castle.gourmet[Number(btn.dataset.qgourmet)];
        window.RoutePlanner.addStop({ name: g.name, query: g.query, kind: 'gourmet' });
        showToast(`飲食店「${g.name}」を経由地に追加しました`);
      });
    });
    chipsWrap.querySelectorAll('[data-qhotel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const h = (castle.hotels || [])[Number(btn.dataset.qhotel)];
        if (!h) return;
        window.RoutePlanner.addStop({ name: h.name, query: h.query, kind: 'hotel' });
        showToast(`宿泊施設「${h.name}」を経由地に追加しました`);
      });
    });
  }

  function updateHeaderStats() {
    let visited = 0;
    let stamped = 0;
    appState.castles.forEach((c) => {
      const st = getCastleState(c.id);
      if (st.visited) visited++;
      if (st.stamped) stamped++;
    });
    document.getElementById('header-visited-count').textContent = String(visited);
    document.getElementById('header-stamp-count').textContent = String(stamped);
  }

  // ==========================================================
  // 1. 城一覧（検索・フィルタ・カード／スタンプ帳表示）
  // ==========================================================
  function getFilteredCastles() {
    const { search, region, status, feature, sort } = appState.filters;
    const q = search.toLowerCase();

    let list = appState.castles.filter((c) => {
      if (region !== 'すべて' && c.region !== region) return false;
      const st = getCastleState(c.id);
      if (status === 'visited' && !st.visited) return false;
      if (status === 'unvisited' && st.visited) return false;
      if (status === 'want' && !st.wantToVisit) return false;
      if (status === 'stamped' && !st.stamped) return false;

      if (feature === 'tenshu12' && !TENSHU_12_IDS.has(c.id)) return false;
      if (feature === 'kokuhou5' && !KOKUHOU_5_IDS.has(c.id)) return false;
      if (feature === 'yamajiro' && !(c.type.includes('山城') && !c.type.includes('平山'))) return false;
      if (feature === 'umijiro' && !(c.type.includes('海城') || c.type.includes('水城'))) return false;
      if (feature === 'gusuku' && !(c.type.includes('グスク') || c.type.includes('古代') || c.type.includes('環濠') || c.type.includes('チャシ'))) return false;

      if (q) {
        const hay = [
          String(c.id),
          c.name,
          c.kana,
          c.alias,
          c.prefecture,
          c.region,
          c.type,
          c.lords.join(' '),
          c.anecdote,
          c.highlights.join(' '),
          c.spots.map((s) => `${s.name} ${s.desc}`).join(' '),
          c.gourmet.map((g) => `${g.name} ${g.desc}`).join(' '),
          (c.hotels || []).map((h) => `${h.name} ${h.desc}`).join(' ')
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sort === 'id-desc') list.sort((a, b) => b.id - a.id);
    else if (sort === 'visited-first') {
      list.sort((a, b) => Number(getCastleState(b.id).visited) - Number(getCastleState(a.id).visited) || a.id - b.id);
    } else if (sort === 'want-first') {
      list.sort((a, b) => Number(getCastleState(b.id).wantToVisit) - Number(getCastleState(a.id).wantToVisit) || a.id - b.id);
    } else {
      list.sort((a, b) => a.id - b.id);
    }
    return list;
  }

  function renderCastleList() {
    const container = document.getElementById('castle-list-container');
    const list = getFilteredCastles();
    document.getElementById('result-count').textContent = `${list.length}城を表示中`;

    if (list.length === 0) {
      container.className = '';
      container.innerHTML = `<div class="empty-state"><p>条件に一致する城が見つかりませんでした。検索条件を緩めてお試しください。</p></div>`;
      return;
    }

    if (appState.viewMode === 'stamp') {
      container.className = 'stamp-grid';
      container.innerHTML = list
        .map((c) => {
          const st = getCastleState(c.id);
          const cls = st.stamped ? 'stamped' : st.visited ? 'visited-only' : '';
          const mark = st.stamped ? '押印済' : st.visited ? '登城済' : `No.${c.id}`;
          return `
            <div class="stamp-cell ${cls}" data-castle-id="${c.id}">
              <div class="stamp-num">第${c.id}番</div>
              <div class="stamp-circle">${mark}</div>
              <div class="stamp-name">${escapeHtml(c.name)}</div>
              <div class="stamp-pref">${escapeHtml(c.prefecture)}</div>
            </div>
          `;
        })
        .join('');

      container.querySelectorAll('.stamp-cell').forEach((cell) => {
        cell.addEventListener('click', () => openCastleModal(Number(cell.dataset.castleId)));
      });
      return;
    }

    // カードグリッド表示
    const routeCastleIds = new Set(window.RoutePlanner.getState().stops.map((s) => s.castleId).filter(Boolean));
    container.className = 'castle-grid';
    container.innerHTML = list
      .map((c) => {
        const st = getCastleState(c.id);
        const castleVisits = appState.visits.filter((v) => v.castleId === c.id);
        const latestVisit = castleVisits[0];
        const inRoute = routeCastleIds.has(c.id);
        const userCover = getCoverUserPhoto(c.id);

        return `
          <article class="castle-card ${st.visited ? 'is-visited' : ''}" data-castle-id="${c.id}">
            <div class="card-thumb-wrap">
              <img class="card-thumb" alt="${escapeHtml(c.name)}" />
              <span class="card-no-badge">No.${c.id}</span>
              ${userCover ? '<span class="card-myphoto-badge">📷 自分の写真</span>' : ''}
              <div class="card-status-badges">
                ${st.visited ? '<span class="status-tag visited">訪問済</span>' : ''}
                ${st.stamped ? '<span class="status-tag stamp">印</span>' : ''}
                ${!st.visited && st.wantToVisit ? '<span class="status-tag want">行きたい</span>' : ''}
              </div>
            </div>
            <div class="card-body">
              <div class="card-title-row">
                <h3 class="card-title">${escapeHtml(c.name)}</h3>
                <span class="card-pref">${escapeHtml(c.prefecture)}</span>
              </div>
              <div class="card-meta">${escapeHtml(c.type)} ・ 築城 ${escapeHtml(c.builtYear)}</div>
              <div class="card-lords"><strong>城主：</strong>${escapeHtml(c.lords.slice(0, 3).join('、'))}</div>
              <p class="card-highlight">${escapeHtml(c.highlights[0] || '')}</p>
              <div class="card-footer">
                <span class="card-visit-info">
                  ${latestVisit ? `📅 ${escapeHtml(latestVisit.visitDate)} (${castleVisits.length}回)` : st.visited ? '✓ 訪問済み' : ''}
                </span>
                <div class="card-quick-actions">
                  <button class="mini-action-btn ${inRoute ? 'active-route' : ''}" data-quick-route="${c.id}">
                    ${inRoute ? '✓ ルート済' : '＋ ルート'}
                  </button>
                </div>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    // 画像の遅延ロード＆イベント設定
    container.querySelectorAll('.castle-card').forEach((card) => {
      const id = Number(card.dataset.castleId);
      const castle = appState.castles.find((x) => x.id === id);
      const img = card.querySelector('.card-thumb');

      // ユーザー撮影写真があれば表紙として優先表示、なければWikipedia実写真
      const userPhoto = getCoverUserPhoto(id);
      if (userPhoto) {
        img.dataset.userPhoto = '1';
        img.src = userPhoto.dataUrl;
      } else if (castle) {
        window.WikiImages.observeImage(img, castle);
      }

      card.addEventListener('click', (e) => {
        const routeBtn = e.target.closest('[data-quick-route]');
        if (routeBtn) {
          e.stopPropagation();
          if (castle) addCastleToRoute(castle);
          return;
        }
        openCastleModal(id);
      });
    });
  }

  // ==========================================================
  // 2. 日本地図ビュー
  // ==========================================================
  function renderMap() {
    const container = document.getElementById('japan-map-container');
    window.JapanCastleMap.render(container, {
      castles: appState.castles,
      states: appState.castleStates,
      routeStops: window.RoutePlanner.getState().stops,
      onSelectCastle: (id) => openCastleModal(id)
    });
  }

  // ==========================================================
  // 3. 訪問記録・制覇ダッシュボードビュー
  // ==========================================================
  function renderJournal() {
    const dash = document.getElementById('journal-dashboard');
    let visitedCount = 0;
    let stampedCount = 0;
    let wantCount = 0;

    const regionTotals = {};
    const regionVisited = {};
    REGIONS.slice(1).forEach((r) => {
      regionTotals[r] = 0;
      regionVisited[r] = 0;
    });

    appState.castles.forEach((c) => {
      regionTotals[c.region] = (regionTotals[c.region] || 0) + 1;
      const st = getCastleState(c.id);
      if (st.visited) {
        visitedCount++;
        regionVisited[c.region] = (regionVisited[c.region] || 0) + 1;
      }
      if (st.stamped) stampedCount++;
      if (st.wantToVisit) wantCount++;
    });

    const pct = Math.round((visitedCount / 100) * 100);
    const regionBarsHtml = REGIONS.slice(1)
      .map((r) => {
        const tot = regionTotals[r] || 1;
        const vis = regionVisited[r] || 0;
        const rp = Math.round((vis / tot) * 100);
        return `
          <div>
            <div class="rbar-head">
              <strong>${r}</strong>
              <span>${vis} / ${tot}城 (${rp}%)</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${rp}%"></div></div>
          </div>
        `;
      })
      .join('');

    dash.innerHTML = `
      <div class="dashboard-grid">
        <div class="dash-card">
          <div class="dash-card-label">百名城 制覇数</div>
          <div class="dash-card-value">${visitedCount} <span>/ 100城 (${pct}%)</span></div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
        <div class="dash-card">
          <div class="dash-card-label">100名城スタンプ</div>
          <div class="dash-card-value">${stampedCount} <span>個 押印済み</span></div>
        </div>
        <div class="dash-card">
          <div class="dash-card-label">訪問ログ・思い出写真</div>
          <div class="dash-card-value">${appState.visits.length} <span>件</span> / ${appState.photos.length} <span>枚</span></div>
        </div>
        <div class="dash-card">
          <div class="dash-card-label">行きたいブックマーク</div>
          <div class="dash-card-value">${wantCount} <span>城</span></div>
        </div>
      </div>
      <div class="region-progress-card">
        <h3>地方別の制覇状況</h3>
        <div class="region-bars">${regionBarsHtml}</div>
      </div>
    `;

    renderJournalContent();
  }

  function renderJournalContent() {
    const container = document.getElementById('journal-content');
    if (appState.journalSubtab === 'gallery') {
      if (appState.photos.length === 0) {
        container.innerHTML = `<div class="empty-state"><p>まだ写真が登録されていません。各城の詳細ページ「訪問記録・写真」タブから思い出の写真をアップロードできます。</p></div>`;
        return;
      }
      container.innerHTML = `
        <div class="gallery-grid">
          ${appState.photos
            .map((p) => {
              const castle = appState.castles.find((c) => c.id === p.castleId);
              return `
                <div class="gallery-card" data-photo-id="${p.id}">
                  <img src="${p.dataUrl}" alt="${escapeHtml(p.caption || (castle ? castle.name : ''))}" />
                  <div class="gallery-meta">
                    <strong>${castle ? `No.${castle.id} ${escapeHtml(castle.name)}` : ''}</strong>
                    ${p.caption ? `<div>${escapeHtml(p.caption)}</div>` : ''}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
      container.querySelectorAll('.gallery-card').forEach((card) => {
        card.addEventListener('click', () => {
          const p = appState.photos.find((x) => x.id === card.dataset.photoId);
          if (!p) return;
          const c = appState.castles.find((x) => x.id === p.castleId);
          openLightbox(p.dataUrl, `${c ? c.name : ''}${p.caption ? ' — ' + p.caption : ''}`);
        });
      });
      return;
    }

    // 訪問タイムライン
    if (appState.visits.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>まだ訪問記録がありません。「城を探す」または「日本地図」から城を選んで、最初の登城記録を残してみましょう！</p></div>`;
      return;
    }

    container.innerHTML = `
      <div class="timeline-list">
        ${appState.visits
          .map((v) => {
            const castle = appState.castles.find((c) => c.id === v.castleId);
            const vPhotos = appState.photos.filter((p) => p.visitId === v.id);
            const stars = '★'.repeat(v.rating || 5) + '☆'.repeat(5 - (v.rating || 5));
            return `
              <article class="timeline-item">
                <div class="timeline-head">
                  <button class="timeline-castle-link" data-open-castle="${v.castleId}">
                    No.${castle ? castle.id : ''} ${escapeHtml(castle ? castle.name : '')}（${escapeHtml(castle ? castle.prefecture : '')}）
                  </button>
                  <div>
                    <span class="stars">${stars}</span>
                    <span class="timeline-date">📅 ${escapeHtml(v.visitDate)} ・ ${escapeHtml(v.weather || '')}</span>
                  </div>
                </div>
                ${v.note ? `<p class="timeline-note">${escapeHtml(v.note)}</p>` : ''}
                ${
                  vPhotos.length > 0
                    ? `<div class="photo-strip">
                        ${vPhotos
                          .map(
                            (p) => `
                              <div class="photo-thumb-card" data-lightbox-id="${p.id}">
                                <img src="${p.dataUrl}" alt="訪問写真" />
                              </div>
                            `
                          )
                          .join('')}
                      </div>`
                    : ''
                }
              </article>
            `;
          })
          .join('')}
      </div>
    `;

    container.querySelectorAll('[data-open-castle]').forEach((btn) => {
      btn.addEventListener('click', () => openCastleModal(Number(btn.dataset.openCastle), 'records'));
    });
    container.querySelectorAll('[data-lightbox-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const p = appState.photos.find((x) => x.id === el.dataset.lightboxId);
        if (p) openLightbox(p.dataUrl, p.caption || '');
      });
    });
  }

  // ==========================================================
  // 4. ルートプランナービュー＆フローティングバー
  // ==========================================================
  function updateRouteBadgesAndBar() {
    const rState = window.RoutePlanner.getState();
    const count = rState.stops.length;
    const navBadge = document.getElementById('nav-route-badge');
    navBadge.textContent = String(count);
    navBadge.classList.toggle('hidden', count === 0);

    const bar = document.getElementById('floating-route-bar');
    const showBar = count > 0 && appState.activeTab !== 'route';
    bar.classList.toggle('hidden', !showBar);

    if (count > 0) {
      document.getElementById('frb-count').textContent = String(count);
      const names = rState.stops.map((s) => s.name).join(' → ');
      const prefix = rState.useCurrentLocation ? '現在地 → ' : '';
      document.getElementById('frb-summary').textContent = prefix + names;
      const gUrl = window.RoutePlanner.buildGoogleMapsUrl();
      document.getElementById('frb-open-gmaps').href = gUrl || '#';
    }
  }

  function renderRoutePlanner() {
    const rState = window.RoutePlanner.getState();
    // 移動手段ボタン同期
    document.querySelectorAll('.travel-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === rState.travelMode);
    });
    document.getElementById('chk-use-current-loc').checked = rState.useCurrentLocation;

    const listEl = document.getElementById('route-stops-list');
    const launchEl = document.getElementById('route-launch-area');

    if (rState.stops.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <p>まだ経由地がありません。<br/>上のフォームから場所を追加するか、「城を探す」から城・周辺観光スポット・人気飲食店を追加してください。</p>
        </div>
      `;
      launchEl.innerHTML = '';
      renderSavedRoutes();
      return;
    }

    const kindLabel = { castle: '🏯 名城', spot: '⛩️ 観光', gourmet: '🍽️ グルメ', hotel: '🏨 宿泊', custom: '📍 任意' };
    let html = '';

    if (rState.useCurrentLocation) {
      html += `
        <div class="route-stop-card" style="background:#eef6f1;border-color:#b8d9c4;">
          <div class="stop-order-badge role-start">発</div>
          <div class="stop-info">
            <strong>現在地（GPS / Googleマップ自動取得）</strong>
            <div class="stop-role-label">出発地</div>
          </div>
        </div>
        <div class="stop-leg-connector">↓ 移動</div>
      `;
    }

    rState.stops.forEach((stop, idx) => {
      const isStart = !rState.useCurrentLocation && idx === 0;
      const isEnd = idx === rState.stops.length - 1 && (rState.stops.length > 1 || rState.useCurrentLocation);
      const roleClass = isStart ? 'role-start' : isEnd ? 'role-end' : '';
      const roleText = isStart ? '出発地' : isEnd ? '最終目的地' : `経由地 ${rState.useCurrentLocation ? idx + 1 : idx}`;

      html += `
        <div class="route-stop-card" draggable="true" data-index="${idx}" data-uid="${stop.uid}">
          <span class="stop-handle" title="ドラッグして順番を変更">⋮⋮</span>
          <div class="stop-order-badge ${roleClass}">${idx + 1}</div>
          <div class="stop-info">
            <div class="stop-title-line">
              <span class="stop-kind-tag ${stop.kind}">${kindLabel[stop.kind] || '📍 地点'}</span>
              <strong>${escapeHtml(stop.name)}</strong>
              <span class="stop-role-label">${roleText}</span>
            </div>
            ${stop.query && stop.query !== stop.name ? `<div class="muted-text" style="font-size:0.78rem;">検索語：${escapeHtml(stop.query)}</div>` : ''}
          </div>
          <div class="stop-actions">
            <button class="btn btn-outline btn-sm" data-move-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="上へ">↑</button>
            <button class="btn btn-outline btn-sm" data-move-down="${idx}" ${idx === rState.stops.length - 1 ? 'disabled' : ''} title="下へ">↓</button>
            <button class="btn btn-danger-ghost btn-sm" data-remove-stop="${stop.uid}" title="削除">✕</button>
          </div>
        </div>
      `;

      // 次地点との直線距離表示
      if (idx < rState.stops.length - 1) {
        const next = rState.stops[idx + 1];
        const dist = window.RoutePlanner.calcDistanceKm(stop.lat, stop.lng, next.lat, next.lng);
        const distLabel = dist != null ? `直線距離 約 ${dist.toFixed(1)} km` : '次の経由地へ';
        html += `<div class="stop-leg-connector">↓ ${distLabel}</div>`;
      }
    });

    listEl.innerHTML = html;

    // 並び替え・削除イベント
    listEl.querySelectorAll('[data-move-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.moveUp);
        window.RoutePlanner.moveStop(i, i - 1);
      });
    });
    listEl.querySelectorAll('[data-move-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.moveDown);
        window.RoutePlanner.moveStop(i, i + 1);
      });
    });
    listEl.querySelectorAll('[data-remove-stop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.RoutePlanner.removeStop(btn.dataset.removeStop);
      });
    });

    // ドラッグ＆ドロップ並び替え
    let dragFromIndex = null;
    listEl.querySelectorAll('.route-stop-card[draggable="true"]').forEach((card) => {
      card.addEventListener('dragstart', (e) => {
        dragFromIndex = Number(card.dataset.index);
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        listEl.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
      });
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        card.classList.add('drag-over');
      });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        const toIndex = Number(card.dataset.index);
        if (dragFromIndex != null && dragFromIndex !== toIndex) {
          window.RoutePlanner.moveStop(dragFromIndex, toIndex);
        }
      });
    });

    // Googleマップ起動エリア
    const gmapsUrl = window.RoutePlanner.buildGoogleMapsUrl();
    const totalPoints = rState.stops.length + (rState.useCurrentLocation ? 1 : 0);
    const hasWaypoints = totalPoints >= 3;
    const isTransitWithWaypoints = rState.travelMode === 'transit' && hasWaypoints;

    let launchHtml = `
      <div class="btn-row">
        <a class="btn btn-vermilion" href="${gmapsUrl}" target="_blank" rel="noopener noreferrer" style="flex:1;padding:12px 18px;font-size:1rem;">
          🗺️ Googleマップで交通経路を検索する
        </a>
        ${
          isTransitWithWaypoints
            ? `<a class="btn btn-outline" href="${window.RoutePlanner.buildGoogleMapsUrl('driving')}" target="_blank" rel="noopener noreferrer">🚗 車ルートで全経由地を一括表示</a>`
            : ''
        }
      </div>
    `;

    if (isTransitWithWaypoints) {
      const legs = window.RoutePlanner.buildTransitLegUrls();
      launchHtml += `
        <div class="transit-notice">
          <strong>🚃 電車・バスモードのヒント：</strong>Googleマップの仕様上、公共交通機関では経由地の一括指定が省略される場合があります。以下の<strong>区間別ボタン</strong>から各区間の乗換案内を正確に開けます。
          <div class="transit-legs-grid">
            ${legs
              .map(
                (leg, i) =>
                  `<a class="btn btn-sm btn-outline" href="${leg.url}" target="_blank" rel="noopener noreferrer">区間${i + 1}: ${escapeHtml(leg.fromLabel)} → ${escapeHtml(leg.toLabel)}</a>`
              )
              .join('')}
          </div>
        </div>
      `;
    }

    launchEl.innerHTML = launchHtml;
    renderSavedRoutes();
  }

  function renderSavedRoutes() {
    const listEl = document.getElementById('saved-routes-list');
    if (appState.savedRoutes.length === 0) {
      listEl.innerHTML = `<p class="muted-text" style="font-size:0.84rem;">保存済みの旅プランはまだありません。</p>`;
      return;
    }

    const modeNames = { driving: '🚗 車', transit: '🚃 電車・バス', walking: '🚶 徒歩', bicycling: '🚲 自転車' };
    listEl.innerHTML = appState.savedRoutes
      .map(
        (plan) => `
        <div class="saved-route-item">
          <div class="saved-route-title">${escapeHtml(plan.name)}</div>
          <div class="saved-route-meta">${modeNames[plan.travelMode] || '🚗 車'} ・ ${plan.stops.length}か所（${escapeHtml(plan.stops.map((s) => s.name).join(' → '))}）</div>
          <div class="btn-row">
            <button class="btn btn-sm btn-primary" data-load-plan="${plan.id}">読込</button>
            <button class="btn btn-sm btn-danger-ghost" data-del-plan="${plan.id}">削除</button>
          </div>
        </div>
      `
      )
      .join('');

    listEl.querySelectorAll('[data-load-plan]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const plan = appState.savedRoutes.find((p) => p.id === btn.dataset.loadPlan);
        if (!plan) return;
        window.RoutePlanner.loadSavedPlan(plan);
        showToast(`旅プラン「${plan.name}」を読み込みました`);
      });
    });

    listEl.querySelectorAll('[data-del-plan]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.CastleDB.deleteRoute(btn.dataset.delPlan);
        appState.savedRoutes = await window.CastleDB.getSavedRoutes();
        renderSavedRoutes();
        triggerAutoSync();
        showToast('保存プランを削除しました');
      });
    });
  }

  // ==========================================================
  // 5. 城詳細モーダル
  // ==========================================================
  function openCastleModal(castleId, initialTab = 'overview') {
    appState.activeModalCastleId = castleId;
    appState.activeModalTab = initialTab;
    appState.modalHeroPreferWiki = false;
    appState.editingVisitId = null;
    appState.pendingUploadPhotos = [];
    document.getElementById('castle-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    renderCastleModal();
  }

  function closeCastleModal() {
    document.getElementById('castle-modal').classList.add('hidden');
    document.body.style.overflow = '';
    appState.activeModalCastleId = null;
    appState.editingVisitId = null;
    appState.pendingUploadPhotos = [];
  }

  function renderCastleModal() {
    const castle = appState.castles.find((c) => c.id === appState.activeModalCastleId);
    if (!castle) return;

    const st = getCastleState(castle.id);
    const visits = appState.visits.filter((v) => v.castleId === castle.id);
    const photos = appState.photos.filter((p) => p.castleId === castle.id);
    const userCover = getCoverUserPhoto(castle.id);
    const showUserHero = !!userCover && !appState.modalHeroPreferWiki;
    const singleMapUrl = window.RoutePlanner.buildPlaceSearchUrl(`${castle.name} ${castle.prefecture}`);

    const routeStops = window.RoutePlanner.getState().stops;
    const castleInRoute = routeStops.some((s) => s.castleId === castle.id);

    const body = document.getElementById('castle-modal-body');
    body.innerHTML = `
      <div class="modal-hero">
        <img id="modal-hero-img" src="${showUserHero ? userCover.dataUrl : window.WikiImages.createFallbackSvg(castle)}" alt="${escapeHtml(castle.name)}" />
        ${
          userCover
            ? `<button type="button" class="hero-photo-switch" id="btn-hero-photo-switch">
                ${showUserHero ? '🏯 城の参考写真を見る' : '📷 自分の表紙写真に戻す'}
              </button>`
            : ''
        }
        <div class="modal-hero-gradient">
          <span class="hero-kicker">日本百名城 第${castle.id}番 ・ ${escapeHtml(castle.region)} / ${escapeHtml(castle.prefecture)}</span>
          <h2 id="modal-castle-title">${escapeHtml(castle.name)}</h2>
          <div class="hero-alias">${escapeHtml(castle.kana)}${castle.alias ? ` ／ 別名：${escapeHtml(castle.alias)}` : ''}</div>
        </div>
      </div>

      <div class="modal-action-bar">
        <button class="toggle-pill ${st.visited ? 'active-visited' : ''}" id="btn-toggle-visited">
          ${st.visited ? '✓ 訪問済み' : '○ 未訪問（訪問済にする）'}
        </button>
        <button class="toggle-pill ${st.stamped ? 'active-stamp' : ''}" id="btn-toggle-stamp">
          ${st.stamped ? '💮 スタンプ押印済' : '💮 スタンプ未取得'}
        </button>
        <button class="toggle-pill ${st.wantToVisit ? 'active-want' : ''}" id="btn-toggle-want">
          ${st.wantToVisit ? '★ 行きたい登録済' : '☆ 行きたい'}
        </button>
        <div style="margin-left:auto;display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary ${castleInRoute ? 'btn-added' : ''}" id="btn-modal-add-route">
            ${castleInRoute ? '✓ ルートに追加済（もう一度追加）' : '🧭 ルートに追加'}
          </button>
          <a class="btn btn-sm btn-outline" href="${singleMapUrl}" target="_blank" rel="noopener noreferrer" title="この城の場所だけをGoogleマップで開きます">📍 この城の場所</a>
        </div>
      </div>

      <div class="modal-tabs">
        <button class="modal-tab-btn ${appState.activeModalTab === 'overview' ? 'active' : ''}" data-mtab="overview">🏯 城主・逸話・見どころ</button>
        <button class="modal-tab-btn ${appState.activeModalTab === 'nearby' ? 'active' : ''}" data-mtab="nearby">🍽️ 周辺観光・グルメ・宿泊</button>
        <button class="modal-tab-btn ${appState.activeModalTab === 'records' ? 'active' : ''}" data-mtab="records">📔 訪問記録・写真 (${visits.length})</button>
      </div>

      <div class="modal-tab-panel" id="modal-tab-panel"></div>
      <div id="modal-route-bar-slot"></div>
    `;

    // ヒーロー実写真ロード（自分の表紙写真表示中でない場合）
    const heroImg = document.getElementById('modal-hero-img');
    if (!showUserHero) {
      window.WikiImages.applyCastleHeroImage(heroImg, castle);
    }

    const heroSwitchBtn = document.getElementById('btn-hero-photo-switch');
    if (heroSwitchBtn) {
      heroSwitchBtn.addEventListener('click', () => {
        appState.modalHeroPreferWiki = !appState.modalHeroPreferWiki;
        renderCastleModal();
      });
    }

    // ステータストグルイベント
    document.getElementById('btn-toggle-visited').addEventListener('click', async () => {
      const next = { ...getCastleState(castle.id), visited: !st.visited };
      if (next.visited) next.wantToVisit = false;
      appState.castleStates[castle.id] = await window.CastleDB.saveState(next);
      refreshAllViewsAfterStateChange();
      triggerAutoSync();
      showToast(next.visited ? `${castle.name}を訪問済みにしました！` : `${castle.name}を未訪問に戻しました`);
    });

    document.getElementById('btn-toggle-stamp').addEventListener('click', async () => {
      const next = { ...getCastleState(castle.id), stamped: !st.stamped };
      if (next.stamped) next.visited = true;
      appState.castleStates[castle.id] = await window.CastleDB.saveState(next);
      refreshAllViewsAfterStateChange();
      triggerAutoSync();
      showToast(next.stamped ? `${castle.name}のスタンプを記録しました💮` : 'スタンプ記録を解除しました');
    });

    document.getElementById('btn-toggle-want').addEventListener('click', async () => {
      const next = { ...getCastleState(castle.id), wantToVisit: !st.wantToVisit };
      appState.castleStates[castle.id] = await window.CastleDB.saveState(next);
      refreshAllViewsAfterStateChange();
      triggerAutoSync();
      showToast(next.wantToVisit ? `${castle.name}を行きたいリストに追加しました` : '行きたいリストから外しました');
    });

    document.getElementById('btn-modal-add-route').addEventListener('click', () => {
      addCastleToRoute(castle);
    });

    body.querySelectorAll('.modal-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.activeModalTab = btn.dataset.mtab;
        body.querySelectorAll('.modal-tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderModalTabContent(castle, visits, photos);
      });
    });

    renderModalTabContent(castle, visits, photos);
    renderModalRouteBar();
  }

  function renderModalRouteBar() {
    const slot = document.getElementById('modal-route-bar-slot');
    if (!slot) return;
    const rState = window.RoutePlanner.getState();
    if (rState.stops.length === 0) {
      slot.innerHTML = '';
      return;
    }
    const prefix = rState.useCurrentLocation ? '現在地 → ' : '';
    const summary = prefix + rState.stops.map((s) => s.name).join(' → ');
    const gUrl = window.RoutePlanner.buildGoogleMapsUrl();

    slot.innerHTML = `
      <div class="modal-route-bar">
        <div class="modal-route-bar-info">
          <span class="frb-badge">${rState.stops.length}</span>
          <span class="modal-route-bar-text" title="${escapeHtml(summary)}">🧭 現在のルート：${escapeHtml(summary)}</span>
        </div>
        <div class="modal-route-bar-actions">
          <button type="button" class="btn btn-sm btn-outline-light" id="modal-open-planner-btn">ルート編集</button>
          <a class="btn btn-sm btn-gold" href="${gUrl}" target="_blank" rel="noopener noreferrer">🗺️ Googleマップで経路検索</a>
        </div>
      </div>
    `;

    document.getElementById('modal-open-planner-btn').addEventListener('click', () => {
      closeCastleModal();
      switchTab('route');
    });
  }

  function updateModalRouteSection() {
    renderModalRouteBar();
    const castle = appState.castles.find((c) => c.id === appState.activeModalCastleId);
    if (!castle) return;
    const stops = window.RoutePlanner.getState().stops;

    const addCastleBtn = document.getElementById('btn-modal-add-route');
    if (addCastleBtn) {
      const inRoute = stops.some((s) => s.castleId === castle.id);
      addCastleBtn.classList.toggle('btn-added', inRoute);
      addCastleBtn.textContent = inRoute ? '✓ ルートに追加済（もう一度追加）' : '🧭 ルートに追加';
    }

    if (appState.activeModalTab === 'nearby') {
      const visits = appState.visits.filter((v) => v.castleId === castle.id);
      const photos = appState.photos.filter((p) => p.castleId === castle.id);
      renderModalTabContent(castle, visits, photos);
    }
  }

  function refreshAllViewsAfterStateChange() {
    updateHeaderStats();
    renderCastleModal();
    renderCastleList();
    if (appState.activeTab === 'map') renderMap();
    if (appState.activeTab === 'journal') renderJournal();
  }

  function renderModalTabContent(castle, visits, photos) {
    const panel = document.getElementById('modal-tab-panel');

    if (appState.activeModalTab === 'overview') {
      const badges = [];
      if (KOKUHOU_5_IDS.has(castle.id)) badges.push('🏆 国宝五城');
      if (TENSHU_12_IDS.has(castle.id)) badges.push('🏯 現存12天守');

      panel.innerHTML = `
        ${badges.length ? `<div style="margin-bottom:14px;display:flex;gap:8px;flex-wrap:wrap;">${badges.map((b) => `<span class="status-tag want">${b}</span>`).join('')}</div>` : ''}
        <div class="info-grid">
          <div class="info-box">
            <div class="info-box-label">主な城主・築城者</div>
            <div class="info-box-val">${escapeHtml(castle.lords.join('、'))}</div>
          </div>
          <div class="info-box">
            <div class="info-box-label">城郭構造・築城年</div>
            <div class="info-box-val">${escapeHtml(castle.type)}（${escapeHtml(castle.builtYear)}）</div>
          </div>
          <div class="info-box">
            <div class="info-box-label">100名城スタンプ設置場所（目安）</div>
            <div class="info-box-val">${escapeHtml(castle.stampLocation)}</div>
          </div>
        </div>

        <div class="anecdote-box">
          <h3>📜 訪問前に知っておきたい歴史・逸話</h3>
          <p>${escapeHtml(castle.anecdote)}</p>
        </div>

        <div>
          <h3>✨ 現地での見どころ</h3>
          <ul class="highlights-list">
            ${castle.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
          </ul>
        </div>
      `;
      return;
    }

    if (appState.activeModalTab === 'nearby') {
      const currentStopQueries = new Set(window.RoutePlanner.getState().stops.map((s) => s.query));
      const hotels = castle.hotels || [];
      const hotelSearchUrl = window.RoutePlanner.buildPlaceSearchUrl(`${castle.name} ${castle.prefecture} 周辺 ホテル 旅館`);

      panel.innerHTML = `
        <div class="poi-section">
          <h3>⛩️ 近隣の観光スポット</h3>
          <div class="poi-grid">
            ${castle.spots
              .map((s, idx) => {
                const added = currentStopQueries.has(s.query);
                return `
                  <div class="poi-card">
                    <div>
                      <div class="poi-name">${escapeHtml(s.name)}</div>
                      <p class="poi-desc">${escapeHtml(s.desc)}</p>
                    </div>
                    <div class="poi-actions">
                      <button class="btn btn-sm btn-primary ${added ? 'btn-added' : ''}" data-add-spot="${idx}">
                        ${added ? '✓ 経由地に追加済' : '＋ 経由地に追加'}
                      </button>
                      <a class="btn btn-sm btn-outline" href="${window.RoutePlanner.buildPlaceSearchUrl(s.query)}" target="_blank" rel="noopener noreferrer">場所を見る</a>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <div class="poi-section">
          <h3>🍽️ 人気の飲食店・ご当地グルメ</h3>
          <div class="poi-grid">
            ${castle.gourmet
              .map((g, idx) => {
                const added = currentStopQueries.has(g.query);
                return `
                  <div class="poi-card">
                    <div>
                      <div class="poi-name">${escapeHtml(g.name)}</div>
                      <p class="poi-desc">${escapeHtml(g.desc)}</p>
                    </div>
                    <div class="poi-actions">
                      <button class="btn btn-sm btn-secondary ${added ? 'btn-added' : ''}" data-add-gourmet="${idx}">
                        ${added ? '✓ 経由地に追加済' : '＋ 経由地に追加'}
                      </button>
                      <a class="btn btn-sm btn-outline" href="${window.RoutePlanner.buildPlaceSearchUrl(g.query)}" target="_blank" rel="noopener noreferrer">場所を見る</a>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>

        <div class="poi-section">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
            <h3 style="margin:0;">🏨 近隣の宿泊施設・拠点ホテル</h3>
            <a class="btn btn-sm btn-outline" href="${hotelSearchUrl}" target="_blank" rel="noopener noreferrer">🔍 Googleマップで周辺ホテルをもっと探す</a>
          </div>
          <div class="poi-grid">
            ${hotels
              .map((h, idx) => {
                const added = currentStopQueries.has(h.query);
                return `
                  <div class="poi-card">
                    <div>
                      <div class="poi-name">${escapeHtml(h.name)}</div>
                      <p class="poi-desc">${escapeHtml(h.desc)}</p>
                    </div>
                    <div class="poi-actions">
                      <button class="btn btn-sm btn-hotel ${added ? 'btn-added' : ''}" data-add-hotel="${idx}">
                        ${added ? '✓ 経由地に追加済' : '＋ 経由地に追加'}
                      </button>
                      <a class="btn btn-sm btn-outline" href="${window.RoutePlanner.buildPlaceSearchUrl(h.query)}" target="_blank" rel="noopener noreferrer">場所を見る</a>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;

      panel.querySelectorAll('[data-add-spot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = castle.spots[Number(btn.dataset.addSpot)];
          window.RoutePlanner.addStop({ name: s.name, query: s.query, kind: 'spot' });
          showToast(`観光スポット「${s.name}」を経由地に追加しました`);
        });
      });
      panel.querySelectorAll('[data-add-gourmet]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const g = castle.gourmet[Number(btn.dataset.addGourmet)];
          window.RoutePlanner.addStop({ name: g.name, query: g.query, kind: 'gourmet' });
          showToast(`飲食店「${g.name}」を経由地に追加しました`);
        });
      });
      panel.querySelectorAll('[data-add-hotel]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const h = hotels[Number(btn.dataset.addHotel)];
          if (!h) return;
          window.RoutePlanner.addStop({ name: h.name, query: h.query, kind: 'hotel' });
          showToast(`宿泊施設「${h.name}」を経由地に追加しました`);
        });
      });
      return;
    }

    // 訪問記録・写真タブ
    const today = new Date().toISOString().slice(0, 10);
    const editingVisit = appState.editingVisitId ? visits.find((v) => v.id === appState.editingVisitId) : null;
    const formDate = editingVisit ? editingVisit.visitDate : today;
    const formWeather = editingVisit ? editingVisit.weather : '☀️ 晴れ';
    const formRating = editingVisit ? Number(editingVisit.rating || 5) : 5;
    const formNote = editingVisit ? editingVisit.note || '' : '';

    panel.innerHTML = `
      <div class="visit-form-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <h3>${editingVisit ? '✏️ 訪問記録を編集' : '✍️ 新しい訪問記録を追加'}</h3>
          ${editingVisit ? '<button class="btn btn-sm btn-outline" id="btn-cancel-edit-visit">編集をキャンセル</button>' : ''}
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label for="visit-date-input">訪問日</label>
            <input type="date" id="visit-date-input" value="${escapeHtml(formDate)}" />
          </div>
          <div class="form-field">
            <label for="visit-weather-input">天気</label>
            <select id="visit-weather-input">
              ${['☀️ 晴れ', '⛅ くもり', '🌧️ 雨', '❄️ 雪']
                .map((w) => `<option value="${w}" ${w === formWeather ? 'selected' : ''}>${w}</option>`)
                .join('')}
            </select>
          </div>
          <div class="form-field">
            <label for="visit-rating-input">満足度</label>
            <select id="visit-rating-input">
              ${[
                [5, '★★★★★ (5 最高！)'],
                [4, '★★★★☆ (4 とても良い)'],
                [3, '★★★☆☆ (3 良い)'],
                [2, '★★☆☆☆ (2 まあまあ)'],
                [1, '★☆☆☆☆ (1)']
              ]
                .map(([val, label]) => `<option value="${val}" ${val === formRating ? 'selected' : ''}>${label}</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div class="form-field" style="margin-top:12px;">
          <label for="visit-note-input">訪問ノート・感想メモ</label>
          <textarea id="visit-note-input" placeholder="石垣の迫力、城からの景色、食べたご当地グルメ、スタンプの場所メモなど自由に記録できます…">${escapeHtml(formNote)}</textarea>
        </div>

        <label class="photo-upload-zone" for="visit-photo-input" style="display:block;">
          <div>📷 クリックして${editingVisit ? '追加の' : ''}写真を選択（複数選択可・撮影日から訪問日を自動設定）</div>
          <input type="file" id="visit-photo-input" accept="image/*" multiple class="hidden" />
        </label>
        <div id="photo-date-detect-banner" class="photo-date-detect-banner hidden"></div>
        <div id="pending-photos-preview" class="pending-photos-preview"></div>

        <div style="margin-top:14px;display:flex;justify-content:flex-end;">
          <button class="btn btn-vermilion" id="btn-save-visit">${editingVisit ? '💾 変更を保存する' : '📔 この訪問記録を保存する'}</button>
        </div>
      </div>

      <div>
        <h3 style="margin-bottom:12px;">過去の訪問記録（${visits.length}件）</h3>
        ${
          visits.length === 0
            ? `<div class="empty-state"><p>この城の訪問記録はまだありません。</p></div>`
            : visits
                .map((v) => {
                  const vPhotos = photos.filter((p) => p.visitId === v.id);
                  const stars = '★'.repeat(v.rating || 5) + '☆'.repeat(5 - (v.rating || 5));
                  return `
                    <div class="visit-log-item">
                      <div class="visit-log-header">
                        <div>
                          <strong>📅 ${escapeHtml(v.visitDate)}</strong>
                          <span style="margin-left:8px;font-size:0.86rem;">${escapeHtml(v.weather || '')}</span>
                          <span class="stars" style="margin-left:8px;">${stars}</span>
                        </div>
                        <div style="display:flex;gap:4px;">
                          <button class="btn btn-sm btn-outline" data-edit-visit="${v.id}">✏️ 編集</button>
                          <button class="btn btn-sm btn-danger-ghost" data-delete-visit="${v.id}">🗑️ 削除</button>
                        </div>
                      </div>
                      ${v.note ? `<p class="timeline-note">${escapeHtml(v.note)}</p>` : ''}
                      ${
                        vPhotos.length > 0
                          ? `<div class="photo-strip">
                              ${vPhotos
                                .map(
                                  (p) => {
                                    const currentCover = getCoverUserPhoto(castle.id);
                                    const isCover = currentCover && currentCover.id === p.id;
                                    return `
                                      <div class="photo-thumb-card" data-open-photo="${p.id}">
                                        <img src="${p.dataUrl}" alt="訪問写真" />
                                        <button type="button" class="photo-thumb-cover ${isCover ? 'is-cover' : ''}" data-set-cover="${p.id}" title="メイン画面の城カード表紙に設定">
                                          ${isCover ? '★ 表紙' : '☆ 表紙に'}
                                        </button>
                                        <button type="button" class="photo-thumb-del" data-del-photo="${p.id}" title="この写真を削除">×</button>
                                      </div>
                                    `;
                                  }
                                )
                                .join('')}
                            </div>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')
        }
      </div>
    `;

    renderPendingPhotos();

    const cancelEditBtn = document.getElementById('btn-cancel-edit-visit');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => {
        appState.editingVisitId = null;
        appState.pendingUploadPhotos = [];
        renderModalTabContent(castle, visits, photos);
      });
    }

    // 写真アップロードハンドラ（元ファイルから撮影日を抽出し訪問日を自動設定）
    document.getElementById('visit-photo-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      const newlyDetected = [];
      for (const file of files) {
        try {
          const [dateInfo, dataUrl] = await Promise.all([
            window.CastleDB.extractPhotoDate(file),
            window.CastleDB.resizeImageFile(file)
          ]);
          const item = {
            id: window.CastleDB.genId('tmp'),
            dataUrl,
            caption: file.name.replace(/\.[^.]+$/, ''),
            photoDate: dateInfo ? dateInfo.date : null,
            photoDateSource: dateInfo ? dateInfo.source : null
          };
          appState.pendingUploadPhotos.push(item);
          if (dateInfo) newlyDetected.push(dateInfo);
        } catch (err) {
          showToast('一部の画像を読み込めませんでした');
        }
      }
      e.target.value = '';
      applyDetectedPhotoDate(newlyDetected, !!editingVisit);
      renderPendingPhotos();
    });

    // 訪問記録保存ハンドラ
    document.getElementById('btn-save-visit').addEventListener('click', async () => {
      const visitDate = document.getElementById('visit-date-input').value;
      const weather = document.getElementById('visit-weather-input').value;
      const rating = Number(document.getElementById('visit-rating-input').value);
      const note = document.getElementById('visit-note-input').value.trim();

      const savedVisit = await window.CastleDB.saveVisit({
        id: editingVisit ? editingVisit.id : undefined,
        createdAt: editingVisit ? editingVisit.createdAt : undefined,
        castleId: castle.id,
        visitDate,
        weather,
        rating,
        note
      });

      for (const p of appState.pendingUploadPhotos) {
        await window.CastleDB.addPhoto({
          castleId: castle.id,
          visitId: savedVisit.id,
          dataUrl: p.dataUrl,
          caption: p.caption
        });
      }

      // 訪問記録を付けたら自動で「訪問済み」にする
      const currentSt = getCastleState(castle.id);
      if (!currentSt.visited) {
        await window.CastleDB.saveState({ ...currentSt, visited: true, wantToVisit: false });
      }

      const wasEditing = !!editingVisit;
      appState.editingVisitId = null;
      appState.pendingUploadPhotos = [];
      await reloadDB();
      updateHeaderStats();
      renderCastleModal();
      renderCastleList();
      if (appState.activeTab === 'journal') renderJournal();
      if (appState.activeTab === 'map') renderMap();
      triggerAutoSync();
      showToast(wasEditing ? `${castle.name}の訪問記録を更新しました！` : `${castle.name}の訪問記録を保存しました！`);
    });

    // 訪問記録編集ハンドラ
    panel.querySelectorAll('[data-edit-visit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.editingVisitId = btn.dataset.editVisit;
        appState.pendingUploadPhotos = [];
        renderModalTabContent(castle, visits, photos);
      });
    });

    // 訪問記録削除ハンドラ
    panel.querySelectorAll('[data-delete-visit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('この訪問記録と紐づく写真を削除しますか？')) return;
        await window.CastleDB.deleteVisit(btn.dataset.deleteVisit);
        if (appState.editingVisitId === btn.dataset.deleteVisit) appState.editingVisitId = null;
        await reloadDB();
        updateHeaderStats();
        renderCastleModal();
        renderCastleList();
        if (appState.activeTab === 'journal') renderJournal();
        triggerAutoSync();
        showToast('訪問記録を削除しました');
      });
    });

    // 写真の表紙設定ハンドラ
    panel.querySelectorAll('[data-set-cover]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const photoId = btn.dataset.setCover;
        const next = { ...getCastleState(castle.id), coverPhotoId: photoId };
        appState.castleStates[castle.id] = await window.CastleDB.saveState(next);
        appState.modalHeroPreferWiki = false;
        renderCastleModal();
        renderCastleList();
        triggerAutoSync();
        showToast(`${castle.name}のカード表紙写真を変更しました`);
      });
    });

    // 写真単体削除＆拡大
    panel.querySelectorAll('[data-del-photo]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('この写真を削除しますか？')) return;
        await window.CastleDB.deletePhoto(btn.dataset.delPhoto);
        await reloadDB();
        renderCastleModal();
        renderCastleList();
        if (appState.activeTab === 'journal') renderJournal();
        triggerAutoSync();
        showToast('写真を削除しました');
      });
    });

    panel.querySelectorAll('[data-open-photo]').forEach((el) => {
      el.addEventListener('click', () => {
        const p = appState.photos.find((x) => x.id === el.dataset.openPhoto);
        if (p) openLightbox(p.dataUrl, `${castle.name}${p.caption ? ' — ' + p.caption : ''}`);
      });
    });
  }

  function applyDetectedPhotoDate(newlyDetected, isEditing) {
    const banner = document.getElementById('photo-date-detect-banner');
    const dateInput = document.getElementById('visit-date-input');
    if (!banner || !dateInput) return;

    // 保留中の全写真から候補日を集約（優先度: exif > filename > fileModified）
    const priority = { exif: 3, filename: 2, fileModified: 1 };
    const sourceLabel = {
      exif: '写真の撮影日（EXIF）',
      filename: '写真のファイル名日付',
      fileModified: '写真の更新日'
    };

    const candidates = appState.pendingUploadPhotos
      .filter((p) => p.photoDate)
      .sort((a, b) => (priority[b.photoDateSource] || 0) - (priority[a.photoDateSource] || 0) || a.photoDate.localeCompare(b.photoDate));

    if (candidates.length === 0) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
      return;
    }

    const best = candidates[0];
    const uniqueDates = [];
    const seen = new Set();
    candidates.forEach((c) => {
      if (!seen.has(c.photoDate)) {
        seen.add(c.photoDate);
        uniqueDates.push(c);
      }
    });

    if (!isEditing && newlyDetected.length > 0) {
      dateInput.value = best.photoDate;
      showToast(`📷 ${sourceLabel[best.photoDateSource] || '写真の日付'}（${best.photoDate}）を訪問日に自動設定しました`);
    }

    const statusMsg = isEditing
      ? `📷 写真から日付を検出しました（クリックで訪問日に反映）：`
      : `📷 ${sourceLabel[best.photoDateSource] || '写真の日付'}（<strong>${escapeHtml(best.photoDate)}</strong>）を訪問日に自動設定しました`;

    const chips = uniqueDates
      .map(
        (c) =>
          `<button type="button" class="photo-date-chip" data-apply-pdate="${escapeHtml(c.photoDate)}">📅 ${escapeHtml(c.photoDate)}</button>`
      )
      .join('');

    banner.innerHTML = `<span>${statusMsg}</span>${isEditing || uniqueDates.length > 1 ? chips : ''}`;
    banner.classList.remove('hidden');

    banner.querySelectorAll('[data-apply-pdate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        dateInput.value = btn.dataset.applyPdate;
        showToast(`訪問日を ${btn.dataset.applyPdate} に設定しました`);
      });
    });
  }

  function renderPendingPhotos() {
    const preview = document.getElementById('pending-photos-preview');
    if (!preview) return;
    preview.innerHTML = appState.pendingUploadPhotos
      .map(
        (p) => `
        <div class="pending-photo-item">
          <img src="${p.dataUrl}" alt="プレビュー" />
          ${p.photoDate ? `<span class="pending-photo-date">${escapeHtml(p.photoDate)}</span>` : ''}
          <button type="button" class="pending-photo-del" data-rm-tmp="${p.id}">×</button>
        </div>
      `
      )
      .join('');
    preview.querySelectorAll('[data-rm-tmp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.pendingUploadPhotos = appState.pendingUploadPhotos.filter((x) => x.id !== btn.dataset.rmTmp);
        renderPendingPhotos();
        applyDetectedPhotoDate([], !!appState.editingVisitId);
      });
    });
  }

  // ==========================================================
  // Google Drive 同期 UI
  // ==========================================================
  function openDriveModal() {
    const modal = document.getElementById('drive-modal');
    const st = window.GDriveSync.getStatus();
    const input = document.getElementById('drive-client-id-input');
    input.value = st.clientId || '';
    input.disabled = st.isFromConfig;
    document.getElementById('btn-save-client-id').disabled = st.isFromConfig;
    document.getElementById('drive-client-hint').innerHTML = st.isFromConfig
      ? '✅ <code>js/config.js</code> にクライアントIDが設定済みです。'
      : 'Google Cloud Console で取得した「ウェブ アプリケーション用クライアントID」を入力してください（<code>js/config.js</code> に直接書いておくと全端末で自動適用されます）。';
    renderDriveStatusUI(st);
    modal.classList.remove('hidden');
  }

  function renderDriveStatusUI(st) {
    // ヘッダーボタン更新
    const btn = document.getElementById('btn-drive-open');
    const label = document.getElementById('header-drive-label');
    if (btn && label) {
      btn.className = 'icon-btn drive-btn';
      if (st.status === 'synced') {
        btn.classList.add('state-synced');
        label.textContent = '✅ Drive同期済';
      } else if (st.status === 'syncing' || st.status === 'connecting') {
        btn.classList.add('state-syncing');
        label.textContent = '🔄 同期中...';
      } else if (st.status === 'expired') {
        btn.classList.add('state-expired');
        label.textContent = '⚠️ Drive再接続';
      } else if (st.status === 'error') {
        btn.classList.add('state-error');
        label.textContent = '⚠️ 同期エラー';
      } else {
        label.textContent = '☁️ Drive同期';
      }
    }

    const panel = document.getElementById('drive-status-panel');
    if (!panel) return;

    const badgeMap = {
      synced: { cls: 'synced', text: '✅ 接続済み・自動同期オン' },
      syncing: { cls: 'syncing', text: '🔄 Google Drive と同期中...' },
      connecting: { cls: 'syncing', text: '🔑 Google 認証中...' },
      expired: { cls: 'expired', text: '⚠️ 認証期限切れ（再ログインしてください）' },
      error: { cls: 'error', text: '⚠️ 同期エラー' },
      disconnected: { cls: 'disconnected', text: '○ 未接続' }
    };
    const b = badgeMap[st.status] || badgeMap.disconnected;
    const lastStr = st.lastSyncAt
      ? new Date(st.lastSyncAt).toLocaleString('ja-JP')
      : '未同期';
    const isFileProtocol = window.location.protocol === 'file:';

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <span class="drive-status-badge ${b.cls}">${b.text}</span>
        <span class="muted-text" style="font-size:0.8rem;">最終同期：${escapeHtml(lastStr)}</span>
      </div>
      ${st.userEmail ? `<div style="margin-top:8px;font-size:0.86rem;">アカウント：<strong>${escapeHtml(st.userEmail)}</strong></div>` : ''}
      ${isFileProtocol ? `<div class="drive-error-box">現在ローカルファイル（<code>file://</code>）で開いています。Googleログインは GitHub Pages で公開したURL（<code>https://...</code>）または <code>localhost</code> 上で動作します。</div>` : ''}
      ${st.lastError ? `<div class="drive-error-box">${escapeHtml(st.lastError)}</div>` : ''}
      <div class="btn-row" style="margin-top:14px;">
        ${
          st.isConnected
            ? `
              <button class="btn btn-primary" id="btn-drive-sync-now" ${st.status === 'syncing' ? 'disabled' : ''}>🔄 今すぐ同期する</button>
              <button class="btn btn-outline" id="btn-drive-disconnect">接続を解除</button>
            `
            : `
              <button class="btn btn-vermilion" id="btn-drive-connect" ${!st.clientId || isFileProtocol ? 'disabled' : ''}>
                ☁️ Googleアカウントでログインして同期
              </button>
            `
        }
      </div>
      ${!st.clientId ? `<p class="muted-text" style="margin:8px 0 0;font-size:0.8rem;">※下の欄にクライアントIDを設定するとログインボタンが有効になります。</p>` : ''}
    `;

    const connectBtn = document.getElementById('btn-drive-connect');
    if (connectBtn) {
      connectBtn.addEventListener('click', async () => {
        try {
          const ok = await window.GDriveSync.connect(onDriveDataMerged);
          if (ok) showToast('Google Drive と同期しました！以降の変更は自動保存されます');
        } catch (err) {
          showToast('Googleログインに失敗しました');
        }
      });
    }

    const syncNowBtn = document.getElementById('btn-drive-sync-now');
    if (syncNowBtn) {
      syncNowBtn.addEventListener('click', async () => {
        const ok = await window.GDriveSync.syncNow(onDriveDataMerged);
        if (ok) showToast('Google Drive との同期が完了しました');
      });
    }

    const disconnectBtn = document.getElementById('btn-drive-disconnect');
    if (disconnectBtn) {
      disconnectBtn.addEventListener('click', () => {
        window.GDriveSync.disconnect();
        showToast('Google Drive の接続を解除しました');
      });
    }
  }

  // ==========================================================
  // ライトボックス & バックアップ
  // ==========================================================
  function openLightbox(src, caption) {
    document.getElementById('lightbox-img').src = src;
    document.getElementById('lightbox-caption').textContent = caption || '';
    document.getElementById('lightbox-modal').classList.remove('hidden');
  }

  function closeLightbox() {
    document.getElementById('lightbox-modal').classList.add('hidden');
    document.getElementById('lightbox-img').src = '';
  }

  async function exportData(includePhotos) {
    const data = await window.CastleDB.exportBackup(includePhotos);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `hyakumeijo_backup_${includePhotos ? 'full' : 'lite'}_${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('バックアップファイルを書き出しました');
  }

  async function importData(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await window.CastleDB.importBackup(parsed);
      await reloadDB();
      updateHeaderStats();
      renderCastleList();
      if (appState.activeTab === 'journal') renderJournal();
      if (appState.activeTab === 'route') renderRoutePlanner();
      if (appState.activeTab === 'map') renderMap();
      document.getElementById('backup-modal').classList.add('hidden');
      triggerAutoSync();
      showToast('バックアップデータを復元しました！');
    } catch (err) {
      alert('読み込みエラー：' + err.message);
    } finally {
      e.target.value = '';
    }
  }

  // DOM準備完了で起動
  document.addEventListener('DOMContentLoaded', init);
})();
