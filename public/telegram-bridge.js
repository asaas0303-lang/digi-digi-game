/**
 * DIGI DIGI — Telegram Mini App, Server Data Sync, Mutual Profile & 7-Day Block Bridge
 * Domain: https://digi-digi.livops.app/
 * v2.2 — Standart 0 tanga, bazadan to'liq statistikani yuklash (Load First) va real-time saqlash
 */
(function () {
  const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000; // 7 kun = 604,800,000 ms
  const LOCAL_STORAGE_KEY = 'digi_digi_tg_bridge_v1';

  let tgState = {
    myId: 'DOOM-4886',
    myTgId: null,
    myName: 'Sardor_UZ',
    myUsername: '',
    myPhoto: '',
    elo: 1000,
    coins: 0, // Yangi o'yinchi har doim 0 tanga bilan boshlaydi!
    gems: 0,
    gifts: [],
    prestige: 0,
    giftSummary: { prestige: 0, totalCount: 0, uniqueCount: 0, counts: {}, topGifts: [] },
    blockedUsers: {}, // { [playerId]: blockedUntilTimestampMs }
    friends: [],
    handledRequests: {} // { [senderId]: handledAtTimestampMs } — 60 soniya davomida qayta modal chiqmasin
  };
  window.DIGI_TG_PROFILE = tgState;

  let currentPendingSender = null;
  let currentPreviewProfile = null;
  let _syncInFlight = false;
  let _notifInFlight = false;
  let _bridgeToastTimer = null;

  function fetchWithTimeout(url, options, timeoutMs) {
    const ms = timeoutMs || 6000;
    const opts = options ? Object.assign({}, options) : {};
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      opts.signal = AbortSignal.timeout(ms);
      return fetch(url, opts);
    }
    if (typeof AbortController !== 'undefined') {
      const ctrl = new AbortController();
      const tId = setTimeout(() => ctrl.abort(), ms);
      opts.signal = ctrl.signal;
      return fetch(url, opts).finally(() => clearTimeout(tId));
    }
    return fetch(url, opts);
  }

  // 1. Lokal xotiradan o'qish
  function loadLocalBridgeState() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        Object.assign(tgState, parsed);
      }
    } catch (e) {}
    if (!tgState.handledRequests) tgState.handledRequests = {};
  }

  function saveLocalBridgeState() {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(tgState));
    } catch (e) {}
  }

  // 2. O'yin ichidagi DOM elementlardan va window.userStats dan joriy statistikani o'qish
  function syncFromGameDOM() {
    const nameInp = document.getElementById('myNameInput');
    const idEl = document.getElementById('myDoomId');
    const coinsEl = document.getElementById('userCoinsLabel');
    const rankEl = document.getElementById('menuRankBadge');

    if (nameInp && nameInp.value) tgState.myName = nameInp.value.trim();
    if (idEl && idEl.textContent) tgState.myId = idEl.textContent.trim();

    if (window.userStats && typeof window.userStats === 'object') {
      tgState.coins = typeof window.userStats.coins === 'number' ? window.userStats.coins : 0;
      tgState.elo = typeof window.userStats.elo === 'number' ? window.userStats.elo : 1000;
    } else {
      if (coinsEl && coinsEl.textContent) {
        const num = parseInt(coinsEl.textContent.replace(/[^0-9]/g, ''), 10);
        if (!isNaN(num)) tgState.coins = num;
      }
      if (rankEl && rankEl.textContent) {
        const eloNum = parseInt(rankEl.textContent.replace(/[^0-9]/g, ''), 10);
        if (!isNaN(eloNum)) tgState.elo = eloNum;
      }
    }
  }

  function applyToGameDOM() {
    const nameInp = document.getElementById('myNameInput');
    const idEl = document.getElementById('myDoomId');
    if (nameInp) {
      nameInp.value = tgState.myName;
      nameInp.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (idEl) {
      idEl.textContent = tgState.myId;
    }
  }

  // 3. Server bazasi bilan sinxronizatsiya (/api/tg/sync)
  function buildSyncPayload(isInitLoad) {
    const uStats = (window.userStats && typeof window.userStats === 'object') ? window.userStats : null;
    const wStats = (uStats && uStats.weaponStats && typeof uStats.weaponStats === 'object')
      ? uStats.weaponStats
      : undefined;
    const statsPayload = uStats ? {
      coins: typeof uStats.coins === 'number' ? uStats.coins : tgState.coins,
      elo: typeof uStats.elo === 'number' ? uStats.elo : tgState.elo,
      botLevel: uStats.botLevel || 1,
      botMatches: uStats.botMatches || 0,
      lobbyMatches: uStats.lobbyMatches || 0,
      totalKills: uStats.totalKills || 0,
      totalHS: uStats.totalHS || 0,
      ownedSkins: Array.isArray(uStats.ownedSkins) ? uStats.ownedSkins : ['classic'],
      equippedSkinId: uStats.equippedSkinId || 'classic',
      weaponStats: wStats
    } : {
      coins: tgState.coins,
      elo: tgState.elo,
      botLevel: 1,
      ownedSkins: ['classic'],
      equippedSkinId: 'classic'
    };
    return {
      initLoad: !!isInitLoad,
      myProfile: {
        id: tgState.myId,
        tgId: tgState.myTgId,
        name: tgState.myName,
        username: tgState.myUsername,
        photoUrl: tgState.myPhoto
      },
      userStats: statsPayload,
      blockedUsersMap: tgState.blockedUsers,
      updatedAt: Date.now()
    };
  }

  async function syncWithServer(isInitLoad = false) {
    if (!isInitLoad && _syncInFlight) return;
    _syncInFlight = true;
    syncFromGameDOM();
    saveLocalBridgeState();

    try {
      const res = await fetchWithTimeout('/api/tg/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSyncPayload(isInitLoad))
      }, 7000);

      if (res.ok) {
        const data = await res.json();
        if (data && data.player) {
          if (Array.isArray(data.player.savedFriends)) {
            tgState.friends = data.player.savedFriends;
            saveLocalBridgeState();
          }
          if (data.player.userStats) {
            tgState.coins = typeof data.player.userStats.coins === 'number' ? data.player.userStats.coins : tgState.coins;
            tgState.elo = typeof data.player.userStats.elo === 'number' ? data.player.userStats.elo : tgState.elo;
            tgState.gems = Math.max(0, Math.floor(Number(data.player.userStats.gems) || 0));
            tgState.gifts = Array.isArray(data.player.userStats.gifts) ? data.player.userStats.gifts : [];
            tgState.prestige = Number(data.player.userStats.prestige) || 0;
            if (data.giftSummary) tgState.giftSummary = data.giftSummary;

            if (window.userStats && typeof window.userStats === 'object') {
              window.userStats.gems = tgState.gems;
              window.userStats.gifts = tgState.gifts;
              window.userStats.prestige = tgState.prestige;
              window.userStats.giftSummary = tgState.giftSummary;
            }

            const g1 = document.getElementById('userGemsLabel');
            if (g1) g1.textContent = tgState.gems.toLocaleString('en-US');
            const g2 = document.getElementById('shopGemsLabel');
            if (g2) g2.textContent = tgState.gems.toLocaleString('en-US');

            if (typeof window.onDigiGiftsUpdated === 'function') {
              try { window.onDigiGiftsUpdated(tgState); } catch (e) {}
            }

            // Agar serverdan stats kelsa, o'yin ichidagi ko'rsatkichlarga darhol tatbiq etamiz:
            if (typeof window.applyServerStatsToGame === 'function') {
              window.applyServerStatsToGame(data.player.userStats);
            }
          }
          if (data.player.blockedUsersMap) {
            tgState.blockedUsers = Object.assign({}, tgState.blockedUsers, data.player.blockedUsersMap);
          }
          if (Array.isArray(data.player.savedFriends)) {
            tgState.friends = data.player.savedFriends;
          }
          saveLocalBridgeState();
          if (isInitLoad && typeof window.refreshWeeklyChampionCard === 'function') {
            window.refreshWeeklyChampionCard();
          }
        }
      }
    } catch (e) {
    } finally {
      _syncInFlight = false;
    }
  }

  function syncWithServerUnload() {
    syncFromGameDOM();
    saveLocalBridgeState();
    const bodyStr = JSON.stringify(buildSyncPayload(false));
    try {
      if (navigator.sendBeacon) {
        const sent = navigator.sendBeacon('/api/tg/sync', new Blob([bodyStr], { type: 'application/json' }));
        if (sent) return;
      }
    } catch (e) {}
    try {
      fetch('/api/tg/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr,
        keepalive: true
      }).catch(() => {});
    } catch (e) {}
  }

  function isGameActiveNow() {
    const gv = document.getElementById('gameView');
    return !!(gv && !gv.classList.contains('hidden') && gv.style.display !== 'none');
  }

  // Global force sync API (2.5s debounce bilan o'yin qotmasligi uchun)
  let _syncDebounceTimer = null;
  window.tgBridgeForceSync = () => {
    if (_syncDebounceTimer) clearTimeout(_syncDebounceTimer);
    _syncDebounceTimer = setTimeout(() => {
      syncWithServer(false);
    }, 2500);
  };
  window.tgBridgeSyncNow = () => syncWithServer(false);
  window.tgBridgeRefreshFromServer = () => syncWithServer(true);

  // Sahifa yopilganda yoki fonda qolganda darhol saqlash
  window.addEventListener('beforeunload', syncWithServerUnload);
  window.addEventListener('pagehide', syncWithServerUnload);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      syncWithServerUnload();
    }
  });

  // 4. 1 haftalik blok tekshiruvi
  function getBlockRemaining(playerId) {
    const key = String(playerId || '').trim().toUpperCase();
    const until = tgState.blockedUsers[key];
    if (!until) return null;
    const now = Date.now();
    if (until <= now) {
      delete tgState.blockedUsers[key];
      saveLocalBridgeState();
      return null;
    }
    const remMs = until - now;
    const days = Math.ceil(remMs / (24 * 60 * 60 * 1000));
    const hours = Math.ceil(remMs / (60 * 60 * 1000));
    return { until, days, hours };
  }

  // 4b. So'rovga javob bergandan 60 soniya o'tganini tekshirish (spam oldini olish)
  function wasRecentlyHandled(senderId) {
    const key = String(senderId || '').trim().toUpperCase();
    const handledAt = tgState.handledRequests[key];
    if (!handledAt) return false;
    const sinceMs = Date.now() - handledAt;
    if (sinceMs > 60000) {
      delete tgState.handledRequests[key];
      return false;
    }
    return true;
  }

  // 5. UI: O'zaro Profil Ko'rish Modali + 1 Haftalik Blok Tugmasini Yaratish
  function injectTelegramBridgeUI() {
    const acceptBtn = document.getElementById('btnAcceptIncoming');
    const rejectBtn = document.getElementById('btnRejectIncoming');

    async function respondToFriendRequest(actionType) {
      const modal = document.getElementById('incomingModal');
      if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
      }
      const badgeEl = document.getElementById('incomingBadge');
      const senderId = (
        (currentPendingSender && currentPendingSender.id) ||
        (badgeEl ? badgeEl.textContent.trim() : '')
      ).toUpperCase();
      if (!senderId || senderId === 'DOOM-ID') return;

      const senderName = (currentPendingSender && currentPendingSender.name) || "O'yinchi";
      tgState.handledRequests[senderId] = Date.now();

      if (actionType === 'block_1_week') {
        tgState.blockedUsers[senderId] = Date.now() + ONE_WEEK_MS;
      }
      saveLocalBridgeState();
      currentPendingSender = null;

      try {
        await fetchWithTimeout('/api/tg/friend-respond', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            myId: tgState.myId,
            senderId: senderId,
            action: actionType
          })
        }, 5000);
      } catch (e) {}

      if (actionType === 'accept') {
        showBridgeToast(`✅ ${senderName} do'stlar ro'yxatiga qo'shildi!`);
        syncWithServer(false);
      } else if (actionType === 'reject') {
        showBridgeToast(`✕ ${senderName} so'rovi rad etildi.`);
      } else if (actionType === 'block_1_week') {
        showBridgeToast(`🚫 ${senderName} 1 haftaga bloklandi.`);
      }
    }

    if (acceptBtn && !acceptBtn.dataset.tgBound) {
      acceptBtn.dataset.tgBound = '1';
      acceptBtn.addEventListener('click', () => respondToFriendRequest('accept'));
    }

    if (rejectBtn && !rejectBtn.dataset.tgBound) {
      rejectBtn.dataset.tgBound = '1';
      rejectBtn.addEventListener('click', () => respondToFriendRequest('reject'));
    }

    const blockBtn = document.getElementById('btnBlockIncoming1Week');
    if (blockBtn && !blockBtn.dataset.tgBound) {
      blockBtn.dataset.tgBound = '1';
      blockBtn.addEventListener('click', () => respondToFriendRequest('block_1_week'));
    }

    // b) O'zaro Profil Ko'rish va Do'st Taklif Havolasi Modali (#tgMutualProfileModal)
    if (!document.getElementById('tgMutualProfileModal')) {
      const modalWrap = document.createElement('div');
      modalWrap.id = 'tgMutualProfileModal';
      modalWrap.className = 'hidden fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4';
      modalWrap.innerHTML = `
        <div class="bg-slate-950 border-2 border-amber-500/60 rounded-2xl max-w-md w-full overflow-hidden text-center shadow-2xl">
          <div class="bg-gradient-to-r from-amber-600/30 via-amber-500/20 to-slate-900 px-4 py-3 flex items-center justify-between border-b border-amber-500/40">
            <h2 class="text-xs sm:text-sm font-black italic uppercase text-amber-300">🤝 TELEGRAM PROFIL VA DO'STLASHISH</h2>
            <button id="btnCloseTgMutualModal" class="bg-slate-900 border border-slate-700 text-white text-xs font-bold px-3 py-1 rounded-xl">✕ Yopish</button>
          </div>
          <div class="p-4 space-y-3.5">
            <div class="grid grid-cols-2 gap-2.5">
              <div class="bg-slate-900/90 border border-emerald-500/50 rounded-xl p-3 flex flex-col items-center">
                <span class="text-[9px] font-extrabold uppercase text-emerald-400 bg-emerald-950 px-2 py-0.5 rounded-full">Sizning Profilingiz</span>
                <div class="w-12 h-12 rounded-full bg-emerald-900/40 border-2 border-emerald-400 flex items-center justify-center text-2xl my-2">🛡️</div>
                <div id="tgBridgeMyName" class="font-black text-xs text-white truncate w-full">Sardor_UZ</div>
                <div id="tgBridgeMyId" class="font-mono text-[10px] text-amber-400">DOOM-4886</div>
                <div id="tgBridgeMyElo" class="text-[10px] font-bold text-slate-300 mt-1">🏆 1000 ELO</div>
              </div>
              <div class="bg-slate-900/90 border border-sky-400/60 rounded-xl p-3 flex flex-col items-center">
                <span class="text-[9px] font-extrabold uppercase text-sky-300 bg-sky-950 px-2 py-0.5 rounded-full">Taklif Egasi</span>
                <div class="w-12 h-12 rounded-full bg-sky-900/40 border-2 border-sky-400 flex items-center justify-center text-2xl my-2">🦅</div>
                <div id="tgBridgeOtherName" class="font-black text-xs text-white truncate w-full">@Friend</div>
                <div id="tgBridgeOtherId" class="font-mono text-[10px] text-amber-400">DOOM-0000</div>
                <div id="tgBridgeOtherElo" class="text-[10px] font-bold text-slate-300 mt-1">🏆 1100 ELO</div>
              </div>
            </div>
            <div id="tgBridgeMutualStatus" class="bg-zinc-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-amber-200 font-semibold">
              Do'stlashish tugmasini bossangiz, ushbu o'yinchiga darhol bildirishnoma boradi!
            </div>
            <button id="btnSendMutualFriendReq" class="w-full bg-gradient-to-r from-amber-600 to-yellow-500 text-slate-950 font-black italic text-sm py-3 px-5 rounded-xl shadow-xl transition active:scale-95">
              🤝 DO'STLASHISH SO'ROVINI YUBORISH
            </button>
          </div>
        </div>
      `;
      document.body.appendChild(modalWrap);

      document.getElementById('btnCloseTgMutualModal').addEventListener('click', () => {
        modalWrap.classList.add('hidden');
      });

      const DEFAULT_REQ_BTN = "🤝 DO'STLASHISH SO'ROVINI YUBORISH";
      document.getElementById('btnSendMutualFriendReq').addEventListener('click', async () => {
        if (!currentPreviewProfile) return;
        const statusEl = document.getElementById('tgBridgeMutualStatus');
        const btn = document.getElementById('btnSendMutualFriendReq');
        btn.disabled = true;
        btn.textContent = '⏳ Yuborilmoqda...';
        let isBlocked = false;

        try {
          const res = await fetchWithTimeout('/api/tg/friend-request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fromId: tgState.myId,
              fromName: tgState.myName,
              fromElo: tgState.elo,
              toId: currentPreviewProfile.id
            })
          }, 6000);
          const data = await res.json().catch(() => ({}));
          if (data && data.error === 'BLOCKED_1_WEEK') {
            isBlocked = true;
            statusEl.textContent = [
              `🚫 ${currentPreviewProfile.name} sizni 1 haftaga bloklagan `,
              `(${data.remDays || 7} kun qoldi). Qayta yuborib bo'lmaydi!`
            ].join('');
            statusEl.className = 'bg-red-950 border border-red-500 rounded-xl px-3 py-2 text-xs text-red-200 font-bold';
            btn.textContent = '🚫 1 HAFTAGA BLOKLANGAN';
            return;
          }
          if (!res.ok) {
            showBridgeToast('⚠️ Tarmoq xatosi! Qayta urinib ko\'ring.');
            return;
          }
          modalWrap.classList.add('hidden');
          showBridgeToast(`✅ ${currentPreviewProfile.name} ga do'stlashish so'rovi yuborildi!`);
        } catch (e) {
          showBridgeToast('⚠️ Tarmoq xatosi! Qayta urinib ko\'ring.');
        } finally {
          btn.disabled = false;
          if (!isBlocked) btn.textContent = DEFAULT_REQ_BTN;
        }
      });
    }

    // c) Online oynasidagi Do'stlar bo'limiga "✈️ Telegram Taklif Havolasini Ulashish" tugmasini qo'shish
    const friendInput = document.getElementById('friendIdInput');
    if (friendInput && !document.getElementById('btnShareTgLinkBridge') && !document.getElementById('btnShareTelegramInvite')) {
      const parentBox = friendInput.closest('div')?.parentElement;
      if (parentBox) {
        const shareBar = document.createElement('div');
        shareBar.className = 'grid grid-cols-2 gap-1.5 mt-2';
        shareBar.innerHTML = `
          <button id="btnShareTgLinkBridge" class="bg-sky-600 hover:bg-sky-500 active:scale-95 text-white font-extrabold text-[11px] py-2 px-2.5 rounded-xl flex items-center justify-center gap-1.5 shadow transition">
            <span>✈️</span> <span>Telegramda ulashish</span>
          </button>
          <button id="btnCopyTgLinkBridge" class="bg-slate-800 hover:bg-slate-700 active:scale-95 border border-amber-500/40 text-amber-300 font-bold text-[11px] py-2 px-2.5 rounded-xl flex items-center justify-center gap-1.5 transition">
            <span>🔗</span> <span>Havolani nusxalash</span>
          </button>
        `;
        parentBox.appendChild(shareBar);

        document.getElementById('btnShareTgLinkBridge').addEventListener('click', shareMyInviteLinkOnTelegram);
        document.getElementById('btnCopyTgLinkBridge').addEventListener('click', copyMyInviteLink);
      }
    }
  }

  // Do'st taklif havolasi — @digi_dig_bot Deep-Link
  function buildMyInviteLink() {
    syncFromGameDOM();
    return `https://t.me/digi_dig_bot?start=friend_${encodeURIComponent(tgState.myId)}`;
  }

  function shareMyInviteLinkOnTelegram() {
    const link = buildMyInviteLink();
    const text = `🔥 DIGI DIGI 3D CS o'yinida men bilan do'stlashing! Mening profilim: ${tgState.myName} (${tgState.myId})`;
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    if (window.Telegram && window.Telegram.WebApp && typeof window.Telegram.WebApp.openTelegramLink === 'function') {
      window.Telegram.WebApp.openTelegramLink(shareUrl);
    } else {
      window.open(shareUrl, '_blank');
    }
  }

  function copyMyInviteLink() {
    const link = buildMyInviteLink();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).catch(() => {});
    }
    showBridgeToast('🔗 Do\'st taklif qilish havolasi nusxalandi! Do\'stingizga yuboring.');
  }

  function showBridgeToast(msg) {
    const toastBox = document.getElementById('toastBox');
    const toastMsg = document.getElementById('toastMsg');
    if (toastBox && toastMsg) {
      toastMsg.textContent = msg;
      toastBox.classList.remove('hidden');
      if (_bridgeToastTimer) clearTimeout(_bridgeToastTimer);
      _bridgeToastTimer = setTimeout(() => {
        toastBox.classList.add('hidden');
        _bridgeToastTimer = null;
      }, 3200);
    }
  }

  function showMutualProfileCard(friendData) {
    syncFromGameDOM();
    currentPreviewProfile = friendData;
    document.getElementById('tgBridgeMyName').textContent = tgState.myName;
    document.getElementById('tgBridgeMyId').textContent = tgState.myId;
    document.getElementById('tgBridgeMyElo').textContent = `🏆 ${tgState.elo} ELO`;

    document.getElementById('tgBridgeOtherName').textContent = friendData.name;
    document.getElementById('tgBridgeOtherId').textContent = friendData.id;
    document.getElementById('tgBridgeOtherElo').textContent = `🏆 ${friendData.elo || 1100} ELO`;

    const reqBtn = document.getElementById('btnSendMutualFriendReq');
    if (reqBtn) {
      reqBtn.disabled = false;
      reqBtn.textContent = "🤝 DO'STLASHISH SO'ROVINI YUBORISH";
    }
    const statusEl = document.getElementById('tgBridgeMutualStatus');
    if (statusEl) {
      statusEl.textContent = "Do'stlashish tugmasini bossangiz, ushbu o'yinchiga darhol bildirishnoma boradi!";
      statusEl.className = 'bg-zinc-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-amber-200 font-semibold';
    }

    const modal = document.getElementById('tgMutualProfileModal');
    if (modal) modal.classList.remove('hidden');
  }

  // 6. Bildirishnomalarni har 4 soniyada tekshirish (Real-time Do'stlashish so'rovlari)
  function startNotificationsPolling() {
    setInterval(async () => {
      if (document.hidden || isGameActiveNow() || _notifInFlight) return;
      _notifInFlight = true;
      try {
        const res = await fetchWithTimeout(
          `/api/tg/notifications?myId=${encodeURIComponent(tgState.myId)}`,
          { cache: 'no-store' },
          5000
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data && Array.isArray(data.giftEvents) && data.giftEvents.length > 0) {
          data.giftEvents.forEach(ev => {
            if (typeof showBridgeToast === 'function') {
              const donorName = ev.fromName || "Do'st";
              const gIcon = ev.giftIcon || "🎁";
              const gName = ev.giftName || "Sovg'a";
              const pVal = ev.prestige || 0;
              showBridgeToast(`🎁 ${donorName} sizga ${gIcon} ${gName} sovg'a qildi! (+${pVal} Obro')`);
            }
          });
          syncWithServer(true);
        }

        if (data && Array.isArray(data.requests) && data.requests.length > 0) {
          const req = data.requests[0];

          if (getBlockRemaining(req.fromId)) return;
          if (wasRecentlyHandled(req.fromId)) return;

          currentPendingSender = {
            id: req.fromId,
            name: req.fromName || "O'yinchi",
            elo: req.fromElo || 1050,
            level: req.fromLevel || 1,
            photoUrl: req.fromPhotoUrl || ''
          };
          const modal = document.getElementById('incomingModal');
          const title = document.getElementById('incomingTitle');
          const badge = document.getElementById('incomingBadge');
          const text = document.getElementById('incomingText');
          const icon = document.getElementById('incomingIcon');
          const lvEl = document.getElementById('incomingLevelBadge');

          if (modal && title && badge && text) {
            badge.textContent = req.fromId;
            title.textContent = currentPendingSender.name;
            text.textContent = "🤝 Do'stlik taklifi";
            if (lvEl) lvEl.textContent = 'LV. ' + currentPendingSender.level;

            if (icon) {
              icon.textContent = '';
              const initial = (currentPendingSender.name || "O").trim().charAt(0).toUpperCase() || '👤';
              if (currentPendingSender.photoUrl) {
                const img = document.createElement('img');
                img.src = currentPendingSender.photoUrl;
                img.alt = currentPendingSender.name;
                img.className = 'w-full h-full object-cover';
                img.onerror = function() {
                  if (icon) icon.textContent = initial;
                };
                icon.appendChild(img);
              } else {
                icon.textContent = initial;
              }
            }

            modal.classList.remove('hidden');
            modal.style.display = '';
          }
        }
      } catch (e) {
      } finally {
        _notifInFlight = false;
      }
    }, 4000);
  }

  // 7. Ishga tushirish (Telegram WebApp Init & Load First)
  window.addEventListener('DOMContentLoaded', async () => {
    loadLocalBridgeState();
    injectTelegramBridgeUI();

    const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        if (typeof tg.disableVerticalSwipes === 'function') {
          tg.disableVerticalSwipes();
        }
      } catch (e) {}
      const u = tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user : null;
      if (u) {
        tgState.myTgId = String(u.id);
        tgState.myUsername = u.username || '';
        tgState.myName = (u.first_name ? (u.first_name + (u.last_name ? ' ' + u.last_name : '')) : (u.username ? '@' + u.username : 'TG_Player')).trim();
        tgState.myId = 'DOOM-' + String(u.id).slice(-4).padStart(4, '0');
        tgState.myPhoto = u.photo_url || '';
      }
    }

    applyToGameDOM();

    // 1-QADAM: Dastlab serverdan mavjud ma'lumotlarni yuklab olish (Load First: initLoad=true)
    await syncWithServer(true);

    // Havola orqali kirganlikni tekshirish (?friend_ref=... yoki Telegram start_param)
    const params = new URLSearchParams(window.location.search);
    const startParam = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) ? tg.initDataUnsafe.start_param : '';
    let refId = params.get('friend_ref') || '';
    let refName = params.get('friend_name') || '';
    let refElo = parseInt(params.get('friend_elo') || '1100', 10);

    if (!refId && startParam) {
      refId = startParam.startsWith('friend_') ? startParam.replace('friend_', '') : startParam;
    }

    if (refId && refId.toUpperCase() !== tgState.myId.toUpperCase()) {
      try {
        const r = await fetch(`/api/tg/profile/${encodeURIComponent(refId)}`);
        const prof = r.ok ? await r.json() : null;
        showMutualProfileCard(prof && prof.id ? prof : {
          id: refId.toUpperCase(),
          name: refName || (`@Player_${refId.slice(-4)}`),
          elo: refElo
        });
      } catch (e) {
        showMutualProfileCard({
          id: refId.toUpperCase(),
          name: refName || (`@Player_${refId.slice(-4)}`),
          elo: refElo
        });
      }
    }

    startNotificationsPolling();
    // Har 15 soniyada muntazam sinxronizatsiya (3D jang paytida tarmoq va diskni band qilmaslik uchun pauza qilinadi)
    setInterval(() => {
      if (document.hidden || isGameActiveNow()) return;
      syncWithServer(false);
    }, 15000);
  });

  window.showBridgeToast = showBridgeToast;
  window.tgBridgeRemoveLocalFriend = function(targetId) {
    const cid = String(targetId || '').trim().toUpperCase();
    tgState.friends = (tgState.friends || []).filter(f => String(f.id || '').toUpperCase() !== cid);
    saveLocalBridgeState();
  };

  window.digiSendQuickFriendReq = async function(targetId, targetName) {
    const name = targetName || targetId || "O'yinchi";
    if (targetId && typeof targetId === 'string' && (targetId.startsWith('DOOM-') || targetId.startsWith('TG-') || /^[a-zA-Z0-9_\-]+$/.test(targetId)) && !targetId.toLowerCase().includes('bot')) {
      try {
        const res = await fetchWithTimeout('/api/tg/friend-request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fromId: tgState.myId,
            fromName: tgState.myName,
            fromElo: tgState.elo,
            toId: targetId
          })
        }, 6000);
        const data = await res.json().catch(() => ({}));
        if (data && data.error === 'BLOCKED_1_WEEK') {
          showBridgeToast(`🚫 ${name} sizni 1 haftaga bloklagan (${data.remDays || 7} kun qoldi)`);
          return;
        }
        if (!res.ok) {
          showBridgeToast('⚠️ Tarmoq xatosi! Qayta urinib ko\'ring.');
          return;
        }
        showBridgeToast(`✅ ${name} ga do'stlik so'rovi yuborildi!`);
      } catch (e) {
        showBridgeToast('⚠️ Tarmoq xatosi! Qayta urinib ko\'ring.');
      }
    } else {
      showBridgeToast(`✅ ${name} ga do'stlik so'rovi yuborildi!`);
    }
  };

  window.digiShareMatchScore = function(summaryText) {
    const botUrl = 'https://t.me/digi_dig_bot';
    const text = (summaryText || "🔥 DIGI DIGI — GLOBAL OFFENSIVE jangida ajoyib natija ko'rsatdim! O'yinimizga qo'shiling:").trim();
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(botUrl)}&text=${encodeURIComponent(text)}`;
    if (window.Telegram && window.Telegram.WebApp && typeof window.Telegram.WebApp.openTelegramLink === 'function') {
      window.Telegram.WebApp.openTelegramLink(shareUrl);
    } else {
      window.open(shareUrl, '_blank');
    }
  };
})();
