/* VideoMerger PWA — 메인 앱 로직 (Swift Playgrounds v45 ContentView/ContentActions 이식) */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const uuid = window.VMHistory.uuid;

  const PRESETS = [
    { raw: '720p (1280x720)', short: '720p', w: 1280, h: 720, mbPerSec: 1.0, bitrate: 2500000 },
    { raw: '1080p (1920x1080)', short: '1080p', w: 1920, h: 1080, mbPerSec: 2.1, bitrate: 5000000 },
    { raw: '세로형 (1080x1920)', short: '세로형', w: 1080, h: 1920, mbPerSec: 2.0, bitrate: 5000000 },
  ];
  const LS = { theme: 'VM_theme', preset: 'VM_presetRaw', cache: 'VM_cacheVideosEnabled' };
  const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'ts', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg', 'wmv', 'flv'];

  /* ----------------------------- 상태 ----------------------------- */

  const state = {
    items: [], // {id, file, title, duration, width, height, fileSizeMB, thumbnail, missing, cachedName}
    insertAfterIndex: null,
    isMerging: false,
    mergeStart: 0,
    mergeTimer: null,
    progress: { progress: 0, elapsedSeconds: 0, estimatedRemainingSeconds: null, processedMB: 0, estimatedTotalMB: 0, modeLabel: '' },
    notice: '',
    engineLoading: null,
    output: null, // {blob, url, ext, baseName}
    preset: PRESETS[1],
    theme: 'system', // system | light | dark
    cacheVideosEnabled: true,
    records: [],
    cacheSizeMB: 0,
    backupText: null,
    previewUrl: null,
    seqCount: 0,
  };

  /* ----------------------------- 유틸 ----------------------------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clockText(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const p2 = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${h}:${p2(m)}:${p2(sec)}`;
    return `${p2(m)}:${p2(sec)}`;
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const p2 = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${h}:${p2(m)}:${p2(sec)}`;
    return `${p2(m)}:${p2(sec)}`;
  }

  function formatBytesMB(bytes) {
    return (bytes || 0) / (1024 * 1024);
  }

  function totalSourceMB() {
    return state.items.reduce((s, it) => s + (it.fileSizeMB || 0), 0);
  }

  function nextSeq() {
    state.seqCount = (state.seqCount || 0) + 1;
    return state.seqCount;
  }

  function totalDurationSec() {
    return state.items.reduce((s, it) => s + (it.duration || 0), 0);
  }

  function estimatedOutputMB() {
    const src = totalSourceMB();
    if (src <= 0) return 0;
    const bitrateEst = totalDurationSec() * state.preset.mbPerSec;
    return Math.max(1.0, src * 0.65 + bitrateEst * 0.35);
  }

  function missingCount() {
    return state.items.filter((it) => it.missing).length;
  }

  function fmtHistDate(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '--/-- --:--';
    const p2 = (n) => String(n).padStart(2, '0');
    return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  function toast(message, ms) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('show'), ms || 2800);
  }

  /* ----------------------------- 다이얼로그 ----------------------------- */

  const dialogModal = $('dialogModal');
  let dialogActions = [];

  function openDialog(opts) {
    $('dialogTitle').textContent = opts.title || '';
    $('dialogMessage').textContent = opts.message || '';
    const box = $('dialogActions');
    box.innerHTML = '';
    dialogActions = opts.actions || [{ label: '확인', primary: true }];
    dialogActions.forEach((act, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = act.label;
      b.dataset.dialogAction = String(i);
      if (act.primary) b.classList.add('primary');
      if (act.destructive) b.classList.add('destructive');
      box.appendChild(b);
    });
    dialogModal.hidden = false;
    const first = box.querySelector('button.primary, button.destructive');
    if (first) first.focus();
  }

  function closeDialog() {
    dialogModal.hidden = true;
    dialogActions = [];
  }

  function showAlert(title, message) {
    return new Promise((resolve) => {
      openDialog({
        title,
        message,
        actions: [
          {
            label: '확인',
            primary: true,
            _cb: () => {
              closeDialog();
              resolve();
            },
          },
        ],
      });
    });
  }

  function showConfirm(opts) {
    return new Promise((resolve) => {
      openDialog({
        title: opts.title,
        message: opts.message,
        actions: [
          { label: opts.cancelLabel || '취소', _cb: () => { closeDialog(); resolve(false); } },
          {
            label: opts.confirmLabel || '확인',
            destructive: !!opts.destructive,
            primary: !opts.destructive,
            _cb: () => { closeDialog(); resolve(true); },
          },
        ],
      });
    });
  }

  $('dialogActions').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-dialog-action]');
    if (!b) return;
    const act = dialogActions[Number(b.dataset.dialogAction)];
    if (act && typeof act._cb === 'function') act._cb();
  });
  dialogModal.addEventListener('click', (e) => {
    if (e.target === dialogModal) {
      // 배경 탭: 취소/확인 중 첫 번째(=취소) 동작
      const cancel = dialogActions.find((a) => !a.primary && !a.destructive) || dialogActions[0];
      if (cancel && typeof cancel._cb === 'function') cancel._cb();
      else closeDialog();
    }
  });

  /* ----------------------------- 팝오버 메뉴 ----------------------------- */

  const menuLayer = $('menuLayer');
  let activeMenu = null;
  let activeMenuAnchor = null;

  function onDocPointerDownForMenu(e) {
    if (activeMenu && !activeMenu.contains(e.target) && (!activeMenuAnchor || !activeMenuAnchor.contains(e.target))) {
      closeMenu();
    }
  }

  function closeMenu() {
    if (activeMenu) {
      activeMenu.remove();
      activeMenu = null;
    }
    if (activeMenuAnchor) {
      activeMenuAnchor.setAttribute('aria-expanded', 'false');
      activeMenuAnchor = null;
    }
    document.removeEventListener('pointerdown', onDocPointerDownForMenu, true);
  }

  function openMenu(anchor, items) {
    const wasSame = activeMenuAnchor === anchor;
    closeMenu();
    if (wasSame) return;

    const pop = document.createElement('div');
    pop.className = 'menu-popover';
    pop.setAttribute('role', 'menu');
    for (const it of items) {
      if (it.sep) {
        const sep = document.createElement('div');
        sep.className = 'menu-sep';
        pop.appendChild(sep);
        continue;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'menu-item' + (it.selected ? ' selected' : '');
      b.setAttribute('role', 'menuitem');
      b.innerHTML = `<span>${esc(it.label)}</span><svg class="ic menu-check"><use href="#i-check"/></svg>`;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu();
        if (it.onSelect) it.onSelect();
      });
      pop.appendChild(b);
    }
    menuLayer.appendChild(pop);

    const r = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.left), window.innerWidth - pr.width - 8);
    let top = r.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, r.top - pr.height - 6);
    pop.style.left = `${Math.max(8, left)}px`;
    pop.style.top = `${top}px`;

    activeMenu = pop;
    activeMenuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    setTimeout(() => document.addEventListener('pointerdown', onDocPointerDownForMenu, true), 0);
  }

  /* ----------------------------- 테마 ----------------------------- */

  const THEME_ORDER = ['system', 'light', 'dark'];
  const THEME_LABEL = { system: '자동', light: '라이트', dark: '다크' };

  function prefersDark() {
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyTheme() {
    const root = document.documentElement;
    if (state.theme === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', state.theme);

    const isDark = state.theme === 'dark' || (state.theme === 'system' && prefersDark());
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark ? '#0e0f16' : '#5C6BF5');

    const use = $('themeIconUse');
    if (use) use.setAttribute('href', state.theme === 'light' ? '#i-sun' : state.theme === 'dark' ? '#i-moon' : '#i-theme-auto');
    const btn = $('btnTheme');
    if (btn) {
      btn.title = `테마: ${THEME_LABEL[state.theme]}`;
      btn.setAttribute('aria-label', `테마 변경 (현재: ${THEME_LABEL[state.theme]})`);
    }
  }

  function cycleTheme() {
    const idx = THEME_ORDER.indexOf(state.theme);
    state.theme = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
    try { localStorage.setItem(LS.theme, state.theme); } catch (_) {}
    applyTheme();
    toast(`테마: ${THEME_LABEL[state.theme]}`);
  }

  if (window.matchMedia) {
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (state.theme === 'system') applyTheme();
      });
    } catch (_) {}
  }

  /* ----------------------------- 렌더링 ----------------------------- */

  function renderHeader() {
    $('recordCount').textContent = String(state.records.length);
    $('presetLabel').textContent = state.preset.short;

    const has = state.items.length > 0;
    $('summaryBar').hidden = !has;
    if (has) {
      $('statCount').textContent = `${state.items.length}개`;
      $('statTime').textContent = formatTime(totalDurationSec());
      $('statSource').textContent = `${totalSourceMB().toFixed(1)} MB`;
      $('statEstimate').textContent = `${estimatedOutputMB().toFixed(1)} MB`;
    }

    const miss = missingCount();
    $('missingBanner').hidden = miss === 0;
    if (miss > 0) {
      $('missingText').textContent = `원본 파일이 연결되지 않은 ${miss}개 항목이 있습니다. 파일 앱에서 원본을 선택하면 순서 그대로 자동 연결됩니다.`;
    }

    $('btnClearAll').hidden = !has;
    $('btnSort').disabled = state.items.length < 2 || state.isMerging;
    $('btnPreset').disabled = state.isMerging;
    $('btnPhoto').disabled = state.isMerging;
    $('btnFile').disabled = state.isMerging;
    $('btnHistory').disabled = state.isMerging;
    $('btnClearAll').disabled = state.isMerging;
    updateMergeButtons();
  }

  function updateMergeButtons() {
    const disabled = state.items.length === 0 || missingCount() > 0 || state.isMerging;
    $('btnMergeReencode').disabled = disabled;
    $('btnMergePassthrough').disabled = disabled;
  }

  function thumbAspectStyle(item) {
    const w = Math.round(item.width || 0);
    const h = Math.round(item.height || 0);
    if (w < 2 || h < 2) return '';
    return ` style="aspect-ratio:${w} / ${h}"`;
  }

  function clipCardHTML(item, index, count) {
    const missing = !!item.missing;
    const isFirst = index === 0;
    const isLast = index === count - 1;
    let thumbInner;
    if (missing) thumbInner = '<svg class="ic"><use href="#i-warn"/></svg>';
    else if (item.thumbnail)
      thumbInner = `<img src="${item.thumbnail}" alt="" draggable="false"><span class="thumb-play"><svg class="ic"><use href="#i-next"/></svg></span>`;
    else if (item.thumbPending) thumbInner = '<span class="thumb-loading" aria-label="미리보기 불러오는 중"></span>';
    else thumbInner = '<svg class="ic"><use href="#i-film"/></svg>';

    return `
    <article class="clip-card" data-id="${item.id}" data-index="${index}">
      <button class="clip-grip" type="button" data-action="grip" aria-label="끌어서 순서 바꾸기" title="끌어서 순서 바꾸기"><svg class="ic"><use href="#i-grip"/></svg></button>
      <span class="clip-index">${index + 1}</span>
      <button class="clip-thumb ${missing ? 'missing' : ''}" type="button" data-action="play" ${missing ? 'disabled' : ''} aria-label="${esc(item.title)} 재생"${thumbAspectStyle(item)}>${thumbInner}</button>
      <div class="clip-info">
        <div class="clip-title-row">
          <span class="clip-title" title="${esc(item.title)}">${esc(item.title)}</span>
          ${missing ? '<span class="badge-missing">미연결</span>' : ''}
        </div>
        <div class="clip-time-row">
          <span class="clock">${clockText(item.duration)}</span>
          <span class="clock-sec">(${Number(item.duration || 0).toFixed(1)}초)</span>
        </div>
        <div class="clip-meta">${Number(item.fileSizeMB || 0).toFixed(2)} MB&nbsp;&nbsp;${Math.round(item.width || 0)}×${Math.round(item.height || 0)}</div>
      </div>
      <div class="clip-actions">
        <button class="icon-btn" type="button" data-action="dup" aria-label="이 영상 복제" title="이 영상 복제"><svg class="ic"><use href="#i-dup"/></svg></button>
        <div class="move-group">
          <button class="move-btn" type="button" data-action="move" data-target="0" ${isFirst ? 'disabled' : ''} aria-label="맨 앞으로" title="맨 앞으로"><svg class="ic"><use href="#i-first"/></svg></button>
          <button class="move-btn" type="button" data-action="move" data-target="${index - 1}" ${isFirst ? 'disabled' : ''} aria-label="한 칸 앞으로" title="한 칸 앞으로"><svg class="ic"><use href="#i-prev"/></svg></button>
          <button class="move-btn" type="button" data-action="move" data-target="${index + 1}" ${isLast ? 'disabled' : ''} aria-label="한 칸 뒤로" title="한 칸 뒤로"><svg class="ic"><use href="#i-next"/></svg></button>
          <button class="move-btn" type="button" data-action="move" data-target="${count - 1}" ${isLast ? 'disabled' : ''} aria-label="맨 뒤로" title="맨 뒤로"><svg class="ic"><use href="#i-last"/></svg></button>
        </div>
        <button class="icon-btn danger" type="button" data-action="remove" aria-label="이 영상 삭제" title="이 영상 삭제"><svg class="ic"><use href="#i-trash"/></svg></button>
      </div>
    </article>`;
  }

  function renderGrid() {
    const grid = $('clipGrid');
    const items = state.items;
    grid.innerHTML = items.map((it, i) => clipCardHTML(it, i, items.length)).join('');
    $('emptyState').hidden = items.length > 0;
  }

  function renderSaveBar() {
    const bar = $('saveBar');
    const out = state.output;
    const show = !!out && !state.isMerging;
    bar.hidden = !show;
    if (!show) return;
    $('nameExt').textContent = `.${out.ext}`;
    const input = $('fileNameInput');
    if (document.activeElement !== input && input.value !== out.baseName) {
      input.value = out.baseName;
    }
  }

  function renderProgress() {
    const card = $('progressCard');
    const on = state.isMerging;
    card.hidden = !on;
    $('mergeNotice').hidden = !(on && state.notice);
    if (!on) return;

    const st = state.progress;
    const pct = st.progress >= 1 ? 100 : Math.min(99, Math.max(0, Math.round((st.progress || 0) * 100)));
    const label = st.modeLabel || '병합';
    $('progressTitle').textContent = `${label} 중... ${pct}%`;
    $('progressFill').style.width = `${Math.max(0, Math.min(100, (st.progress || 0) * 100))}%`;

    const elapsed = clockText(st.elapsedSeconds || 0);
    const loading = state.engineLoading;
    let timeText;
    if (loading && (loading.phase === 'download' || loading.phase === 'script')) {
      timeText = `처음 한 번만 내려받습니다 (이후 캐시에서 즉시 로드) · 경과 ${elapsed}`;
    } else if (loading && loading.phase === 'init') {
      timeText = `엔진을 초기화하는 중... · 경과 ${elapsed}`;
    } else if (st.estimatedRemainingSeconds != null) {
      timeText = `남은 시간 약 ${clockText(st.estimatedRemainingSeconds)} · 경과 ${elapsed}`;
    } else {
      timeText = `예상 시간 계산 중... · 경과 ${elapsed}`;
    }
    $('progressTime').textContent = timeText;

    if (loading) {
      $('progressMB').textContent = `${Number(st.processedMB || 0).toFixed(1)} MB / ${Number(st.estimatedTotalMB || 0).toFixed(1)} MB`;
    } else {
      $('progressMB').textContent = `${Number(st.processedMB || 0).toFixed(1)} MB / 예상 총 ${Number(st.estimatedTotalMB || 0).toFixed(1)} MB`;
    }
    $('mergeNotice').textContent = state.notice || '';
  }

  function renderAll() {
    renderHeader();
    renderGrid();
    renderSaveBar();
    renderProgress();
  }

  /* ----------------------------- 영상 분석 ----------------------------- */

  function isLikelyVideo(file) {
    if (file.type && file.type.startsWith('video/')) return true;
    const m = /\.([A-Za-z0-9]{2,5})$/.exec(file.name || '');
    return !!(m && VIDEO_EXTS.indexOf(m[1].toLowerCase()) >= 0);
  }

  /* iPad 사진/파일 미리보기와 같은 포스터:
   * AVAssetImageGenerator 기본값과 같이 시간 0의 첫 장면을 쓰고,
   * preferredTransform(회전)과 화면비를 유지한 채 축소만 한다. */
  const THUMB_MAX_SIDE = 640;
  const THUMB_JPEG_QUALITY = 0.86;
  const POSTER_TIME = 0;

  function fitThumbSize(w, h) {
    const scale = Math.min(1, THUMB_MAX_SIDE / Math.max(w, h, 1));
    return {
      cw: Math.max(1, Math.round(w * scale)),
      ch: Math.max(1, Math.round(h * scale)),
    };
  }

  function drawVideoFrame(video, w, h) {
    try {
      const { cw, ch } = fitThumbSize(w, h);
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, cw, ch);
      // <video>는 재생과 같이 회전·픽셀 비율을 이미 적용한 화면을 준다.
      ctx.drawImage(video, 0, 0, cw, ch);
      return { dataUrl: canvas.toDataURL('image/jpeg', THUMB_JPEG_QUALITY) };
    } catch (_) {
      return null;
    }
  }

  /* 조건이 참이 되거나 시간이 다 될 때까지 대기 */
  function waitFor(check, ms) {
    return new Promise((resolve) => {
      const started = Date.now();
      (function poll() {
        if (check()) return resolve(true);
        if (Date.now() - started >= ms) return resolve(false);
        setTimeout(poll, 30);
      })();
    });
  }

  function seekVideo(video, time) {
    return new Promise((resolve) => {
      const target = Math.max(0, time || 0);
      if (video.readyState >= 2 && !video.seeking && Math.abs((video.currentTime || 0) - target) < 0.03) {
        resolve(true);
        return;
      }
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        video.removeEventListener('seeked', onSeeked);
        resolve(ok);
      };
      const onSeeked = () => finish(true);
      video.addEventListener('seeked', onSeeked);
      try { video.currentTime = target; } catch (_) { finish(false); }
      setTimeout(() => finish(video.readyState >= 2 && !video.seeking), 1800);
    });
  }

  function waitForPresentedFrame(video) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      if (typeof video.requestVideoFrameCallback === 'function') {
        const timer = setTimeout(finish, 350);
        try {
          video.requestVideoFrameCallback(() => {
            clearTimeout(timer);
            finish();
          });
          return;
        } catch (_) {}
      }
      setTimeout(finish, 70);
    });
  }

  async function captureThumb(video, w, h) {
    const hasFrame = () => video.readyState >= 2 && video.videoWidth > 0 && !video.seeking;

    // iOS Safari는 재생을 시작해야 영상 데이터를 읽는 경우가 많으므로 무음 재생으로 디코딩을 깨운다
    try {
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    } catch (_) {}
    await waitFor(() => hasFrame(), 1500);
    try { video.pause(); } catch (_) {}

    // 아이패드 미리보기와 같이 첫 장면(시간 0)으로 되돌린다
    await seekVideo(video, POSTER_TIME);
    await waitFor(hasFrame, 2000);
    await waitForPresentedFrame(video);
    const dw = video.videoWidth || w;
    const dh = video.videoHeight || h;
    const shot = hasFrame() && dw && dh ? drawVideoFrame(video, dw, dh) : null;
    return shot ? shot.dataUrl : null;
  }

  /* ---- MP4/MOV에서 키프레임을 직접 꺼내 WebCodecs로 디코딩 (<video> 재생 불필요) ---- */
  async function readMoov(file) {
    let offset = 0;
    for (let hop = 0; hop < 64 && offset + 8 <= file.size; hop++) {
      const dv = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
      const box = readBoxHeader(dv, 0, file.size - offset);
      if (!box) return null;
      if (box.type === 'moov') {
        if (box.size > 32 * 1024 * 1024) return null;
        return new DataView(await file.slice(offset + box.headerSize, offset + box.size).arrayBuffer());
      }
      offset += box.size;
    }
    return null;
  }

  function childBoxes(dv, start, end) {
    const out = [];
    for (let pos = start; pos + 8 <= end;) {
      const box = readBoxHeader(dv, pos, end);
      if (!box) break;
      out.push({ type: box.type, start: pos + box.headerSize, end: pos + box.size });
      pos += box.size;
    }
    return out;
  }

  function codecString(type, c) {
    const hex = (n) => n.toString(16).padStart(2, '0');
    if (type === 'avcC') return `avc1.${hex(c[1])}${hex(c[2])}${hex(c[3])}`;
    let compat = ((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0;
    let reversed = 0;
    for (let i = 0; i < 32; i++) { reversed = ((reversed << 1) | (compat & 1)) >>> 0; compat >>>= 1; }
    const limits = Array.from(c.slice(6, 12));
    while (limits.length && !limits[limits.length - 1]) limits.pop();
    return ['hvc1', ['', 'A', 'B', 'C'][c[1] >> 6] + (c[1] & 31), reversed.toString(16),
      ((c[1] & 32) ? 'H' : 'L') + c[12], ...limits.map((v) => v.toString(16))].join('.');
  }

  /* 영상 트랙의 디코더 설정과 썸네일 장면에 필요한 샘플 위치를 구한다 */
  function findKeyframes(dv) {
    for (const trak of childBoxes(dv, 0, dv.byteLength).filter((b) => b.type === 'trak')) {
      const boxes = {};
      const collect = (b) => {
        for (const c of childBoxes(dv, b.start, b.end)) {
          boxes[c.type] = c;
          if (c.type === 'mdia' || c.type === 'minf' || c.type === 'stbl') collect(c);
        }
      };
      collect(trak);
      const { stsd, stsz, stsc, stts, ctts, mdhd, tkhd } = boxes;
      const chunkBox = boxes.stco || boxes.co64;
      if (!stsd || !stsz || !stsc || !stts || !mdhd || !chunkBox) continue;

      const entry = childBoxes(dv, stsd.start + 8, stsd.end)[0];
      if (!entry) continue;
      const conf = childBoxes(dv, entry.start + 78, entry.end).find((b) => b.type === 'avcC' || b.type === 'hvcC');
      if (!conf) continue;
      const description = new Uint8Array(dv.buffer.slice(conf.start, conf.end));

      const u32 = (p) => dv.getUint32(p, false);
      const fixedSize = u32(stsz.start + 4);
      const count = u32(stsz.start + 8);
      const sizeOf = (i) => fixedSize || u32(stsz.start + 12 + i * 4);
      const chunkOffset = (i) => boxes.stco
        ? u32(chunkBox.start + 8 + i * 4)
        : u32(chunkBox.start + 8 + i * 8) * 4294967296 + u32(chunkBox.start + 12 + i * 8);
      const chunkCount = u32(chunkBox.start + 4);
      const runs = u32(stsc.start + 4);

      const locate = (sample) => {
        let first = 0;
        for (let r = 0; r < runs; r++) {
          const p = stsc.start + 8 + r * 12;
          const from = u32(p) - 1;
          const per = u32(p + 4);
          const to = r + 1 < runs ? u32(p + 12) - 1 : chunkCount;
          if (per && sample < first + (to - from) * per) {
            const chunk = from + Math.floor((sample - first) / per);
            let offset = chunkOffset(chunk);
            for (let i = sample - ((sample - first) % per); i < sample; i++) offset += sizeOf(i);
            return { offset, size: sizeOf(sample) };
          }
          first += (to - from) * per;
        }
        return null;
      };

      const timescale = u32(mdhd.start + (dv.getUint8(mdhd.start) === 1 ? 20 : 12));
      if (!timescale) continue;
      // (개수, 값) 표를 샘플별 값으로 펼친다
      const expand = (box, limit) => {
        const out = [];
        if (!box) return out;
        for (let i = 0; i < u32(box.start + 4) && out.length < limit; i++) {
          const n = u32(box.start + 8 + i * 8);
          const value = dv.getInt32(box.start + 12 + i * 8, false);
          for (let j = 0; j < n && out.length < limit; j++) out.push(value);
        }
        return out;
      };
      // 첫 키프레임부터 시간 0 근처만 읽는다. B프레임 재정렬 여유만 둔다.
      const limit = Math.min(count, 90);
      const deltas = expand(stts, limit);
      const offsets = expand(ctts, limit);
      const samples = [];
      let dts = 0;
      let startPts = null;
      for (let i = 0; i < limit; i++) {
        const pts = dts + (offsets[i] || 0);
        if (startPts === null) startPts = pts;
        const at = locate(i);
        if (!at) break;
        samples.push({ ...at, time: Math.round((pts - startPts) / timescale * 1e6) });
        dts += deltas[i] || 0;
        if (dts / timescale > 0.4) break;
      }
      let rotation = 0;
      if (tkhd) {
        const m = tkhd.start + (dv.getUint8(tkhd.start) === 1 ? 52 : 40);
        const a = dv.getInt32(m, false);
        const b = dv.getInt32(m + 4, false);
        if (a === 0 && b > 0) rotation = 90;
        else if (a === 0 && b < 0) rotation = 270;
        else if (a < 0) rotation = 180;
      }
      return {
        config: { codec: codecString(conf.type, description), description, optimizeForLatency: true },
        samples,
        rotation,
      };
    }
    return null;
  }

  function normQuarterTurn(deg) {
    return ((Math.round(Number(deg) || 0) % 360) + 360) % 360;
  }

  function drawFrame(frame, rotation) {
    // 컨테이너 회전은 VideoFrame에 실리지 않는 경우가 많다. 프레임 자체 회전이 있으면
    // display 크기가 이미 바로 선 크기이므로 추가 회전 없이 그리고,
    // 없으면 tkhd preferredTransform을 한 번만 적용한다.
    const frameRotation = normQuarterTurn(frame.rotation);
    const tkhdRotation = normQuarterTurn(rotation);
    const flip = !!frame.flip;
    let outW;
    let outH;
    let apply = 0;
    let drawW;
    let drawH;
    if (frameRotation) {
      outW = frame.displayWidth || frame.width;
      outH = frame.displayHeight || frame.height;
      drawW = outW;
      drawH = outH;
    } else {
      const srcW = frame.displayWidth || frame.codedWidth || frame.width;
      const srcH = frame.displayHeight || frame.codedHeight || frame.height;
      apply = tkhdRotation;
      const sideways = apply === 90 || apply === 270;
      outW = sideways ? srcH : srcW;
      outH = sideways ? srcW : srcH;
      drawW = srcW;
      drawH = srcH;
    }
    const fitted = fitThumbSize(outW, outH);
    const cw = fitted.cw;
    const ch = fitted.ch;
    const scaleX = cw / Math.max(outW, 1);
    const scaleY = ch / Math.max(outH, 1);
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cw, ch);
    ctx.translate(cw / 2, ch / 2);
    if (flip) ctx.scale(-1, 1);
    if (apply) ctx.rotate((apply * Math.PI) / 180);
    ctx.drawImage(frame, -(drawW * scaleX) / 2, -(drawH * scaleY) / 2, drawW * scaleX, drawH * scaleY);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < px.length; i += 64) {
      sum += px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
      n += 1;
    }
    return { url: canvas.toDataURL('image/jpeg', THUMB_JPEG_QUALITY), light: sum / n };
  }

  function decodeFrameAt(config, chunks, times, rotation) {
    return new Promise((resolve) => {
      let decoder = null;
      let result = null;
      let last = null;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (last) {
          try { result = drawFrame(last, rotation); } catch (_) {}
          last.close();
          last = null;
        }
        try { decoder.close(); } catch (_) {}
        resolve(result);
      };
      const timer = setTimeout(finish, 6000);
      try {
        decoder = new VideoDecoder({
          output: (frame) => {
            // 시간 0에 가장 가까운, 가장 먼저 보여 줄 장면을 남긴다
            if (settled) return frame.close();
            if (!last || frame.timestamp < last.timestamp) {
              if (last) last.close();
              last = frame;
            } else {
              frame.close();
            }
          },
          error: finish,
        });
        decoder.configure(config);
        chunks.forEach((data, i) => {
          decoder.decode(new EncodedVideoChunk({ type: i ? 'delta' : 'key', timestamp: times[i], data }));
        });
        decoder.flush().then(finish, finish);
      } catch (_) {
        finish();
      }
    });
  }

  async function directThumb(file) {
    if (typeof window.VideoDecoder !== 'function') return null;
    try {
      const moov = await readMoov(file);
      const info = moov && findKeyframes(moov);
      if (!info || !info.samples.length) return null;
      const chunks = await Promise.all(info.samples.map((p) => file.slice(p.offset, p.offset + p.size).arrayBuffer()));
      return await decodeFrameAt(info.config, chunks, info.samples.map((p) => p.time), info.rotation);
    } catch (_) {
      return null;
    }
  }

  function analyzeVideo(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      let started = false;
      let closed = false;
      // 화면 밖(left:-9999px)에 두면 iOS Safari가 디코딩하지 않을 수 있으므로 화면 안에 투명하게 둔다
      video.style.cssText = 'position:fixed;left:0;top:0;width:64px;height:64px;opacity:0.01;pointer-events:none;z-index:-1;';
      video.preload = 'auto';
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');

      const close = () => {
        if (closed) return false;
        closed = true;
        clearTimeout(timer);
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
          video.remove();
        } catch (_) {}
        try { URL.revokeObjectURL(url); } catch (_) {}
        return true;
      };
      const done = (meta) => { if (close()) resolve(meta); };
      const fail = () => { if (close()) reject(new Error('브라우저에서 읽을 수 없는 동영상 형식입니다.')); };
      const timer = setTimeout(() => done({ duration: 0, width: 0, height: 0, thumbnail: null }), 10000);

      const onMeta = async () => {
        if (started || closed) return;
        started = true;
        let duration = video.duration;
        if (!isFinite(duration) || duration <= 0) {
          try { video.currentTime = 1e7; } catch (_) {}
          await waitFor(() => isFinite(video.duration) && video.duration > 0, 600);
          duration = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        }
        await waitFor(() => video.videoWidth > 0, 500);
        const width = video.videoWidth || 0;
        const height = video.videoHeight || 0;
        let thumbnail = null;
        if (width && height && !closed) {
          try { thumbnail = await captureThumb(video, width, height); } catch (_) {}
        }
        done({ duration, width, height, thumbnail });
      };

      video.addEventListener('loadedmetadata', onMeta);
      video.addEventListener('error', fail);
      document.body.appendChild(video);
      video.src = url;
      video.load();
    });
  }

  /* ----------------------------- 항목 추가/편집 ----------------------------- */

  /* 초고속 MP4/MOV 헤더(moov/mvhd/tkhd) 직접 파서 — video 디코더 없이 수 ms 안에 길이·해상도 추출 */
  function readBoxHeader(dv, offset, totalLen) {
    if (offset + 8 > totalLen) return null;
    let size = dv.getUint32(offset, false);
    const type = String.fromCharCode(
      dv.getUint8(offset + 4),
      dv.getUint8(offset + 5),
      dv.getUint8(offset + 6),
      dv.getUint8(offset + 7)
    );
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > totalLen) return null;
      const hi = dv.getUint32(offset + 8, false);
      const lo = dv.getUint32(offset + 12, false);
      size = hi * 4294967296 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = totalLen - offset;
    }
    if (size < headerSize || offset + size > totalLen) return null;
    return { size, type, headerSize };
  }

  function parseMoovBuffer(buf) {
    const dv = new DataView(buf);
    const len = buf.byteLength;
    let duration = 0;
    let width = 0;
    let height = 0;

    const walk = (start, end, depth) => {
      if (depth > 4) return;
      let pos = start;
      while (pos + 8 <= end) {
        const box = readBoxHeader(dv, pos, end);
        if (!box) break;
        const bodyStart = pos + box.headerSize;
        const bodyEnd = pos + box.size;
        if (box.type === 'mvhd') {
          if (bodyStart + 4 <= bodyEnd) {
            const ver = dv.getUint8(bodyStart);
            if (ver === 0 && bodyStart + 20 <= bodyEnd) {
              const ts = dv.getUint32(bodyStart + 12, false);
              const dur = dv.getUint32(bodyStart + 16, false);
              if (ts > 0 && dur > 0) duration = dur / ts;
            } else if (ver === 1 && bodyStart + 32 <= bodyEnd) {
              const ts = dv.getUint32(bodyStart + 20, false);
              const hi = dv.getUint32(bodyStart + 24, false);
              const lo = dv.getUint32(bodyStart + 28, false);
              const dur = hi * 4294967296 + lo;
              if (ts > 0 && dur > 0) duration = dur / ts;
            }
          }
        } else if (box.type === 'tkhd') {
          if (bodyStart + 4 <= bodyEnd) {
            const ver = dv.getUint8(bodyStart);
            const wOff = ver === 1 ? bodyStart + 88 : bodyStart + 76;
            if (wOff + 8 <= bodyEnd) {
              const w = dv.getUint32(wOff, false) / 65536;
              const h = dv.getUint32(wOff + 4, false) / 65536;
              if (w >= 16 && h >= 16 && w * h > width * height) {
                // 회전 행렬이 90°/270°이면 가로·세로를 바꾼다
                const rotated = dv.getInt32(wOff - 36, false) === 0 && dv.getInt32(wOff - 32, false) !== 0;
                width = Math.round(rotated ? h : w);
                height = Math.round(rotated ? w : h);
              }
            }
          }
        } else if (box.type === 'trak' || box.type === 'moov') {
          walk(bodyStart, bodyEnd, depth + 1);
        }
        pos = bodyEnd;
      }
    };

    walk(0, len, 0);
    return (duration > 0 || (width > 0 && height > 0)) ? { duration, width, height } : null;
  }

  async function parseMp4Meta(file) {
    try {
      const size = file.size || 0;
      if (size < 16) return null;
      let offset = 0;
      let hops = 0;
      while (offset + 8 <= size && hops < 64) {
        hops += 1;
        const headBuf = await file.slice(offset, Math.min(size, offset + 16)).arrayBuffer();
        const box = readBoxHeader(new DataView(headBuf), 0, headBuf.byteLength + Math.max(0, size - (offset + headBuf.byteLength)));
        if (!box) break;
        if (box.type === 'moov') {
          if (box.size > 32 * 1024 * 1024) return null;
          const moovBuf = await file.slice(offset, offset + box.size).arrayBuffer();
          return parseMoovBuffer(moovBuf);
        }
        offset += box.size;
      }
    } catch (_) {}
    return null;
  }

  let _renderRaf = null;
  function scheduleRender() {
    if (_renderRaf != null) return;
    _renderRaf = requestAnimationFrame(() => {
      _renderRaf = null;
      renderAll();
    });
  }

  async function analyzeItemsInBackground(targets) {
    // 1단계: MP4/MOV 헤더(moov) 직접 읽기 (병렬 6개)
    let hdrIdx = 0;
    const hdrWorker = async () => {
      while (hdrIdx < targets.length) {
        const entry = targets[hdrIdx++];
        if (!entry || !entry.file || !state.items.includes(entry)) continue;
        const fast = await parseMp4Meta(entry.file);
        if (!fast || !state.items.includes(entry)) continue;
        let changed = false;
        if (fast.duration > 0 && entry.duration <= 0) { entry.duration = fast.duration; changed = true; }
        if (fast.width > 0 && entry.width <= 0) { entry.width = fast.width; changed = true; }
        if (fast.height > 0 && entry.height <= 0) { entry.height = fast.height; changed = true; }
        if (changed) scheduleRender();
      }
    };
    const hdrJobs = [];
    for (let i = 0; i < Math.min(6, targets.length); i++) hdrJobs.push(hdrWorker());

    // 2단계: 아이패드와 같은 첫 장면 미리보기. <video>가 재생 화면과 같은 회전·색을 쓰므로 먼저 쓰고,
    // 실패하면 키프레임 직접 디코딩으로 보완한다.
    await Promise.all(hdrJobs);

    let next = 0;
    const posterWorker = async () => {
      while (next < targets.length) {
        const entry = targets[next++];
        if (!entry || !entry.file) continue;
        await loadThumb(entry);
      }
    };
    const workers = [];
    const conc = Math.min(2, targets.length);
    for (let i = 0; i < conc; i++) workers.push(posterWorker());
    await Promise.all(workers);
  }

  async function loadThumb(entry) {
    // 복제본도 같은 파일이면 함께 갱신
    const sameFile = () => state.items.filter((it) => it.file === entry.file);
    if (!entry.file || !sameFile().length) return;
    let meta = null;
    try {
      meta = await analyzeVideo(entry.file);
    } catch (_) {
      // Safari가 못 읽는 코덱이어도 목록에는 유지한다(병합·외부 앱 열기 가능)
    }
    if (!meta || !meta.thumbnail) {
      try {
        const shot = await directThumb(entry.file);
        if (shot && shot.url) {
          meta = meta || { duration: 0, width: 0, height: 0, thumbnail: null };
          meta.thumbnail = shot.url;
        }
      } catch (_) {}
    }
    sameFile().forEach((it) => {
      it.thumbPending = false;
      if (!meta) return;
      if (meta.duration > 0) it.duration = meta.duration;
      if (meta.width > 0) it.width = meta.width;
      if (meta.height > 0) it.height = meta.height;
      if (meta.thumbnail) it.thumbnail = meta.thumbnail;
    });
    scheduleRender();
  }

  async function addFiles(fileList, insertAfterIndex) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const videos = [];
    const skipped = [];
    for (const f of files) {
      if (isLikelyVideo(f)) videos.push(f);
      else skipped.push(f.name);
    }
    if (!videos.length) {
      await showAlert('오류', '동영상 파일이 아닙니다.');
      return;
    }

    // 1) 모든 파일을 기다리지 않고 즉시 목록에 추가
    const added = [];
    let offset = 0;
    for (const file of videos) {
      const item = {
        id: uuid(),
        file,
        title: file.name || 'PhotosVideo.mp4',
        duration: 0,
        width: 0,
        height: 0,
        fileSizeMB: file.size / (1024 * 1024),
        thumbnail: null,
        thumbPending: true,
        missing: false,
        cachedName: null,
        seq: nextSeq(),
      };
      if (insertAfterIndex != null && insertAfterIndex >= 0) {
        const idx = Math.min(state.items.length, insertAfterIndex + 1 + offset);
        state.items.splice(idx, 0, item);
        offset += 1;
      } else {
        state.items.push(item);
      }
      added.push(item);
    }
    renderAll();
    toast(`${added.length}개 추가 완료! 미리보기·길이는 뒤에서 채우는 중...`);
    if (skipped.length) toast(`동영상이 아닌 파일 ${skipped.length}개는 건너뛰었습니다.`);

    // 2) 썸네일·길이·해상도는 병렬(3개씩)로 백그라운드에서 채우기
    analyzeItemsInBackground(added);
  }

  function moveItem(from, to) {
    if (from === to) return;
    if (from < 0 || from >= state.items.length || to < 0 || to >= state.items.length) return;
    const [item] = state.items.splice(from, 1);
    state.items.splice(to, 0, item);
    renderAll();
  }

  function removeItem(index) {
    if (index < 0 || index >= state.items.length) return;
    state.items.splice(index, 1);
    renderAll();
  }

  function duplicateItem(index) {
    if (index < 0 || index >= state.items.length) return;
    const src = state.items[index];
    const copy = { ...src, id: uuid(), cachedName: null, seq: nextSeq() };
    state.items.splice(index + 1, 0, copy);
    renderAll();
  }

  async function clearAllItems() {
    state.items = [];
    clearOutput();
    state.notice = '';
    renderAll();
    await showAlert('안내', '대기 리스트를 모두 비웠습니다.');
  }

  function clearOutput() {
    if (state.output && state.output.url) {
      try { URL.revokeObjectURL(state.output.url); } catch (_) {}
    }
    state.output = null;
  }

  /* ----------------------------- 정렬 / 프리셋 ----------------------------- */

  function nameCompare(a, b) {
    try {
      return a.title.localeCompare(b.title, 'ko', { numeric: true, sensitivity: 'base' });
    } catch (_) {
      return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
    }
  }

  const SORT_OPTIONS = [
    { label: '이름순 (가→하, A→Z)', cmp: (a, b) => nameCompare(a, b) },
    { label: '이름 역순', cmp: (a, b) => nameCompare(b, a) },
    { sep: true },
    { label: '재생시간 짧은 순', cmp: (a, b) => a.duration - b.duration },
    { label: '재생시간 긴 순', cmp: (a, b) => b.duration - a.duration },
    { sep: true },
    { label: '파일용량 작은 순', cmp: (a, b) => a.fileSizeMB - b.fileSizeMB },
    { label: '파일용량 큰 순', cmp: (a, b) => b.fileSizeMB - a.fileSizeMB },
    { sep: true },
    { label: '추가한 순서', cmp: (a, b) => (a.seq || 0) - (b.seq || 0) },
  ];

  function toggleSortMenu() {
    if (state.items.length < 2 || state.isMerging) return;
    openMenu(
      $('btnSort'),
      SORT_OPTIONS.map((opt) =>
        opt.sep
          ? { sep: true }
          : {
              label: opt.label,
              onSelect: () => {
                state.items.sort(opt.cmp);
                renderAll();
              },
            }
      )
    );
  }

  function togglePresetMenu() {
    if (state.isMerging) return;
    openMenu(
      $('btnPreset'),
      PRESETS.map((p) => ({
        label: p.raw,
        selected: p.raw === state.preset.raw,
        onSelect: () => setPreset(p),
      }))
    );
  }

  function setPreset(p) {
    state.preset = p;
    try { localStorage.setItem(LS.preset, p.raw); } catch (_) {}
    renderAll();
  }

  /* ----------------------------- 미리보기 ----------------------------- */

  const previewModal = $('previewModal');
  const previewVideo = $('previewVideo');

  let previewShareFile = null;

  function openPreview(src, title, meta, objectUrlToRevoke, fileForShare) {
    if (state.previewUrl) {
      try { URL.revokeObjectURL(state.previewUrl); } catch (_) {}
      state.previewUrl = null;
    }
    state.previewUrl = objectUrlToRevoke || null;
    previewShareFile = fileForShare || null;
    const shareBtn = $('btnPreviewShare');
    if (shareBtn) shareBtn.hidden = !previewShareFile;
    $('previewTitle').textContent = title || '';
    $('previewMeta').textContent = meta || '';
    previewVideo.src = src;
    previewModal.hidden = false;
    try { previewVideo.currentTime = 0; } catch (_) {}
    const p = previewVideo.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  }

  function closePreview() {
    try { previewVideo.pause(); } catch (_) {}
    try { previewVideo.removeAttribute('src'); previewVideo.load(); } catch (_) {}
    previewModal.hidden = true;
    previewShareFile = null;
    if (state.previewUrl) {
      try { URL.revokeObjectURL(state.previewUrl); } catch (_) {}
      state.previewUrl = null;
    }
  }

  async function sharePreviewToExternalApp() {
    if (!previewShareFile) {
      toast('외부 앱으로 보낼 원본 파일이 없습니다.');
      return;
    }
    try {
      if (navigator.canShare && navigator.canShare({ files: [previewShareFile] })) {
        await navigator.share({ files: [previewShareFile], title: previewShareFile.name });
        return;
      }
      if (navigator.share) {
        await navigator.share({ files: [previewShareFile], title: previewShareFile.name });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    toast('이 환경에서는 외부 앱 공유 시트를 열 수 없습니다.');
  }

  previewVideo.addEventListener('error', () => {
    if (!previewModal.hidden) {
      $('previewMeta').textContent = '이 브라우저에서 미리 재생할 수 없는 형식입니다. 위 [외부 앱 열기]를 눌러 OPlayer HD Lite 등에서 열어 보세요.';
    }
  });

  async function shareItemDirectly(item) {
    if (!item || item.missing || !item.file) {
      showAlert('오류', '재생할 수 있는 원본 파일이 연결되어 있지 않습니다.');
      return;
    }
    const rawName = item.file.name || item.title || 'video.mp4';
    const mime = item.file.type && item.file.type.startsWith('video/') ? item.file.type : 'video/mp4';
    const shareFile = item.file.type === mime ? item.file : new File([item.file], rawName, { type: mime });
    try {
      if (navigator.canShare && navigator.canShare({ files: [shareFile] })) {
        await navigator.share({ files: [shareFile] });
        return;
      }
      if (navigator.share) {
        await navigator.share({ files: [shareFile] });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    // Web Share(files)를 지원하지 않는 데스크톱 등에서만 기본 미리보기 창으로 대체
    const url = URL.createObjectURL(item.file);
    const meta = `${clockText(item.duration)} · ${Math.round(item.width)}×${Math.round(item.height)} · ${Number(item.fileSizeMB).toFixed(2)} MB`;
    openPreview(url, item.title, meta, url, shareFile);
  }

  function playItem(item) {
    shareItemDirectly(item);
  }

  function previewOutput() {
    if (!state.output) return;
    const out = state.output;
    const name = `${out.baseName}.${out.ext}`;
    const meta = `${name} · ${formatBytesMB(out.blob.size).toFixed(2)} MB`;
    const file = new File([out.blob], name, { type: out.blob.type || 'video/mp4' });
    openPreview(out.url, name, meta, null, file);
  }

  /* ----------------------------- 결과 파일명 / 저장 / 공유 ----------------------------- */

  function buildOutputBase(firstTitle) {
    let base = String(firstTitle || '').replace(/\.[^.]+$/, '');
    if (!base) base = 'merged';
    base = base.replace(/[\/:\\]/g, '_');
    return `${base}-`;
  }

  function setOutputName(rawBase) {
    if (!state.output) return;
    // 확장자 보호: 끝에 붙은 영상 확장자는 떼고 이름 중간의 점(예: 여행.1)은 유지
    let stem = String(rawBase == null ? '' : rawBase);
    const m = /\.(mp4|mov|m4v|webm)$/i.exec(stem.trim());
    if (m) stem = stem.trim().slice(0, -m[0].length);
    state.output.baseName = stem;
  }

  function finalizeOutputName() {
    const out = state.output;
    if (!out) return null;
    let stem = String(out.baseName == null ? '' : out.baseName).trim();
    if (!stem) stem = 'merged-';
    stem = stem.replace(/[\/:\\]/g, '_');
    out.baseName = stem;
    const input = $('fileNameInput');
    if (input.value !== stem) input.value = stem;
    return `${stem}.${out.ext}`;
  }

  function triggerBlobDownload(blobOrUrl, name) {
    const a = document.createElement('a');
    a.href = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    a.download = name;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try { a.remove(); } catch (_) {}
      if (typeof blobOrUrl !== 'string') {
        try { URL.revokeObjectURL(a.href); } catch (_) {}
      }
    }, 4000);
  }

  function downloadOutput() {
    if (!state.output) return;
    const name = finalizeOutputName();
    renderSaveBar();
    triggerBlobDownload(state.output.url, name);
    toast(`저장 시작: ${name}`);
  }

  async function shareOutput() {
    if (!state.output) return;
    const name = finalizeOutputName();
    renderSaveBar();
    const mime = state.output.blob.type || (state.output.ext === 'webm' ? 'video/webm' : 'video/mp4');
    const file = new File([state.output.blob], name, { type: mime });
    if (navigator.canShare && typeof navigator.share === 'function') {
      try {
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: name });
          return;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return; // 사용자가 공유 시트를 닫음
        console.warn('[VM] Web Share 실패 → 다운로드 대체', err);
      }
    }
    triggerBlobDownload(state.output.url, name);
    toast('이 브라우저는 파일 공유를 지원하지 않아 다운로드로 대신했습니다.');
  }

  /* ----------------------------- 병합 ----------------------------- */

  function elapsedSeconds() {
    return Math.max(0, (performance.now() - state.mergeStart) / 1000);
  }

  function tickElapsed() {
    if (!state.isMerging) return;
    state.progress.elapsedSeconds = elapsedSeconds();
    const p = state.progress.progress || 0;
    if (!state.engineLoading && p > 0.02 && p < 1) {
      const e = state.progress.elapsedSeconds;
      state.progress.estimatedRemainingSeconds = Math.max(0, (e * (1 - p)) / p - e);
    }
    renderProgress();
  }

  function setProgress(patch) {
    Object.assign(state.progress, patch);
    state.progress.elapsedSeconds = elapsedSeconds();
    renderProgress();
  }

  async function ensureEngineWithUI() {
    if (window.VMMerger.engine.isReady()) return;
    await window.VMMerger.engine.ensureLoaded((info) => {
      state.engineLoading = info;
      if (info.phase === 'script') {
        state.progress.modeLabel = 'FFmpeg 엔진 로딩';
        state.progress.progress = 0.01;
      } else if (info.phase === 'download') {
        state.progress.modeLabel = 'FFmpeg 엔진 로딩';
        state.progress.processedMB = formatBytesMB(info.loaded);
        state.progress.estimatedTotalMB = formatBytesMB(info.total) || 32.3;
        state.progress.progress = info.total > 0 ? Math.min(0.99, info.loaded / info.total) : 0.01;
      } else if (info.phase === 'init') {
        state.progress.modeLabel = 'FFmpeg 엔진 초기화';
        state.progress.progress = 0.995;
      }
      state.progress.elapsedSeconds = elapsedSeconds();
      renderProgress();
    });
    state.engineLoading = null;
  }

  async function runReencodeWithFallback(items, estimatedMB, onUpdate) {
    try {
      await ensureEngineWithUI();
      return await window.VMMerger.engine.mergeReencode(items, state.preset, estimatedMB, onUpdate);
    } catch (err) {
      console.warn('[VM] FFmpeg 재인코딩 실패 → 내장 인코더 폴백', err);
      if (err && /비디오 트랙을 읽을 수 없습니다/.test(err.message || '')) throw err;
      if (err && err.name === 'PassthroughIncompatibleError') throw err;
      const short = (err && err.message ? err.message.split('\n')[0] : '원인 미상').slice(0, 120);
      state.engineLoading = null;
      state.notice = `FFmpeg 엔진을 사용할 수 없어 브라우저 내장 인코더로 합칩니다. (${short}) 실시간으로 재생하며 합치므로 영상 길이만큼 걸립니다 — 화면을 켜 두세요.`;
      renderProgress();
      setProgress({ progress: 0.02, estimatedRemainingSeconds: null, processedMB: 0, estimatedTotalMB: estimatedMB, modeLabel: '브라우저 내장 인코더' });
      return await window.VMMerger.mergeWithCanvasRecorder(items, state.preset, estimatedMB, onUpdate);
    }
  }

  async function startMerge(passthrough) {
    if (state.isMerging) return;
    if (!state.items.length) {
      await showAlert('오류', '병합할 동영상이 없습니다.');
      return;
    }
    const missing = missingCount();
    if (missing > 0) {
      await showAlert('오류', `원본 파일이 연결되지 않은 영상이 ${missing}개 있습니다. '원본 파일 연결'로 파일을 매칭한 뒤 병합하세요.`);
      return;
    }

    const snapshotItems = state.items.slice(); // 항목 객체는 공유 (cachedName 갱신 반영)
    const snapshotSourceMB = totalSourceMB();
    const snapshotEstimatedMB = estimatedOutputMB();
    const presetSnapshot = state.preset;
    const modeName = passthrough ? '패스스루 병합' : '하나로 합치기';

    closeMenu();
    state.isMerging = true;
    clearOutput();
    state.notice = '';
    state.engineLoading = null;
    state.mergeStart = performance.now();
    state.progress = { progress: 0, elapsedSeconds: 0, estimatedRemainingSeconds: null, processedMB: 0, estimatedTotalMB: 0, modeLabel: '준비' };
    state.mergeTimer = setInterval(tickElapsed, 250);
    renderAll();

    try {
      // 1) 대기 리스트 기록 저장 (캐시 On이면 영상 파일도 IndexedDB에 복사)
      try {
        await window.VMHistory.saveRecord({
          items: snapshotItems,
          modeName,
          presetRaw: presetSnapshot.raw,
          totalSourceMB: snapshotSourceMB,
          estimatedOutputMB: snapshotEstimatedMB,
          cacheVideos: state.cacheVideosEnabled,
        });
        state.records = await window.VMHistory.loadRecords();
        state.cacheSizeMB = await window.VMHistory.cacheSizeMB();
        renderHeader();
      } catch (err) {
        console.warn('[VM] 기록 저장 실패', err);
      }

      const initialTotalMB = passthrough ? snapshotSourceMB : snapshotEstimatedMB;
      state.progress = {
        progress: 0,
        elapsedSeconds: elapsedSeconds(),
        estimatedRemainingSeconds: null,
        processedMB: 0,
        estimatedTotalMB: initialTotalMB,
        modeLabel: passthrough ? '패스스루' : '재인코딩 합치기',
      };
      renderProgress();

      const onUpdate = (u) => {
        if (!state.isMerging) return;
        if (u.modeLabel) state.progress.modeLabel = u.modeLabel;
        if (u.progress != null) state.progress.progress = Math.max(0, Math.min(1, u.progress));
        if (u.processedMB != null) state.progress.processedMB = u.processedMB;
        if (u.estimatedTotalMB != null) state.progress.estimatedTotalMB = u.estimatedTotalMB;
        if (u.estimatedRemainingSeconds !== undefined) state.progress.estimatedRemainingSeconds = u.estimatedRemainingSeconds;
        state.progress.elapsedSeconds = elapsedSeconds();
        renderProgress();
      };

      let result = null;
      let switchNotice = '';

      if (passthrough) {
        try {
          await ensureEngineWithUI();
          result = await window.VMMerger.engine.mergePassthrough(snapshotItems, onUpdate);
        } catch (err) {
          if (err && err.name === 'PassthroughIncompatibleError') {
            switchNotice = `패스스루로 합칠 수 없어 재인코딩으로 자동 전환했습니다 — ${err.message}`;
            state.notice = switchNotice;
            state.progress = {
              progress: 0,
              elapsedSeconds: elapsedSeconds(),
              estimatedRemainingSeconds: null,
              processedMB: 0,
              estimatedTotalMB: snapshotEstimatedMB,
              modeLabel: '재인코딩 합치기',
            };
            renderProgress();
            result = await runReencodeWithFallback(snapshotItems, snapshotEstimatedMB, onUpdate);
          } else {
            // 패스스루 도중 FFmpeg 엔진 자체를 못 쓰는 경우 → 내장 인코더 재인코딩으로
            const isTrackErr = err && /비디오 트랙을 읽을 수 없습니다/.test(err.message || '');
            if (isTrackErr) throw err;
            switchNotice = `패스스루를 실행할 수 없어 재인코딩으로 자동 전환했습니다 — ${(err && err.message ? err.message.split('\n')[0] : '').slice(0, 120)}`;
            state.notice = switchNotice;
            state.progress = {
              progress: 0,
              elapsedSeconds: elapsedSeconds(),
              estimatedRemainingSeconds: null,
              processedMB: 0,
              estimatedTotalMB: snapshotEstimatedMB,
              modeLabel: '재인코딩 합치기',
            };
            renderProgress();
            result = await runReencodeWithFallback(snapshotItems, snapshotEstimatedMB, onUpdate);
          }
        }
      } else {
        result = await runReencodeWithFallback(snapshotItems, snapshotEstimatedMB, onUpdate);
      }

      if (!result || !result.blob || !result.blob.size) throw new Error('내보내기 실패: 결과 파일이 비어 있습니다.');

      const firstTitle = (snapshotItems[0] && snapshotItems[0].title) || 'merged.mp4';
      const url = URL.createObjectURL(result.blob);
      state.output = {
        blob: result.blob,
        url,
        ext: result.ext || 'mp4',
        baseName: buildOutputBase(firstTitle),
      };
      const finalMB = formatBytesMB(result.blob.size);
      state.notice = '';
      state.engineLoading = null;
      state.isMerging = false;
      clearInterval(state.mergeTimer);
      state.mergeTimer = null;
      renderAll();
      const outName = `${state.output.baseName}.${state.output.ext}`;
      if (switchNotice) toast(switchNotice, 4200);
      toast(`병합 완료: ${outName} (${finalMB.toFixed(2)} MB)`, 3600);
      $('listWrap').scrollTo({ top: $('listWrap').scrollHeight, behavior: 'smooth' });
    } catch (err) {
      console.error('[VM] 병합 실패', err);
      state.isMerging = false;
      state.engineLoading = null;
      state.notice = '';
      if (state.mergeTimer) clearInterval(state.mergeTimer);
      state.mergeTimer = null;
      renderAll();
      await showAlert('오류', `내보내기 실패: ${(err && err.message) || '알 수 없는 오류'}`);
    }
  }

  /* ----------------------------- 기록(히스토리) ----------------------------- */

  const historyOverlay = $('historyOverlay');

  async function openHistorySheet() {
    if (state.isMerging) return;
    state.backupText = null;
    state.records = await window.VMHistory.loadRecords();
    state.cacheSizeMB = await window.VMHistory.cacheSizeMB();
    renderHistorySheet();
    historyOverlay.hidden = false;
  }

  function closeHistorySheet() {
    historyOverlay.hidden = true;
  }

  function renderHistorySheet() {
    $('cacheToggle').checked = !!state.cacheVideosEnabled;
    $('cacheSizeText').textContent = `현재 캐시 사용량: ${Number(state.cacheSizeMB || 0).toFixed(1)} MB`;
    $('btnBackupExport').hidden = !state.backupText;

    const list = $('historyList');
    if (!state.records.length) {
      list.innerHTML = '<div class="hist-empty">저장된 병합 대기 리스트 기록이 없습니다.</div>';
      return;
    }
    list.innerHTML = state.records
      .map((rec) => {
        const titles = rec.entries.map((e) => e.title).join(' → ');
        return `
        <div class="hist-item" data-record-id="${esc(rec.id)}">
          <div class="hist-head">
            <span>${esc(fmtHistDate(rec.createdAt))} · ${esc(rec.modeName)}</span>
            <span class="hist-count">${rec.entries.length}개</span>
          </div>
          <div class="hist-meta">원본 ${Number(rec.totalSourceMB).toFixed(1)} MB · 합치기 예상 ${Number(rec.estimatedOutputMB).toFixed(1)} MB · ${esc(rec.presetRaw)}</div>
          <div class="hist-titles">${esc(titles)}</div>
          <div class="hist-actions">
            <button class="btn-primary small" type="button" data-rec-action="restore">리스트로 불러오기</button>
            <button class="btn-outline small danger" type="button" data-rec-action="delete">삭제</button>
          </div>
        </div>`;
      })
      .join('');
  }

  async function restoreRecord(record) {
    const restored = [];
    let missing = 0;
    for (const entry of record.entries) {
      const blob = await window.VMHistory.resolveEntryBlob(entry);
      if (blob) {
        const file = new File([blob], entry.title, { type: blob.type || 'video/mp4' });
        let meta = null;
        try {
          meta = await analyzeVideo(file);
        } catch (_) {
          meta = null;
        }
        restored.push({
          id: uuid(),
          file,
          title: entry.title,
          duration: (meta && meta.duration > 0 ? meta.duration : entry.duration) || 0,
          width: (meta && meta.width > 0 ? meta.width : entry.width) || 0,
          height: (meta && meta.height > 0 ? meta.height : entry.height) || 0,
          fileSizeMB: blob.size / (1024 * 1024) || entry.fileSizeMB || 0,
          thumbnail: (meta && meta.thumbnail) || null,
          missing: false,
          cachedName: entry.relativeOrSavedFileName,
          seq: nextSeq(),
        });
      } else {
        missing += 1;
        restored.push({
          id: uuid(),
          file: null,
          title: entry.title,
          duration: entry.duration || 0,
          width: entry.width || 0,
          height: entry.height || 0,
          fileSizeMB: entry.fileSizeMB || 0,
          thumbnail: null,
          missing: true,
          cachedName: null,
          seq: nextSeq(),
        });
      }
    }
    state.items = restored;
    const preset = PRESETS.find((p) => p.raw === record.presetRaw);
    if (preset) {
      state.preset = preset;
      try { localStorage.setItem(LS.preset, preset.raw); } catch (_) {}
    }
    renderAll();
    if (missing > 0) {
      await showAlert(
        '안내',
        `${restored.length}개 순서를 모두 불러왔습니다. 상단 '원본 파일 연결' 버튼을 눌러 원본 영상을 선택하면 미연결 ${missing}개에 자동으로 연결됩니다.`
      );
    }
  }

  async function relinkItem(item, file) {
    let meta = null;
    try {
      meta = await analyzeVideo(file);
    } catch (_) {
      meta = null;
    }
    const fileSizeMB = file.size / (1024 * 1024);
    item.file = file;
    item.missing = false;
    item.cachedName = null;
    if (meta) {
      if (meta.duration > 0) item.duration = meta.duration;
      if (meta.width > 0) item.width = meta.width;
      if (meta.height > 0) item.height = meta.height;
      if (meta.thumbnail) item.thumbnail = meta.thumbnail;
    }
    if (fileSizeMB > 0) item.fileSizeMB = fileSizeMB;
  }

  async function handleRelinkFiles(fileList) {
    const files = Array.from(fileList || []).filter(isLikelyVideo);
    if (!files.length) return;

    const byName = new Map();
    for (const f of files) if (!byName.has(f.name)) byName.set(f.name, f);

    const used = new Set();
    let linked = 0;

    // 1차: 파일 이름이 항목 제목과 같은 것 먼저 연결
    for (const item of state.items) {
      if (!item.missing) continue;
      const f = byName.get(item.title);
      if (f && !used.has(f)) {
        await relinkItem(item, f);
        used.add(f);
        linked += 1;
      }
    }
    // 2차: 남은 파일을 남은 미연결 항목에 선택한 순서 그대로 연결
    const leftovers = files.filter((f) => !used.has(f));
    for (const item of state.items) {
      if (!item.missing) continue;
      const f = leftovers.shift();
      if (!f) break;
      await relinkItem(item, f);
      linked += 1;
    }

    renderAll();
    const remaining = missingCount();
    if (remaining === 0) {
      await showAlert('안내', `${linked}개 영상을 순서 그대로 모두 연결했습니다.`);
    } else {
      await showAlert('안내', `${linked}개 연결 완료 (미연결 ${remaining}개 남음).`);
    }
  }

  async function deleteRecord(id) {
    state.records = await window.VMHistory.deleteRecord(id);
    state.cacheSizeMB = await window.VMHistory.cacheSizeMB();
    renderHistorySheet();
    renderHeader();
  }

  /* ----------------------------- 이벤트 바인딩 ----------------------------- */

  function bindEvents() {
    // 파일 선택
    $('btnPhoto').addEventListener('click', () => {
      state.insertAfterIndex = null;
      const inp = $('fileInputAlbum');
      inp.value = '';
      inp.click();
    });
    $('btnFile').addEventListener('click', () => {
      state.insertAfterIndex = null;
      const inp = $('fileInputFile');
      inp.value = '';
      inp.click();
    });
    $('fileInputAlbum').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      const after = state.insertAfterIndex;
      state.insertAfterIndex = null;
      e.target.value = '';
      await addFiles(files, after);
    });
    $('fileInputFile').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      const after = state.insertAfterIndex;
      state.insertAfterIndex = null;
      e.target.value = '';
      await addFiles(files, after);
    });

    // 헤더 도구
    $('btnHistory').addEventListener('click', openHistorySheet);
    $('btnSort').addEventListener('click', toggleSortMenu);
    $('btnPreset').addEventListener('click', togglePresetMenu);
    $('btnClearAll').addEventListener('click', async () => {
      if (!state.items.length || state.isMerging) return;
      const ok = await showConfirm({
        title: '대기 리스트를 모두 지울까요?',
        message: '원본 파일은 삭제되지 않으며, 현재 대기 리스트만 비웁니다.',
        confirmLabel: `전체 삭제 (${state.items.length}개)`,
        cancelLabel: '취소',
        destructive: true,
      });
      if (ok) await clearAllItems();
    });
    $('btnTheme').addEventListener('click', cycleTheme);

    // 미싱 배너
    $('btnRelink').addEventListener('click', () => {
      const inp = $('fileInputRelink');
      inp.value = '';
      inp.click();
    });
    $('fileInputRelink').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      await handleRelinkFiles(files);
    });

    // 클립 그리드 — 클릭 위임
    $('clipGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const card = btn.closest('.clip-card');
      if (!card) return;
      const index = Number(card.dataset.index);
      const action = btn.dataset.action;
      if (action === 'grip') return;
      if (state.isMerging) return;
      if (action === 'play') {
        playItem(state.items[index]);
      } else if (action === 'dup') {
        duplicateItem(index);
      } else if (action === 'move') {
        moveItem(index, Number(btn.dataset.target));
      } else if (action === 'insert') {
        state.insertAfterIndex = index;
        const inp = $('fileInputFile');
        inp.value = '';
        inp.click();
      } else if (action === 'remove') {
        removeItem(index);
      }
    });

    // 클립 그리드 — 포인터로 순서 끌기 (터치 + 마우스)
    $('clipGrid').addEventListener('pointerdown', onGripPointerDown);

    // 병합 버튼
    $('btnMergeReencode').addEventListener('click', () => startMerge(false));
    $('btnMergePassthrough').addEventListener('click', () => startMerge(true));

    // 저장 바
    $('fileNameInput').addEventListener('input', (e) => {
      if (state.output) setOutputName(e.target.value);
    });
    $('fileNameInput').addEventListener('blur', () => {
      if (state.output) {
        setOutputName($('fileNameInput').value);
      }
    });
    $('btnClearName').addEventListener('click', () => {
      if (!state.output) return;
      $('fileNameInput').value = '';
      setOutputName('');
      $('fileNameInput').focus();
    });
    $('chipHyphen').addEventListener('click', () => {
      if (!state.output) return;
      const base = state.output.baseName || '';
      if (!base.endsWith('-')) setOutputName(`${base}-`);
      $('fileNameInput').value = state.output.baseName;
    });
    $('chipDate').addEventListener('click', () => {
      if (!state.output) return;
      const d = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
      setOutputName(`${state.output.baseName || ''}${stamp}`);
      $('fileNameInput').value = state.output.baseName;
    });
    $('chipSpace').addEventListener('click', () => {
      if (!state.output) return;
      setOutputName(String(state.output.baseName || '').replace(/\s+/g, '_'));
      $('fileNameInput').value = state.output.baseName;
    });
    $('chipNum').addEventListener('click', () => {
      if (!state.output) return;
      const base = state.output.baseName || '';
      const m = /(\d+)$/.exec(base);
      const next = m ? base.slice(0, -m[1].length) + String(parseInt(m[1], 10) + 1) : `${base}1`;
      setOutputName(next);
      $('fileNameInput').value = state.output.baseName;
    });
    $('btnPreviewOutput').addEventListener('click', previewOutput);
    $('btnDownload').addEventListener('click', downloadOutput);
    $('btnShare').addEventListener('click', shareOutput);

    // 미리보기 모달
    $('btnPreviewShare').addEventListener('click', sharePreviewToExternalApp);
    $('btnPreviewClose').addEventListener('click', closePreview);
    previewModal.addEventListener('click', (e) => {
      if (e.target === previewModal) closePreview();
    });

    // 기록 시트
    $('btnHistoryClose').addEventListener('click', closeHistorySheet);
    historyOverlay.addEventListener('click', (e) => {
      if (e.target === historyOverlay) closeHistorySheet();
    });
    $('cacheToggle').addEventListener('change', (e) => {
      state.cacheVideosEnabled = !!e.target.checked;
      try { localStorage.setItem(LS.cache, state.cacheVideosEnabled ? '1' : '0'); } catch (_) {}
      toast(state.cacheVideosEnabled ? '다음 병합부터 영상 파일을 캐시에 저장합니다.' : '영상 파일 캐시 저장을 끕니다.');
    });
    $('btnClearCache').addEventListener('click', async () => {
      try {
        await window.VMHistory.clearCacheOnly();
        state.cacheSizeMB = await window.VMHistory.cacheSizeMB();
        renderHistorySheet();
        toast('캐시 파일을 비웠습니다.');
      } catch (err) {
        await showAlert('오류', `캐시 비우기 실패: ${err.message || err}`);
      }
    });
    $('btnBackupCreate').addEventListener('click', async () => {
      try {
        state.backupText = await window.VMHistory.exportBackupText();
        renderHistorySheet();
        await showAlert('안내', "백업 JSON을 생성했습니다. '백업 내보내기'로 파일 앱 등에 저장한 뒤 새 앱에서 가져오세요.");
      } catch (err) {
        await showAlert('오류', `백업 내보내기 실패: ${err.message || err}`);
      }
    });
    $('btnBackupExport').addEventListener('click', async () => {
      if (!state.backupText) return;
      const name = 'VideoMerger_Records_Backup.json';
      const blob = new Blob([state.backupText], { type: 'application/json' });
      if (navigator.canShare && typeof navigator.share === 'function') {
        try {
          const file = new File([blob], name, { type: 'application/json' });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: name });
            return;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      triggerBlobDownload(blob, name);
      toast(`백업 파일 저장 시작: ${name}`);
    });
    $('btnBackupImport').addEventListener('click', () => {
      const inp = $('fileInputBackup');
      inp.value = '';
      inp.click();
    });
    $('fileInputBackup').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        state.records = await window.VMHistory.importBackupText(text);
        state.cacheSizeMB = await window.VMHistory.cacheSizeMB();
        renderHistorySheet();
        renderHeader();
        await showAlert('안내', `기록 백업을 가져왔습니다. (총 ${state.records.length}개)`);
      } catch (err) {
        await showAlert('오류', `백업 가져오기 실패: ${err.message || err}`);
      }
    });
    $('historyList').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-rec-action]');
      if (!btn) return;
      const itemEl = btn.closest('.hist-item');
      if (!itemEl) return;
      const id = itemEl.dataset.recordId;
      const rec = state.records.find((r) => r.id === id);
      if (!rec) return;
      if (btn.dataset.recAction === 'restore') {
        closeHistorySheet();
        await restoreRecord(rec);
      } else if (btn.dataset.recAction === 'delete') {
        await deleteRecord(id);
      }
    });

    // 외부 파일 드래그앤드롭
    bindFileDrop();

    // 키보드
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!dialogModal.hidden) {
          const cancel = dialogActions.find((a) => !a.primary && !a.destructive) || dialogActions[0];
          if (cancel && typeof cancel._cb === 'function') cancel._cb();
          else closeDialog();
        } else if (activeMenu) {
          closeMenu();
        } else if (!previewModal.hidden) {
          closePreview();
        } else if (!historyOverlay.hidden) {
          closeHistorySheet();
        }
      }
    });

    window.addEventListener('resize', () => {
      if (activeMenu) closeMenu();
    });
  }

  /* ----------------------------- 포인터 드래그 정렬 ----------------------------- */

  let cardDrag = null;

  function onGripPointerDown(e) {
    if (state.isMerging) return;
    if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
    const grip = e.target.closest && e.target.closest('[data-action="grip"]');
    if (!grip) return;
    const card = grip.closest('.clip-card');
    if (!card) return;
    e.preventDefault();
    const from = Number(card.dataset.index);
    cardDrag = { pointerId: e.pointerId, from, target: from, card, dropEl: null };
    card.classList.add('dragging');
    try { grip.setPointerCapture(e.pointerId); } catch (_) {}
    window.addEventListener('pointermove', onGripPointerMove, { passive: false });
    window.addEventListener('pointerup', onGripPointerUp, { once: true });
    window.addEventListener('pointercancel', onGripPointerUp, { once: true });
  }

  function onGripPointerMove(e) {
    if (!cardDrag || e.pointerId !== cardDrag.pointerId) return;
    e.preventDefault();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const overCard = el && el.closest ? el.closest('.clip-card') : null;
    if (cardDrag.dropEl && cardDrag.dropEl !== overCard) {
      cardDrag.dropEl.classList.remove('drop-target');
      cardDrag.dropEl = null;
    }
    if (overCard && overCard !== cardDrag.card) {
      overCard.classList.add('drop-target');
      cardDrag.dropEl = overCard;
      cardDrag.target = Number(overCard.dataset.index);
    } else {
      cardDrag.target = cardDrag.from;
    }
  }

  function onGripPointerUp() {
    if (!cardDrag) return;
    window.removeEventListener('pointermove', onGripPointerMove);
    const { from, target, card, dropEl } = cardDrag;
    card.classList.remove('dragging');
    if (dropEl) dropEl.classList.remove('drop-target');
    cardDrag = null;
    if (target !== from && Number.isFinite(target)) moveItem(from, target);
  }

  /* ----------------------------- 외부 파일 드래그앤드롭 ----------------------------- */

  function bindFileDrop() {
    const overlay = $('dropOverlay');
    let depth = 0;

    const hasFiles = (e) => {
      const dt = e.dataTransfer;
      if (!dt) return false;
      if (dt.types) {
        for (const t of dt.types) if (t === 'Files') return true;
      }
      return false;
    };

    window.addEventListener('dragenter', (e) => {
      if (state.isMerging) return;
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      overlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (state.isMerging) return;
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.hidden = true;
      if (state.isMerging) return;
      const files = e.dataTransfer ? e.dataTransfer.files : null;
      if (!files || !files.length) return;
      let after = null;
      const card = e.target && e.target.closest ? e.target.closest('.clip-card') : null;
      if (card) after = Number(card.dataset.index);
      await addFiles(files, after);
    });
  }

  /* ----------------------------- 시작 ----------------------------- */

  function loadSettings() {
    try {
      const t = localStorage.getItem(LS.theme);
      if (THEME_ORDER.indexOf(t) >= 0) state.theme = t;
      const p = localStorage.getItem(LS.preset);
      const preset = PRESETS.find((x) => x.raw === p);
      if (preset) state.preset = preset;
      const c = localStorage.getItem(LS.cache);
      if (c === '0') state.cacheVideosEnabled = false;
      else if (c === '1') state.cacheVideosEnabled = true;
    } catch (_) {}
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('[VM] Service Worker 등록 실패', err);
    });
  }

  async function init() {
    // Service Worker 등록 (상대경로 — /vm/ 같은 하위 경로에서도 scope가 ./) — 가장 먼저 시작
    if (document.readyState === 'complete') registerServiceWorker();
    else window.addEventListener('load', registerServiceWorker, { once: true });

    loadSettings();
    applyTheme();
    bindEvents();
    renderAll();

    try {
      state.records = await window.VMHistory.loadRecords();
      window.VMHistory.cacheSizeMB().then((mb) => {
        state.cacheSizeMB = mb;
      });
      renderHeader();
    } catch (err) {
      console.warn('[VM] 기록 불러오기 실패', err);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
