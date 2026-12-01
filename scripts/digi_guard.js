'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const IS_STAGED = args.has('--staged');
const NOTIFY_ON_FAIL = args.has('--notify-on-fail');
const NOTIFY_ALWAYS = args.has('--notify');

const JS_FILES = [
  'server.js',
  'mp_engine.js',
  'tournament_engine.js',
  'mp-client.js',
  'tournament-ui.js',
  'gifts-catalog.js',
  'gifts-ui.js',
  'weekly-champion.js',
  'telegram-bridge.js',
  'sfx-engine.js',
  'scripts/digi_guard.js'
];

const PUBLIC_SYNC_FILES = [
  'index.html',
  'mp-client.js',
  'tournament-ui.js',
  'gifts-catalog.js',
  'gifts-ui.js',
  'weekly-champion.js',
  'telegram-bridge.js',
  'sfx-engine.js'
];

function sha256File(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
}

function getStagedBlobHash(relPath) {
  try {
    const out = execFileSync('git', ['ls-files', '-s', '--', relPath], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    if (!out) return null;
    const parts = out.split(/\s+/);
    return parts[1] || null;
  } catch (_) {
    return null;
  }
}

function getStagedFilesSet() {
  try {
    const out = execFileSync('git', ['diff', '--cached', '--name-only'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    return new Set(out ? out.split(/\r?\n/) : []);
  } catch (_) {
    return new Set();
  }
}

function checkJsSyntax() {
  const details = [];
  let failed = false;
  for (const rel of JS_FILES) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      failed = true;
      details.push(`${rel}: fayl topilmadi`);
      continue;
    }
    try {
      execFileSync(process.execPath, ['-c', full], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      failed = true;
      const errMsg = String(err.stderr || err.message || 'Sintaksis xatosi').trim().split(/\r?\n/).slice(0, 4).join(' | ');
      details.push(`${rel}: ${errMsg}`);
    }
  }
  return {
    name: '1. JS Sintaksis (node -c)',
    status: failed ? 'FAIL' : 'PASS',
    summary: failed ? `${details.length} ta faylda sintaksis xatosi` : `${JS_FILES.length} ta JS fayl toza`,
    details
  };
}

function checkInlineScripts(html) {
  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  const details = [];
  let count = 0;
  let failed = false;
  let match;
  while ((match = scriptRe.exec(html)) !== null) {
    count++;
    const prefixLines = html.slice(0, match.index).split(/\r?\n/).length;
    try {
      new vm.Script(match[1], { filename: `index.html:inline-${count} (start L${prefixLines})` });
    } catch (err) {
      failed = true;
      details.push(`Inline script #${count} (L${prefixLines}): ${err.message}`);
    }
  }
  if (count === 0) {
    failed = true;
    details.push('index.html ichida inline <script> topilmadi');
  }
  return {
    name: '2. index.html Inline <script> (vm.Script)',
    status: failed ? 'FAIL' : 'PASS',
    summary: failed ? `${details.length} ta xato` : `${count} ta inline <script> blok toza`,
    details
  };
}

function checkPublicSync() {
  const details = [];
  let failed = false;
  const stagedSet = IS_STAGED ? getStagedFilesSet() : new Set();

  for (const rel of PUBLIC_SYNC_FILES) {
    const pubRel = `public/${rel}`;
    const hRoot = sha256File(rel);
    const hPub = sha256File(pubRel);
    if (!hRoot || !hPub || hRoot !== hPub) {
      failed = true;
      details.push(`${rel} != ${pubRel} (disk SHA-256 mos emas)`);
      continue;
    }
    if (IS_STAGED && (stagedSet.has(rel) || stagedSet.has(pubRel))) {
      const idxRoot = getStagedBlobHash(rel);
      const idxPub = getStagedBlobHash(pubRel);
      if (!idxRoot || !idxPub || idxRoot !== idxPub) {
        failed = true;
        details.push(`${rel} va ${pubRel} git stage (index) da bir xil emas — ikkalasini ham git add qiling`);
      }
    }
  }
  return {
    name: '3. public/ 1:1 SHA-256 Sinxronizatsiya',
    status: failed ? 'FAIL' : 'PASS',
    summary: failed ? `${details.length} ta nomuvofiqlik` : `${PUBLIC_SYNC_FILES.length} ta juftlik 100% mos`,
    details
  };
}

function countGameViewBlur(lines) {
  let blurInHtml = 0;
  let inGameView = false;
  let divDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 380) continue;
    if (/id=["']gameView["']/.test(l)) {
      inGameView = true;
      divDepth = 0;
    }
    if (inGameView) {
      divDepth += (l.match(/<div\b/gi) || []).length;
      divDepth -= (l.match(/<\/div>/gi) || []).length;
      const stripped = l.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
      if (/\bbackdrop-blur\b|backdrop-filter\s*:/i.test(stripped)) {
        blurInHtml++;
      }
      if (divDepth <= 0) {
        inGameView = false;
      }
    }
  }

  let blurInCss = 0;
  const fullHtml = lines.join('\n');
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let sm;
  while ((sm = styleRe.exec(fullHtml)) !== null) {
    const css = sm[1].replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let rm;
    while ((rm = ruleRe.exec(css)) !== null) {
      if (/#gameView\b/.test(rm[1]) && /backdrop-filter\s*:/i.test(rm[2])) {
        blurInCss++;
      }
    }
  }

  return blurInHtml + blurInCss;
}

function checkZeroBreakageAndFps(html) {
  const lines = html.split(/\r?\n/);
  const details = [];
  let failed = false;

  if (lines.length < 10000) {
    failed = true;
    details.push(`index.html qisqargan: ${lines.length} qator (< 10000)`);
  }

  for (const key of ['fpsWeaponImg', 'swatAtlasURI', 'swatRigDataURI']) {
    const line = lines.find(l => l.includes(key));
    if (!line || line.length < 10000 || !line.includes('data:')) {
      failed = true;
      details.push(`Og'ir Base64 aktiv buzilgan yoki topilmadi: ${key}`);
    }
  }

  const diffArgs = IS_STAGED ? ['diff', '--cached', '--unified=0'] : ['diff', '--unified=0'];
  let longDiffCount = 0;
  try {
    const diffOut = execFileSync('git', diffArgs, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    for (const dl of diffOut.split(/\r?\n/)) {
      if ((dl.startsWith('+') || dl.startsWith('-')) && !dl.startsWith('+++') && !dl.startsWith('---')) {
        if (dl.slice(1).length > 380) longDiffCount++;
      }
    }
  } catch (_) {}
  if (longDiffCount > 0) {
    failed = true;
    details.push(`LONG_DIFF_LINES_OVER_380: ${longDiffCount} (> 0)`);
  }

  const gameViewBlur = countGameViewBlur(lines);
  if (gameViewBlur !== 0) {
    failed = true;
    details.push(`BACKDROP_BLUR_IN_GAMEVIEW: ${gameViewBlur} (!== 0)`);
  }

  let pointLightCount = 0;
  let shadowMapTrue = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 380) continue;
    const codeOnly = l.replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const plMatches = codeOnly.match(/new\s+THREE\.PointLight\b/g);
    if (plMatches) pointLightCount += plMatches.length;
    if (/shadowMap\.enabled\s*=\s*true\b/.test(codeOnly)) shadowMapTrue++;
  }
  if (pointLightCount > 5) {
    failed = true;
    details.push(`POINT_LIGHT_COUNT: ${pointLightCount} (> 5)`);
  }
  if (shadowMapTrue > 0) {
    failed = true;
    details.push(`shadowMap.enabled = true topildi: ${shadowMapTrue} ta`);
  }

  // 1-Modul qoidalari (WebGL context recovery, Software WebGL himoyasi, shartli antialias)
  if (!/webglcontextlost/i.test(html)) {
    failed = true;
    details.push('index.html da webglcontextlost tiklash hodisasi topilmadi');
  }
  if (!/failIfMajorPerformanceCaveat/i.test(html) || !/MeshLambertMaterial/.test(html)) {
    failed = true;
    details.push('index.html da failIfMajorPerformanceCaveat yoki MeshLambertMaterial himoyasi topilmadi');
  }
  const initEngineMatch = html.match(/function\s+initThreeEngine\s*\(\)\s*\{([\s\S]*?)threeRenderer\.toneMapping\s*=/);
  if (!initEngineMatch || /antialias\s*:\s*true\b/.test(initEngineMatch[1]) || !/antialias\s*:\s*_useAA\b/.test(initEngineMatch[1])) {
    failed = true;
    details.push('initThreeEngine ichida antialias qattiq true emas, antialias: _useAA bo\'lishi shart');
  }

  // 2-Modul qoidalari (chang o'chirilgani, inst VRAM, chiroq keshi, M67 himoyasi, tekstura keshi)
  if (/\bdustSystem\b/.test(html)) {
    failed = true;
    details.push('index.html da o\'chirilgan dustSystem (chang zarralari) qayta topildi');
  }
  if (!/_owned\.push\(\s*inst\s*\)/.test(html)) {
    failed = true;
    details.push('addInstancedBatch ichida _owned.push(inst) topilmadi');
  }
  if (!/\b_lanternTopIdx\b/.test(html)) {
    failed = true;
    details.push('index.html da _lanternTopIdx keshlangan chiroq saralashi topilmadi');
  }
  if (!/!_m67Assets\.bodyGeo\b/.test(html)) {
    failed = true;
    details.push('index.html da !_m67Assets.bodyGeo himoyasi topilmadi');
  }
  if (!/\b_cachedMazeTextures\b/.test(html)) {
    failed = true;
    details.push('index.html da _cachedMazeTextures tekstura keshi topilmadi');
  }

  // 3-Modul qoidalari (2D overlay zero-allocation pool, HP<=30 kesh, minimap kesh, hidden-tab himoyasi)
  if (!/\b_visFighterPool\b/.test(html)) {
    failed = true;
    details.push('index.html da _visFighterPool (2D overlay zero-allocation pool) topilmadi');
  }
  if (!/\b_lowHpGrad\b/.test(html)) {
    failed = true;
    details.push('index.html da _lowHpGrad (HP<=30 gradyent keshi) topilmadi');
  }
  if (!/\b_minimapBgCanvas\b/.test(html)) {
    failed = true;
    details.push('index.html da _minimapBgCanvas (statik minimap offscreen keshi) topilmadi');
  }
  const gameLoopMatch = html.match(/function\s+gameLoop\s*\(\s*now\s*\)\s*\{([\s\S]*?)render3DScene\s*\(/);
  if (!gameLoopMatch || !/document\.hidden/.test(gameLoopMatch[1])) {
    failed = true;
    details.push('gameLoop ichida document.hidden pauza himoyasi topilmadi');
  }

  // 4-Modul qoidalari (0-alloc visibility, 2D DDA hasLineOfSight, dead-action & _muzzleLightTimer)
  if (!/const\s+_VIS_CLEAR\b/.test(html)) {
    failed = true;
    details.push('index.html da const _VIS_CLEAR (0-allocation visibility) topilmadi');
  }
  const losMatch = html.match(/function\s+hasLineOfSight\s*\([^)]*\)\s*\{([\s\S]*?)function\s+findNextStepBFS/);
  if (!losMatch || /checkVisibilityAndWallbang/.test(losMatch[1]) || !/\btDeltaX\b/.test(losMatch[1])) {
    failed = true;
    details.push('hasLineOfSight da 2D DDA (tDeltaX) va checkVisibilityAndWallbang yo\'qligi shart');
  }
  const fireMatch = html.match(/function\s+fireWeapon\s*\(\)\s*\{([\s\S]*?)function\s+checkMatchWinCondition/);
  if (!fireMatch || !/player\.health\s*<=\s*0/.test(fireMatch[1]) || !/_muzzleLightTimer/.test(fireMatch[1])) {
    failed = true;
    details.push('fireWeapon da player.health <= 0 himoyasi va _muzzleLightTimer topilmadi');
  }

  // 5-Modul qoidalari (_cachedLosMap, _tmpColOut, _lowHpBannerEl, _proxAlertEl)
  if (!/\b_cachedLosMap\b/.test(html)) {
    failed = true;
    details.push('index.html da _cachedLosMap (bot-to-bot LOS keshi) topilmadi');
  }
  if (!/\b_tmpColOut\b/.test(html)) {
    failed = true;
    details.push('index.html da _tmpColOut (0-alloc kolliziya keshi) topilmadi');
  }
  if (!/\b_lowHpBannerEl\b/.test(html) || !/\b_proxAlertEl\b/.test(html)) {
    failed = true;
    details.push('index.html da _lowHpBannerEl yoki _proxAlertEl DOM keshi topilmadi');
  }

  // 6-Modul qoidalari (0-alloc BFS, _cachedSensVal, _weaponMags, dublikat joystik himoyasi)
  if (!/\b_bfsVisited\b/.test(html)) {
    failed = true;
    details.push('index.html da _bfsVisited (0-allocation BFS) topilmadi');
  }
  if (!/\b_cachedSensVal\b/.test(html)) {
    failed = true;
    details.push('index.html da _cachedSensVal (sezgirlik keshi) topilmadi');
  }
  if (!/\b_weaponMags\b/.test(html)) {
    failed = true;
    details.push('index.html da _weaponMags (qurol almashtirishda o\'q himoyasi) topilmadi');
  }
  if (/joystickZone\.addEventListener\(\s*['"]pointermove['"]/.test(html)) {
    failed = true;
    details.push('index.html da dublikat joystickZone pointermove tinglovchisi topildi');
  }

  // 7-Modul qoidalari (ovoz saqlash, 0-sizishli sandiq tovushlari, o'lik kod yo'qligi, sfx-engine)
  if (!/\bLS_SOUND_ENABLED\b/.test(html) || !/\btriggerCleanTone\b/.test(html)) {
    failed = true;
    details.push('index.html da LS_SOUND_ENABLED yoki triggerCleanTone topilmadi');
  }
  if (/\bmakeDistortionCurve\b/.test(html)) {
    failed = true;
    details.push('index.html da o\'chirilgan makeDistortionCurve o\'lik kodi qayta topildi');
  }
  const sfxPath = path.join(ROOT, 'sfx-engine.js');
  const sfxCode = fs.existsSync(sfxPath) ? fs.readFileSync(sfxPath, 'utf8') : '';
  if (!/\bfailedAtMap\b/.test(sfxCode) || !/\bweaponsPreloaded\b/.test(sfxCode) ||
      !/\bactiveRadioGain\b/.test(sfxCode) || !/\bresetVoiceWatchdog\b/.test(sfxCode)) {
    failed = true;
    details.push('sfx-engine.js da failedAtMap/weaponsPreloaded/activeRadioGain/resetVoiceWatchdog himoyasi to\'liq emas');
  }

  // AK-47 yagona qurol va haqiqiy SFX qoidalari
  const wepMatch = html.match(/const\s+WEAPONS\s*=\s*\[([\s\S]*?)\];/);
  if (!wepMatch || !/AK-47 KALASHNIKOV/.test(wepMatch[1]) ||
      /M4A1-S|XM1014|USP-S/.test(wepMatch[1])) {
    failed = true;
    details.push('index.html WEAPONS blokida faqat AK-47 KALASHNIKOV qolishi shart');
  }
  if (fireMatch && /playSound\s*\(\s*['"]shell_drop['"]/.test(fireMatch[1])) {
    failed = true;
    details.push('fireWeapon() ichida otishdagi shell_drop olib tashlanishi shart');
  }
  if (!/ak47\.mp3\?v=3/.test(sfxCode) || !/headshot\.mp3/.test(sfxCode) ||
      /(?:m4a1|shotgun|usps)\.mp3/.test(sfxCode)) {
    failed = true;
    details.push('sfx-engine.js da faqat ak47.mp3?v=3 va headshot.mp3 ruxsat etilgan');
  }

  // 8-Modul qoidalari (MP AK-47 anti-cheat, 404/unload, dead NetGraph, atomik DB)
  const readCode = f => {
    const fp = path.join(ROOT, f);
    return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
  };
  const srvCode = readCode('server.js');
  if (!/\bflushDbAtomic\b/.test(srvCode) || !/\bDB_TMP_FILE\b/.test(srvCode) ||
      !/\bcheckedAt\b/.test(srvCode)) {
    failed = true;
    details.push('server.js da flushDbAtomic/DB_TMP_FILE/checkedAt himoyasi topilmadi');
  }
  const mpEng = readCode('mp_engine.js');
  if (!/maxDmg:\s*48\b/.test(mpEng) || !/playerRoom\.delete\(\s*expPid\s*\)/.test(mpEng)) {
    failed = true;
    details.push('mp_engine.js da AK-47 TOUR_WEAPON_SPECS yoki playerRoom.delete(expPid) yo\'q');
  }
  const mpCli = readCode('mp-client.js');
  if (!/r\.status\s*===\s*404/.test(mpCli) || !/\b_lastRoomUiSig\b/.test(mpCli) ||
      !/\bpagehide\b/.test(mpCli)) {
    failed = true;
    details.push('mp-client.js da 404/_lastRoomUiSig/pagehide himoyasi to\'liq emas');
  }
  const tgBr = readCode('telegram-bridge.js');
  if (/\binitNetGraphTelemetry\b/.test(tgBr) || !/\bsyncWithServerUnload\b/.test(tgBr) ||
      !/\b_notifInFlight\b/.test(tgBr)) {
    failed = true;
    details.push('telegram-bridge.js da syncWithServerUnload/_notifInFlight yoki o\'lik kod xatosi');
  }
  if (!/\bfindCombatantById\b/.test(html) || !/isRemoteMp:\s*true\b/.test(html)) {
    failed = true;
    details.push('index.html da findCombatantById yoki isRemoteMp: true topilmadi');
  }

  // 9A-Modul qoidalari (API sync himoyasi, DB tozalash, Telegram HTML escape, atomik turnir DB)
  if (!/\bsanitizeClientSyncStats\b/.test(srvCode) || !/\bsanitizeHttpUrl\b/.test(srvCode) ||
      !/\bpruneDbEvents\b/.test(srvCode) || !/\bINVALID_CURRENCY\b/.test(srvCode) ||
      !/escapeHtml\(\s*firstName\s*\)/.test(srvCode)) {
    failed = true;
    details.push('server.js da 9A xavfsizlik tekshiruvlari (sync/prune/currency/escapeHtml) to\'liq emas');
  }
  const tourEng = readCode('tournament_engine.js');
  if (!/\bflushTourDbAtomic\b/.test(tourEng) || !/\bTOUR_DB_TMP_FILE\b/.test(tourEng) ||
      !/\bALREADY_PAID\b/.test(tourEng) || !/\bflushSync\b/.test(tourEng)) {
    failed = true;
    details.push('tournament_engine.js da atomik DB yoki ALREADY_PAID/flushSync himoyasi topilmadi');
  }

  // 9B-Modul qoidalari (Frontend XSS, listener sizishi va fetch timeout)
  const giftsUi = readCode('gifts-ui.js');
  if (!/\bescHtml\b/.test(giftsUi) || !/\bsafeImgUrl\b/.test(giftsUi) ||
      !/\bfetchWithTimeout\b/.test(giftsUi) || !/\b_digiDragBound\b/.test(giftsUi)) {
    failed = true;
    details.push('gifts-ui.js da 9B himoyalari (escHtml/safeImgUrl/fetchWithTimeout/_digiDragBound) topilmadi');
  }
  const tourUi = readCode('tournament-ui.js');
  if (!/\bfetchWithTimeout\b/.test(tourUi) || !/\b_tourToastTimer\b/.test(tourUi)) {
    failed = true;
    details.push('tournament-ui.js da 9B himoyalari (fetchWithTimeout/_tourToastTimer) topilmadi');
  }
  const weeklyUi = readCode('weekly-champion.js');
  if (!/\b_weeklyChampInFlight\b/.test(weeklyUi) || /onerror="this\.parentNode\.innerHTML/.test(weeklyUi)) {
    failed = true;
    details.push('weekly-champion.js da _weeklyChampInFlight yo\'q yoki inline onerror saqlanib qolgan');
  }

  // 10-Modul qoidalari (HTML tag-pair, fetch timeout, reyting poyga, 3D sandiq vis/taymerlar)
  if (!/\bdigiFetchWithTimeout\b/.test(html) || !/\bsafeLobbyImgUrl\b/.test(html) ||
      !/\b_rtReqSeq\b/.test(html) || !/\bcancelBonusSpinTimers\b/.test(html) ||
      !/\b_digiCaseVisBound\b/.test(html)) {
    failed = true;
    details.push('index.html da 10-modul himoyalari topilmadi');
  }
  const caseLoopIdx = html.indexOf('function renderCase3DLoop()');
  const caseLoopEnd = caseLoopIdx >= 0
    ? html.indexOf('requestAnimationFrame(renderCase3DLoop);', caseLoopIdx)
    : -1;
  const caseLoopBody = (caseLoopIdx >= 0 && caseLoopEnd > caseLoopIdx)
    ? html.slice(caseLoopIdx, caseLoopEnd)
    : '';
  if (!caseLoopBody || /getComputedStyle\(\s*modal\s*\)/.test(caseLoopBody)) {
    failed = true;
    details.push('renderCase3DLoop ichida getComputedStyle(modal) qolib ketgan');
  }

  // 11-Modul qoidalari (statik allowlist, webhook secret, rate-limit, timeout, Uzum sniper himoyasi)
  if (/express\.static\(\s*__dirname\s*\)/.test(srvCode)) {
    failed = true;
    details.push('server.js da xavfli express.static(__dirname) qayta ochilgan');
  }
  if (!/\bTG_WEBHOOK_SECRET\b/.test(srvCode) || !/\bisValidSecretHeader\b/.test(srvCode) ||
      !/\bapiRateLimit\b/.test(srvCode) || !/\bTG_API_TIMEOUT\b/.test(srvCode) ||
      !/\bINVALID_JSON\b/.test(srvCode) || !/X-Content-Type-Options/.test(srvCode)) {
    failed = true;
    details.push('server.js da 11-modul xavfsizlik qoidalari to\'liq emas');
  }
  const uzumCode = readCode('uzum_sniper_service.js');
  if (!/\bflushProductsAtomic\b/.test(uzumCode) || !/\bescUzumHtml\b/.test(uzumCode) ||
      !/\bUZUM_TIMEOUT\b/.test(uzumCode) ||
      !/callback_query[\s\S]{0,600}UZUM_ADMIN_ID/.test(uzumCode)) {
    failed = true;
    details.push('uzum_sniper_service.js da 11-modul himoyalari to\'liq emas');
  }
  const tokenRe = /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/;
  if (tokenRe.test(srvCode) || tokenRe.test(uzumCode)) {
    failed = true;
    details.push('Ochiq bot tokeni topildi: server.js yoki uzum_sniper_service.js');
  }

  return {
    name: '4. 60 FPS va Zero-Breakage Qoidalari',
    status: failed ? 'FAIL' : 'PASS',
    summary: failed
      ? `${details.length} ta qoidabuzarlik`
      : [
          `Qator: ${lines.length}, Base64: 3/3, Diff>380: 0, Blur: 0,`,
          `PointLight: ${pointLightCount}, Shadow: 0, Mod1/2/3/4/5/6/7/8/9A/9B/10/11: OK`
        ].join(' '),
    details
  };
}

function checkEslint() {
  const eslintBin = path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');
  const targets = [...JS_FILES, 'index.html'];
  let rawOut = '';
  try {
    rawOut = execFileSync(process.execPath, [eslintBin, '--format', 'json', ...targets], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    if (err.stdout) {
      rawOut = err.stdout;
    } else {
      return {
        name: '5. ESLint Tekshiruvi',
        status: 'FAIL',
        summary: 'ESLint ishga tushmadi',
        details: [String(err.stderr || err.message || 'Noma\'lum xato').trim()]
      };
    }
  }

  const results = JSON.parse(rawOut || '[]');
  let errTotal = 0;
  let warnTotal = 0;
  const errLines = [];
  const warnLines = [];

  for (const r of results) {
    const rel = path.relative(ROOT, r.filePath).replace(/\\/g, '/');
    for (const m of r.messages || []) {
      const lineStr = `${rel}:${m.line || 0} [${m.ruleId || 'parse'}] ${m.message}`;
      if (m.severity === 2) {
        errTotal++;
        errLines.push(lineStr);
      } else if (m.severity === 1) {
        warnTotal++;
        warnLines.push(lineStr);
      }
    }
  }

  const status = errTotal > 0 ? 'FAIL' : (warnTotal > 0 ? 'WARN' : 'PASS');
  return {
    name: '5. ESLint Tekshiruvi',
    status,
    summary: `${errTotal} ta error, ${warnTotal} ta warning`,
    details: [...errLines, ...warnLines].slice(0, 30)
  };
}

async function checkStylelint(html) {
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  const blocks = [];
  let m;
  while ((m = styleRe.exec(html)) !== null) {
    const filtered = m[1].split(/\r?\n/).filter(l => l.length <= 380).join('\n');
    blocks.push(filtered);
  }
  const cssCode = blocks.join('\n\n');
  if (!cssCode.trim()) {
    return {
      name: '6. Stylelint CSS Tekshiruvi',
      status: 'PASS',
      summary: 'CSS bloklar topilmadi',
      details: []
    };
  }

  const mod = await import('stylelint');
  const stylelint = mod.default || mod;
  const res = await stylelint.lint({
    code: cssCode,
    configFile: path.join(ROOT, '.stylelintrc.json')
  });

  const warnings = (res.results && res.results[0] && res.results[0].warnings) || [];
  const errDetails = [];
  const warnDetails = [];
  for (const w of warnings) {
    const txt = `index.html <style> L${w.line || 0}: [${w.rule}] ${w.text}`;
    if (w.severity === 'error') errDetails.push(txt);
    else warnDetails.push(txt);
  }

  const status = (res.errored || errDetails.length > 0) ? 'FAIL' : (warnDetails.length > 0 ? 'WARN' : 'PASS');
  return {
    name: '6. Stylelint CSS Tekshiruvi',
    status,
    summary: `${errDetails.length} ta error, ${warnDetails.length} ta warning`,
    details: [...errDetails, ...warnDetails].slice(0, 30)
  };
}

function checkHtmlHint(html) {
  const { HTMLHint } = require('htmlhint');
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.htmlhintrc'), 'utf8'));
  const messages = HTMLHint.verify(html, cfg) || [];
  const failDetails = messages.map(m => {
    const ruleId = (m.rule && m.rule.id) || 'htmlhint';
    return `index.html:${m.line || 0}:${m.col || 0} [${ruleId}] ${m.message}`;
  });

  const status = failDetails.length > 0 ? 'FAIL' : 'PASS';
  return {
    name: '7. HTMLHint Tekshiruvi',
    status,
    summary: `${failDetails.length} ta xato, 0 ta warning`,
    details: failDetails.slice(0, 30)
  };
}

function buildMarkdownReport(results) {
  const nowStr = new Date().toISOString();
  const hasFail = results.some(r => r.status === 'FAIL');
  let md = `# DIGI GUARD TEKSHIRUV HISOBOTI (${hasFail ? 'FAIL — BLOKLANDI' : 'PASS'})\n\n`;
  md += `- **Vaqt:** ${nowStr}\n`;
  md += `- **Rejim:** ${IS_STAGED ? 'Git Pre-Commit (--staged)' : 'Qo\'lda tekshiruv'}\n\n`;

  for (const r of results) {
    const icon = r.status === 'PASS' ? '✅' : (r.status === 'WARN' ? '⚠️' : '❌');
    md += `## ${icon} ${r.name} — ${r.status}\n`;
    md += `- **Xulosa:** ${r.summary}\n`;
    for (const d of r.details) {
      md += `  - ${d}\n`;
    }
    md += '\n';
  }
  return md;
}

function sendBotAlert(results) {
  const sendScript = path.join(os.homedir(), '.antigravity', 'send_to_ag_bot.js');
  if (!fs.existsSync(sendScript)) {
    console.warn('[digi_guard] Ogohlantirish: send_to_ag_bot.js topilmadi:', sendScript);
    return;
  }
  const alertPath = path.join(ROOT, 'digi_guard_alert.md');
  const hasFail = results.some(r => r.status === 'FAIL');
  const title = hasFail
    ? '🚨 DIGI GUARD XATO ANIQLADI (Commit bloklandi)'
    : '🛡️ DIGI GUARD tekshiruv hisoboti (PASS)';
  fs.writeFileSync(alertPath, buildMarkdownReport(results), 'utf8');
  try {
    execFileSync(process.execPath, [sendScript, alertPath, title], {
      cwd: ROOT,
      stdio: 'inherit'
    });
  } catch (err) {
    console.error('[digi_guard] Telegramga yuborishda xato:', err.message);
  }
}

async function main() {
  const htmlPath = path.join(ROOT, 'index.html');
  const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';

  const results = [
    checkJsSyntax(),
    checkInlineScripts(html),
    checkPublicSync(),
    checkZeroBreakageAndFps(html),
    checkEslint(),
    await checkStylelint(html),
    checkHtmlHint(html)
  ];

  console.log('\n=== DIGI GUARD (Oltin 8-talik + 60 FPS Nazorati) ===');
  for (const r of results) {
    const tag = r.status === 'PASS' ? '[PASS]' : (r.status === 'WARN' ? '[WARN]' : '[FAIL]');
    console.log(`${tag} ${r.name}: ${r.summary}`);
    for (const d of r.details) {
      console.log(`       -> ${d}`);
    }
  }

  const hasFail = results.some(r => r.status === 'FAIL');
  if ((hasFail && NOTIFY_ON_FAIL) || NOTIFY_ALWAYS) {
    sendBotAlert(results);
  }

  if (hasFail) {
    console.error('\n[DIGI GUARD] Xato topildi! Tuzatmaguncha commit/deploy taqiqlanadi.\n');
    process.exit(1);
  }
  console.log('\n[DIGI GUARD] Barcha tekshiruvlar muvaffaqiyatli o\'tdi (Exit 0).\n');
  process.exit(0);
}

main().catch(err => {
  console.error('[DIGI GUARD] Kutilmagan xato:', err);
  process.exit(1);
});
