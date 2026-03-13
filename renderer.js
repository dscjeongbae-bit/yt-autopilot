/**
 * YT Autopilot v2.0 — renderer.js
 * 순수 바닐라 JS (모듈/import 없음)
 * window.ytAutopilot API (preload.js contextBridge) 사용
 */

'use strict';

// ────────────────────────────────────────────────
// 전역 상태
// ────────────────────────────────────────────────
const state = {
  currentStep: 1,
  steps: [1, 2, 3, 4, 5, 6, 7].map(function(i) {
    return { id: i, status: 'pending' };
  }),

  // Step 1 입력
  input: {
    topic: '',
    videoType: 'shorts',
    duration: 30,
    channel: 'waterwel',
    assetFolder: null,
    style: 'tutorial',
    tone: 'friendly'
  },

  // Step 2 에셋
  assets: {
    indexPath: null,
    all: [],
    matched: [],
    warnings: []
  },

  // Step 3 스크립트
  scripts: [],
  selectedScript: null,

  // Step 4-6 제작
  production: {
    running: false,
    segments: [],
    outputPath: null
  },

  // Step 7 업로드
  upload: {
    channel: 'waterwel',
    privacy: 'private'
  }
};

// 이벤트 구독 해제 핸들러 저장
let _unsubProgress = null;
let _unsubLog = null;
let _unsubError = null;

// 드래그 앤 드롭 상태
let _dragSrcId = null;

// ────────────────────────────────────────────────
// 유틸리티 함수
// ────────────────────────────────────────────────

/**
 * 초 → "1:30" 형식
 */
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return '0:00';
  var s = Math.floor(seconds);
  var m = Math.floor(s / 60);
  var sec = s % 60;
  return m + ':' + (sec < 10 ? '0' : '') + sec;
}

/**
 * 바이트 → "1.2 MB" 형식
 */
function formatFileSize(bytes) {
  if (!bytes || isNaN(bytes)) return '0 B';
  var b = Number(bytes);
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
  return (b / 1024 / 1024 / 1024).toFixed(1) + ' GB';
}

/**
 * HTML 이스케이프
 */
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 에러 토스트 알림
 */
function showError(message) {
  _showToast(message, 'error');
}

/**
 * 성공 토스트 알림
 */
function showSuccess(message) {
  _showToast(message, 'success');
}

/**
 * 정보 토스트 알림
 */
function showInfo(message) {
  _showToast(message, 'info');
}

function _showToast(message, type) {
  var container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.style.cssText = [
      'position:fixed', 'bottom:80px', 'right:20px',
      'z-index:9999', 'display:flex', 'flex-direction:column', 'gap:8px'
    ].join(';');
    document.body.appendChild(container);
  }

  var colors = {
    error:   { bg: '#450a0a', border: '#7f1d1d', text: '#fca5a5', icon: '✕' },
    success: { bg: '#052e16', border: '#166534', text: '#4ade80', icon: '✓' },
    info:    { bg: '#0c1a3a', border: '#1e3a6e', text: '#93c5fd', icon: 'ℹ' }
  };
  var c = colors[type] || colors.info;

  var toast = document.createElement('div');
  toast.style.cssText = [
    'display:flex', 'align-items:center', 'gap:10px',
    'background:' + c.bg,
    'border:1px solid ' + c.border,
    'border-radius:10px',
    'padding:11px 16px',
    'font-size:13px',
    'color:' + c.text,
    'min-width:220px', 'max-width:360px',
    'box-shadow:0 4px 20px rgba(0,0,0,0.5)',
    'animation:fadeIn .25s ease'
  ].join(';');
  toast.innerHTML = '<span style="font-weight:700">' + c.icon + '</span>' +
    '<span>' + escHtml(message) + '</span>';
  container.appendChild(toast);

  setTimeout(function() {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity .3s';
    setTimeout(function() {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 300);
  }, 3500);
}

/**
 * 특정 요소에 로딩 스피너 표시/숨김
 */
function showLoading(elementId, show) {
  var el = document.getElementById(elementId);
  if (!el) return;
  if (show) {
    el.setAttribute('data-original-html', el.innerHTML);
    el.innerHTML = '<span style="display:inline-flex;align-items:center;gap:8px">' +
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
      ' style="animation:spin 1s linear infinite">' +
      '<circle cx="12" cy="12" r="10" stroke-opacity=".25"/>' +
      '<path d="M12 2a10 10 0 0 1 10 10"/></svg>' +
      '처리 중...</span>';
    el.disabled = true;
  } else {
    var orig = el.getAttribute('data-original-html');
    if (orig) { el.innerHTML = orig; el.removeAttribute('data-original-html'); }
    el.disabled = false;
  }
}

// CSS spin 애니메이션 주입 (한 번만)
(function() {
  if (!document.getElementById('rendererStyles')) {
    var style = document.createElement('style');
    style.id = 'rendererStyles';
    style.textContent = [
      '@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
      '@keyframes fadeIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}',
      '@keyframes pulse{0%,100%{opacity:1}50%{opacity:.45}}',
      '.seg-processing{animation:pulse 1.2s infinite}',
      '.asset-card{cursor:grab;user-select:none;transition:all .15s}',
      '.asset-card:active{cursor:grabbing}',
      '.asset-card.drag-over{border-color:#388bfd!important;background:#0c1a3a!important}',
      '.script-card-wrap{transition:border-color .15s,background .15s}',
      '.script-card-wrap.selected-card{border-color:#388bfd;background:#0a1628}',
      '.api-key-field{position:relative}',
      '.api-key-field .eye-btn{position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:none;color:var(--mute);cursor:pointer;font-size:14px;padding:0}',
      '.log-entry{display:flex;gap:8px;margin-bottom:3px;line-height:1.6;font-size:12px;font-family:monospace}',
      '.log-entry .ts{color:var(--mute);flex-shrink:0}',
      '.log-entry.level-error .msg{color:#fca5a5}',
      '.log-entry.level-success .msg{color:#4ade80}',
      '.log-entry.level-info .msg{color:#93c5fd}',
      '.log-entry.level-warn .msg{color:#fcd34d}',
      '.log-entry.level-log .msg{color:var(--text)}',
      '.step-nav-item{display:flex;align-items:center;padding:8px 14px;border-radius:8px;font-size:13px;color:var(--mute);cursor:default;gap:10px;transition:all .15s;margin-bottom:2px}',
      '.step-nav-item.active{background:var(--raised);color:var(--hi);font-weight:600}',
      '.step-nav-item.done{color:var(--green)}',
      '.step-nav-item.error{color:var(--red)}',
      '.step-num{width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;background:var(--raised);border:1px solid var(--border)}',
      '.step-nav-item.active .step-num{background:#0c1a3a;border-color:#1e3a6e;color:#79c0ff}',
      '.step-nav-item.done .step-num{background:#052e16;border-color:#166534;color:#4ade80}',
      '.step-nav-item.error .step-num{background:#450a0a;border-color:#7f1d1d;color:#fca5a5}',
      '.prod-segment-card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:8px;transition:border-color .15s}',
      '.prod-segment-card.seg-done{border-color:#166534}',
      '.prod-segment-card.seg-error{border-color:#7f1d1d}',
      '.prod-segment-card.seg-active{border-color:#1e3a6e;animation:pulse 1.5s infinite}',
      '.usage-badge{cursor:pointer;user-select:none;transition:all .12s}',
      '.usage-badge:hover{filter:brightness(1.2)}'
    ].join('\n');
    document.head.appendChild(style);
  }
})();

// ────────────────────────────────────────────────
// 전체 진행률 바
// ────────────────────────────────────────────────

/**
 * 하단 전체 진행률 바 업데이트
 */
function updateOverallProgress(percent, statusText) {
  var fill = document.getElementById('overallProgressFill');
  var label = document.getElementById('overallProgressLabel');
  var pct = document.getElementById('overallProgressPct');

  if (fill) fill.style.width = Math.min(100, Math.max(0, percent)) + '%';
  if (label) label.textContent = statusText || '';
  if (pct) pct.textContent = Math.round(percent) + '%';
}

// ────────────────────────────────────────────────
// 로그 패널
// ────────────────────────────────────────────────

var _logEntries = [];

/**
 * 로그 패널 열기/닫기 토글
 */
function toggleLog() {
  var panel = document.getElementById('logPanel');
  if (!panel) return;
  var hidden = panel.style.display === 'none' || panel.style.display === '';
  panel.style.display = hidden ? 'flex' : 'none';
  var btn = document.getElementById('btnToggleLog');
  if (btn) btn.textContent = hidden ? '로그 닫기 ▾' : '로그 ▸';
}

/**
 * 로그 항목 추가
 * @param {object} entry - { level, message, timestamp }
 */
function addLog(entry) {
  if (!entry) return;
  var e = {
    level: entry.level || 'log',
    message: entry.message || '',
    timestamp: entry.timestamp || new Date().toISOString()
  };
  _logEntries.push(e);

  // 최대 500줄 유지
  if (_logEntries.length > 500) _logEntries.shift();

  _appendLogLine(e);
}

function _appendLogLine(entry) {
  var container = document.getElementById('logContent');
  if (!container) return;

  var ts = '';
  try {
    ts = new Date(entry.timestamp).toLocaleTimeString('ko-KR', { hour12: false });
  } catch (e) {
    ts = '--:--:--';
  }

  var div = document.createElement('div');
  div.className = 'log-entry level-' + escHtml(entry.level);
  div.innerHTML = '<span class="ts">' + escHtml(ts) + '</span>' +
    '<span class="msg">' + escHtml(entry.message) + '</span>';
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

/**
 * 로그 초기화
 */
function clearLog() {
  _logEntries = [];
  var container = document.getElementById('logContent');
  if (container) container.innerHTML = '';
}

// ────────────────────────────────────────────────
// 스텝 네비게이션
// ────────────────────────────────────────────────

var STEP_INFO = [
  { id: 1, label: '기본 설정',    icon: '①' },
  { id: 2, label: '에셋 큐레이션', icon: '②' },
  { id: 3, label: '스크립트 선택', icon: '③' },
  { id: 4, label: 'TTS 생성',    icon: '④' },
  { id: 5, label: '이미지/영상 생성', icon: '⑤' },
  { id: 6, label: '최종 합성',   icon: '⑥' },
  { id: 7, label: 'YouTube 업로드', icon: '⑦' }
];

/**
 * 사이드바 스텝 네비게이션 렌더링
 */
function renderStepNav() {
  var nav = document.getElementById('stepNav');
  if (!nav) return;

  nav.innerHTML = state.steps.map(function(step) {
    var info = STEP_INFO.find(function(s) { return s.id === step.id; });
    if (!info) return '';
    var cls = 'step-nav-item';
    if (step.status === 'active') cls += ' active';
    else if (step.status === 'done') cls += ' done';
    else if (step.status === 'error') cls += ' error';

    var numContent = step.status === 'done' ? '✓'
      : step.status === 'error' ? '✕'
      : String(step.id);

    return '<div class="' + cls + '" data-step="' + step.id + '">' +
      '<div class="step-num">' + numContent + '</div>' +
      '<span>' + escHtml(info.label) + '</span>' +
      '</div>';
  }).join('');
}

/**
 * 특정 스텝으로 이동
 * @param {number} stepId
 */
function goToStep(stepId) {
  var panels = document.querySelectorAll('.step-panel');
  panels.forEach(function(p) { p.style.display = 'none'; });

  var target = document.getElementById('step-panel-' + stepId);
  if (target) target.style.display = 'block';

  // 이전 active → pending (done 제외)
  state.steps.forEach(function(step) {
    if (step.status === 'active') step.status = 'pending';
  });

  setStepStatus(stepId, 'active');
  state.currentStep = stepId;
  renderStepNav();
  updateOverallProgress(((stepId - 1) / 7) * 100, STEP_INFO[stepId - 1]?.label || '');
}

/**
 * 스텝 상태 변경
 * @param {number} stepId
 * @param {string} status - 'pending'|'active'|'done'|'error'
 */
function setStepStatus(stepId, status) {
  var step = state.steps.find(function(s) { return s.id === stepId; });
  if (step) {
    step.status = status;
    renderStepNav();
  }
}

// ────────────────────────────────────────────────
// STEP 1 — 기본 설정
// ────────────────────────────────────────────────

/**
 * Step 1 패널 초기화 (이벤트 리스너)
 */
function initStep1() {
  var btnSelectFolder = document.getElementById('btnSelectFolder');
  if (btnSelectFolder) {
    btnSelectFolder.addEventListener('click', handleSelectFolder);
  }

  var btnStep1Next = document.getElementById('btnStep1Next');
  if (btnStep1Next) {
    btnStep1Next.addEventListener('click', handleStep1Next);
  }

  // 폼 입력값 → state 실시간 동기화
  var topicEl = document.getElementById('inputTopic');
  if (topicEl) {
    topicEl.addEventListener('input', function() {
      state.input.topic = this.value.trim();
    });
  }

  var videoTypeEl = document.getElementById('selectVideoType');
  if (videoTypeEl) {
    videoTypeEl.addEventListener('change', function() {
      state.input.videoType = this.value;
      updateDurationOptions();
    });
  }

  var durationEl = document.getElementById('inputDuration');
  if (durationEl) {
    durationEl.addEventListener('input', function() {
      state.input.duration = parseInt(this.value) || 30;
    });
  }

  var channelEl = document.getElementById('selectChannel');
  if (channelEl) {
    channelEl.addEventListener('change', function() {
      state.input.channel = this.value;
    });
  }

  var styleEl = document.getElementById('selectStyle');
  if (styleEl) {
    styleEl.addEventListener('change', function() {
      state.input.style = this.value;
    });
  }

  var toneEl = document.getElementById('selectTone');
  if (toneEl) {
    toneEl.addEventListener('change', function() {
      state.input.tone = this.value;
    });
  }
}

function updateDurationOptions() {
  var durationEl = document.getElementById('inputDuration');
  if (!durationEl) return;
  if (state.input.videoType === 'shorts') {
    durationEl.max = 60;
    if (state.input.duration > 60) {
      state.input.duration = 60;
      durationEl.value = 60;
    }
  } else {
    durationEl.max = 1800;
  }
}

async function handleSelectFolder() {
  try {
    var path = await window.ytAutopilot.selectAssetFolder();
    if (!path) return;
    state.input.assetFolder = path;
    var display = document.getElementById('selectedFolderPath');
    if (display) display.textContent = path;
    var folderCard = document.getElementById('folderSelectedCard');
    if (folderCard) folderCard.style.display = 'flex';
    showSuccess('폴더 선택 완료: ' + path);
  } catch (err) {
    showError('폴더 선택 실패: ' + (err.message || err));
  }
}

/**
 * Step 1 → 다음 단계 처리
 */
async function handleStep1Next() {
  // 유효성 검사
  var topicEl = document.getElementById('inputTopic');
  if (topicEl) state.input.topic = topicEl.value.trim();

  if (!state.input.topic) {
    showError('주제(키워드)를 입력해주세요.');
    if (topicEl) topicEl.focus();
    return;
  }

  showLoading('btnStep1Next', true);
  setStepStatus(1, 'active');

  try {
    if (state.input.assetFolder) {
      // 에셋 폴더가 있으면 분석 후 Step 2로
      addLog({ level: 'info', message: '에셋 폴더 분석 중: ' + state.input.assetFolder });

      var analyzeRes = await window.ytAutopilot.analyzeAssets(state.input.assetFolder);
      if (!analyzeRes || !analyzeRes.assets) throw new Error('에셋 분석 실패');

      state.assets.indexPath = analyzeRes.indexPath;
      state.assets.all = analyzeRes.assets || [];

      addLog({ level: 'info', message: '에셋 매칭 중...' });
      var matchRes = await window.ytAutopilot.matchAssets(state.input.topic, analyzeRes.indexPath);

      state.assets.matched = (matchRes && matchRes.matched) ? matchRes.matched : [];
      state.assets.warnings = (matchRes && matchRes.warnings) ? matchRes.warnings : [];

      addLog({ level: 'success', message: '에셋 분석 완료 — ' + state.assets.matched.length + '개 매칭' });

      setStepStatus(1, 'done');
      renderAssetGrid();
      renderWarnings();
      goToStep(2);
    } else {
      // 에셋 폴더 없으면 Step 3 (스크립트)으로 건너뜀
      setStepStatus(1, 'done');
      setStepStatus(2, 'done'); // 에셋 단계 스킵
      goToStep(3);
    }
  } catch (err) {
    setStepStatus(1, 'error');
    showError('Step 1 처리 실패: ' + (err.message || err));
    addLog({ level: 'error', message: 'Step 1 오류: ' + (err.message || err) });
  } finally {
    showLoading('btnStep1Next', false);
  }
}

// ────────────────────────────────────────────────
// STEP 2 — 에셋 큐레이션
// ────────────────────────────────────────────────

var USAGE_TYPES = ['누끼용', '직접사용', '참고', '영상'];
var USAGE_BADGE_COLORS = {
  '누끼용':  { bg: '#0c1a3a', border: '#1e3a6e', text: '#93c5fd' },
  '직접사용': { bg: '#052e16', border: '#166534', text: '#4ade80' },
  '참고':    { bg: '#1c1c1c', border: '#484f58', text: '#adbac7' },
  '영상':    { bg: '#1e0a3c', border: '#4c1d95', text: '#d2a8ff' }
};

/**
 * 에셋 그리드 렌더링
 */
function renderAssetGrid() {
  var grid = document.getElementById('assetGrid');
  if (!grid) return;

  var items = state.assets.matched.length ? state.assets.matched : state.assets.all;

  if (!items.length) {
    grid.innerHTML = '<div style="text-align:center;color:var(--mute);padding:40px;grid-column:1/-1">' +
      '에셋이 없습니다. Step 1에서 폴더를 선택하거나 에셋을 추가해주세요.</div>';
    return;
  }

  grid.innerHTML = items.map(function(asset) {
    return renderAssetCard(asset);
  }).join('');

  // 드래그 앤 드롭 이벤트 등록
  _setupDragDrop(grid);
}

function renderAssetCard(asset) {
  if (!asset || !asset.id) return '';
  var usage = asset.usage || '직접사용';
  var color = USAGE_BADGE_COLORS[usage] || USAGE_BADGE_COLORS['참고'];
  var thumb = asset.thumbnailPath || asset.path || '';
  var name = asset.name || asset.id || '알 수 없음';
  var ext = (asset.ext || '').toUpperCase();

  var imgHtml = thumb
    ? '<img src="' + escHtml(thumb) + '" style="width:100%;height:90px;object-fit:cover;border-radius:6px;margin-bottom:8px;background:var(--bg)" loading="lazy" onerror="this.style.display=\'none\'">'
    : '<div style="width:100%;height:90px;border-radius:6px;background:var(--raised);display:flex;align-items:center;justify-content:center;margin-bottom:8px;font-size:24px;color:var(--mute)">' +
      (ext === 'MP4' || ext === 'MOV' || ext === 'AVI' ? '🎬' : '🖼') + '</div>';

  return '<div class="asset-card" id="ac_' + escHtml(asset.id) + '" draggable="true"' +
    ' style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px">' +
    imgHtml +
    '<div style="font-size:12px;font-weight:600;color:var(--hi);margin-bottom:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escHtml(name) + '">' + escHtml(name) + '</div>' +
    '<div style="display:flex;align-items:center;justify-content:space-between">' +
    '<span class="usage-badge" data-asset-id="' + escHtml(asset.id) + '" data-usage="' + escHtml(usage) + '"' +
    ' style="background:' + color.bg + ';border:1px solid ' + color.border + ';color:' + color.text + ';border-radius:5px;padding:2px 8px;font-size:11px;font-weight:700"' +
    ' onclick="cycleAssetUsage(\'' + escHtml(asset.id) + '\')">' + escHtml(usage) + '</span>' +
    '<button onclick="handleAssetRemove(\'' + escHtml(asset.id) + '\')" style="background:none;border:none;color:var(--mute);font-size:16px;cursor:pointer;padding:0 2px;line-height:1" title="삭제">×</button>' +
    '</div>' +
    '</div>';
}

/**
 * 에셋 사용 타입 순환 변경 (badge 클릭)
 */
function cycleAssetUsage(assetId) {
  handleUsageChange(assetId, null); // null → 다음 타입으로 순환
}

/**
 * 에셋 사용 타입 변경
 */
function handleUsageChange(assetId, newUsage) {
  var lists = [state.assets.matched, state.assets.all];
  for (var li = 0; li < lists.length; li++) {
    var asset = lists[li].find(function(a) { return a.id === assetId; });
    if (asset) {
      if (newUsage) {
        asset.usage = newUsage;
      } else {
        // 순환
        var idx = USAGE_TYPES.indexOf(asset.usage || '직접사용');
        asset.usage = USAGE_TYPES[(idx + 1) % USAGE_TYPES.length];
      }
      // 해당 카드만 업데이트
      var cardEl = document.getElementById('ac_' + assetId);
      if (cardEl) {
        var newCard = document.createElement('div');
        newCard.innerHTML = renderAssetCard(asset);
        var inner = newCard.firstElementChild;
        if (inner) {
          cardEl.parentNode.replaceChild(inner, cardEl);
          var grid = document.getElementById('assetGrid');
          if (grid) _setupDragDrop(grid);
        }
      }
      break;
    }
  }
}

/**
 * 에셋 제거
 */
function handleAssetRemove(assetId) {
  state.assets.matched = state.assets.matched.filter(function(a) { return a.id !== assetId; });
  state.assets.all = state.assets.all.filter(function(a) { return a.id !== assetId; });
  renderAssetGrid();
}

/**
 * 파일 선택으로 에셋 추가
 */
async function handleAddAsset() {
  try {
    var path = await window.ytAutopilot.selectFile([
      { name: '이미지/영상', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'mov', 'avi'] }
    ]);
    if (!path) return;

    var parts = path.split(/[/\\]/);
    var filename = parts[parts.length - 1];
    var extMatch = filename.match(/\.([^.]+)$/);
    var ext = extMatch ? extMatch[1].toLowerCase() : '';
    var isVideo = ['mp4', 'mov', 'avi', 'webm'].indexOf(ext) !== -1;

    var newAsset = {
      id: 'manual_' + Date.now(),
      name: filename,
      path: path,
      ext: ext,
      usage: isVideo ? '영상' : '직접사용',
      manual: true
    };

    state.assets.all.push(newAsset);
    state.assets.matched.push(newAsset);
    renderAssetGrid();
    showSuccess('에셋 추가 완료: ' + filename);
  } catch (err) {
    showError('에셋 추가 실패: ' + (err.message || err));
  }
}

/**
 * 경고 표시 (누락 에셋 타입 등)
 */
function renderWarnings() {
  var container = document.getElementById('assetWarnings');
  if (!container) return;

  if (!state.assets.warnings || !state.assets.warnings.length) {
    container.style.display = 'none';
    return;
  }

  container.style.display = 'block';
  container.innerHTML = '<div style="background:#2d1a00;border:1px solid #78350f;border-radius:8px;padding:12px 14px">' +
    '<div style="font-size:12px;font-weight:700;color:#fcd34d;margin-bottom:8px">⚠ 에셋 경고</div>' +
    state.assets.warnings.map(function(w) {
      return '<div style="font-size:12px;color:#fbbf24;margin-bottom:3px">• ' + escHtml(w) + '</div>';
    }).join('') +
    '</div>';
}

/**
 * 드래그 앤 드롭 설정 (HTML5 draggable)
 */
function _setupDragDrop(grid) {
  if (!grid) return;
  var cards = grid.querySelectorAll('.asset-card');
  cards.forEach(function(card) {
    card.addEventListener('dragstart', _onDragStart);
    card.addEventListener('dragover', _onDragOver);
    card.addEventListener('dragleave', _onDragLeave);
    card.addEventListener('drop', _onDrop);
    card.addEventListener('dragend', _onDragEnd);
  });
}

function _getAssetIdFromCard(card) {
  return card.id ? card.id.replace('ac_', '') : null;
}

function _onDragStart(e) {
  _dragSrcId = _getAssetIdFromCard(this);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', _dragSrcId);
  setTimeout(function() { }, 0);
}

function _onDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  this.classList.add('drag-over');
}

function _onDragLeave() {
  this.classList.remove('drag-over');
}

function _onDrop(e) {
  e.preventDefault();
  this.classList.remove('drag-over');
  var targetId = _getAssetIdFromCard(this);
  if (!_dragSrcId || _dragSrcId === targetId) return;

  // matched 배열 재정렬
  var arr = state.assets.matched;
  var srcIdx = arr.findIndex(function(a) { return a.id === _dragSrcId; });
  var tgtIdx = arr.findIndex(function(a) { return a.id === targetId; });
  if (srcIdx === -1 || tgtIdx === -1) return;

  var item = arr.splice(srcIdx, 1)[0];
  arr.splice(tgtIdx, 0, item);
  renderAssetGrid();
}

function _onDragEnd() {
  _dragSrcId = null;
  document.querySelectorAll('.asset-card').forEach(function(c) { c.classList.remove('drag-over'); });
}

/**
 * Step 2 → 다음 (Step 3)
 */
async function handleStep2Next() {
  setStepStatus(2, 'done');
  goToStep(3);
}

// ────────────────────────────────────────────────
// STEP 3 — 스크립트 선택
// ────────────────────────────────────────────────

/**
 * 스크립트 생성 요청
 */
async function handleGenerateScripts() {
  var genBtn = document.getElementById('btnGenerateScripts');
  var overlay = document.getElementById('scriptGeneratingOverlay');

  if (overlay) overlay.style.display = 'flex';
  if (genBtn) genBtn.disabled = true;

  state.scripts = [];
  state.selectedScript = null;

  var scriptsContainer = document.getElementById('scriptsContainer');
  if (scriptsContainer) scriptsContainer.innerHTML = '';

  var nextBtn = document.getElementById('btnStep3Next');
  if (nextBtn) nextBtn.disabled = true;

  addLog({ level: 'info', message: '스크립트 생성 시작...' });

  try {
    var params = {
      topic: state.input.topic,
      videoType: state.input.videoType,
      duration: state.input.duration,
      channel: state.input.channel,
      style: state.input.style,
      tone: state.input.tone,
      assets: state.assets.matched
    };

    var res = await window.ytAutopilot.generateScript(params);

    if (!res || !res.scripts || !res.scripts.length) {
      throw new Error('스크립트를 생성하지 못했습니다.');
    }

    state.scripts = res.scripts;
    addLog({ level: 'success', message: '스크립트 ' + res.scripts.length + '개 생성 완료' });

    if (overlay) overlay.style.display = 'none';
    if (genBtn) genBtn.disabled = false;

    _renderScriptCards();
  } catch (err) {
    if (overlay) overlay.style.display = 'none';
    if (genBtn) genBtn.disabled = false;
    showError('스크립트 생성 실패: ' + (err.message || err));
    addLog({ level: 'error', message: '스크립트 생성 오류: ' + (err.message || err) });
  }
}

/**
 * 스크립트 카드 2개 렌더링
 */
function _renderScriptCards() {
  var container = document.getElementById('scriptsContainer');
  if (!container) return;

  container.innerHTML = state.scripts.map(function(script, idx) {
    return renderScriptCard(script, idx);
  }).join('');
}

/**
 * 스크립트 카드 HTML 생성
 */
function renderScriptCard(script, index) {
  if (!script) return '';
  var segs = script.segments || [];
  var totalDur = segs.reduce(function(acc, s) { return acc + ((s.endTime || 0) - (s.startTime || 0)); }, 0);
  var label = index === 0 ? '안 A' : '안 B';

  var segPreview = segs.slice(0, 3).map(function(seg) {
    var txt = seg.narration || seg.text || seg.caption || '';
    return '<div style="background:var(--raised);border-radius:5px;padding:3px 8px;font-size:11px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px">' +
      escHtml(txt.slice(0, 24)) + '</div>';
  }).join('');

  var segList = segs.map(function(seg, si) {
    var txt = seg.narration || seg.text || seg.caption || '';
    var segDur = (seg.endTime || 0) - (seg.startTime || 0);
    return '<div style="display:flex;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)">' +
      '<div style="width:20px;height:20px;border-radius:4px;background:#0c1a3a;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:#79c0ff;flex-shrink:0">' + (si + 1) + '</div>' +
      '<div style="flex:1;min-width:0">' +
      '<div style="font-size:12px;color:var(--hi);margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escHtml(txt.slice(0, 60)) + '</div>' +
      (segDur > 0 ? '<div style="font-size:11px;color:var(--mute)">' + formatDuration(segDur) + '</div>' : '') +
      '</div></div>';
  }).join('');

  return '<div class="script-card-wrap" id="script_card_' + index + '"' +
    ' style="background:var(--surface);border:2px solid var(--border);border-radius:12px;padding:16px 18px">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
    '<span style="background:#0c1a3a;color:#79c0ff;border:1px solid #1e3a6e;border-radius:5px;padding:2px 10px;font-size:12px;font-weight:700">' + label + '</span>' +
    '<span style="font-size:12px;color:var(--mute)">' + segs.length + '개 세그먼트' + (totalDur ? ' · ' + formatDuration(totalDur) : '') + '</span>' +
    '</div>' +
    '<div style="font-size:15px;font-weight:700;color:var(--hi);margin-bottom:6px;line-height:1.4">' + escHtml(script.title || '제목 없음') + '</div>' +
    '<div style="font-size:12px;color:var(--lo);line-height:1.6;margin-bottom:10px">' +
    escHtml((script.description || '').slice(0, 120)) + (script.description && script.description.length > 120 ? '...' : '') +
    '</div>' +
    '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:12px">' + segPreview + '</div>' +
    '<details>' +
    '<summary style="font-size:12px;color:var(--mute);cursor:pointer;user-select:none;margin-bottom:6px">▸ 세그먼트 전체 보기</summary>' +
    '<div style="margin-top:6px">' + segList + '</div>' +
    '</details>' +
    '<button class="btn btn-blue btn-sm" style="width:100%;margin-top:12px;justify-content:center" onclick="handleSelectScript(' + index + ')">' +
    '이 스크립트 선택' +
    '</button>' +
    '</div>';
}

/**
 * 스크립트 선택
 */
function handleSelectScript(index) {
  state.selectedScript = index;

  // 카드 하이라이트
  state.scripts.forEach(function(_, i) {
    var card = document.getElementById('script_card_' + i);
    if (card) {
      if (i === index) {
        card.classList.add('selected-card');
        card.style.borderColor = '#388bfd';
        card.style.background = '#0a1628';
      } else {
        card.classList.remove('selected-card');
        card.style.borderColor = 'var(--border)';
        card.style.background = 'var(--surface)';
      }
    }
  });

  // 다음 버튼 활성화
  var nextBtn = document.getElementById('btnStep3Next');
  if (nextBtn) nextBtn.disabled = false;

  addLog({ level: 'info', message: '스크립트 ' + (index === 0 ? 'A' : 'B') + ' 선택됨' });
}

/**
 * Step 3 → 다음 (제작 시작)
 */
async function handleStep3Next() {
  if (state.selectedScript === null) {
    showError('스크립트를 선택해주세요.');
    return;
  }
  setStepStatus(3, 'done');
  await startProduction();
}

// ────────────────────────────────────────────────
// STEP 4-6 — 제작 파이프라인
// ────────────────────────────────────────────────

/**
 * 제작 시작
 */
async function startProduction() {
  state.production.running = true;
  state.production.segments = [];
  state.production.outputPath = null;

  goToStep(4);

  // 이전 구독 해제
  if (_unsubProgress) { _unsubProgress(); _unsubProgress = null; }

  _unsubProgress = window.ytAutopilot.onProgress(handleProgressUpdate);

  var script = state.scripts[state.selectedScript];
  var options = {
    videoType: state.input.videoType,
    duration: state.input.duration,
    channel: state.input.channel,
    style: state.input.style,
    tone: state.input.tone
  };

  // 세그먼트 초기화
  var segs = (script && script.segments) ? script.segments : [];
  state.production.segments = segs.map(function(seg, i) {
    return {
      id: seg.id || ('seg_' + i),
      index: i,
      label: seg.caption || seg.text || ('세그먼트 ' + (i + 1)),
      status: 'pending',
      progress: 0,
      message: '대기 중'
    };
  });
  renderProductionPanel();

  addLog({ level: 'info', message: '영상 제작 시작: ' + (script ? script.title : '') });

  try {
    var res = await window.ytAutopilot.startProduction(script, state.assets.matched, options);

    if (_unsubProgress) { _unsubProgress(); _unsubProgress = null; }

    state.production.running = false;

    if (!res || !res.success) {
      throw new Error(res && res.error ? res.error : '제작 실패');
    }

    state.production.outputPath = res.outputPath;
    setStepStatus(4, 'done');
    setStepStatus(5, 'done');
    setStepStatus(6, 'done');

    updateOverallProgress(90, '제작 완료');
    addLog({ level: 'success', message: '영상 제작 완료: ' + res.outputPath });

    renderProductionDone(res.outputPath);
    goToStep(7);
    renderUploadPanel();
  } catch (err) {
    if (_unsubProgress) { _unsubProgress(); _unsubProgress = null; }
    state.production.running = false;
    setStepStatus(state.currentStep, 'error');
    showError('제작 실패: ' + (err.message || err));
    addLog({ level: 'error', message: '제작 오류: ' + (err.message || err) });
    renderProductionError(err.message || String(err));
  }
}

/**
 * 제작 취소
 */
async function handleCancelProduction() {
  if (!state.production.running) return;
  try {
    await window.ytAutopilot.cancelProduction();
    state.production.running = false;
    if (_unsubProgress) { _unsubProgress(); _unsubProgress = null; }
    addLog({ level: 'warn', message: '제작이 취소되었습니다.' });
    showInfo('제작을 취소했습니다.');
    setStepStatus(state.currentStep, 'pending');
    goToStep(3);
  } catch (err) {
    showError('취소 실패: ' + (err.message || err));
  }
}

/**
 * 진행 이벤트 처리
 * @param {object} data - { step, segmentId, status, progress, message }
 */
function handleProgressUpdate(data) {
  if (!data) return;

  var step = data.step;
  var progress = typeof data.progress === 'number' ? data.progress : 0;
  var message = data.message || '';

  // 전체 진행률 바 업데이트
  updateOverallProgress(progress, message);

  // 로그 추가
  addLog({ level: 'info', message: message });

  // 스텝 자동 전환
  if (step === 'tts') {
    if (state.currentStep !== 4) { setStepStatus(4, 'active'); goToStep(4); }
  } else if (step === 'img_gen' || step === 'veo3') {
    if (state.currentStep !== 5) { setStepStatus(4, 'done'); setStepStatus(5, 'active'); goToStep(5); }
  } else if (step === 'concat' || step === 'subtitle') {
    if (state.currentStep !== 6) { setStepStatus(5, 'done'); setStepStatus(6, 'active'); goToStep(6); }
  }

  // 세그먼트별 상태 업데이트
  if (data.segmentId) {
    var seg = state.production.segments.find(function(s) { return s.id === data.segmentId; });
    if (seg) {
      seg.status = data.status || 'active';
      seg.progress = progress;
      seg.message = message;
      if (data.thumbnail) seg.thumbnail = data.thumbnail;
    }
    renderSegmentCards();
  }

  // 제작 진행 UI 업데이트
  _updateProductionProgress(step, progress, message);
}

function _updateProductionProgress(step, progress, message) {
  var fillEl = document.getElementById('prodProgressFill');
  var pctEl = document.getElementById('prodProgressPct');
  var labelEl = document.getElementById('prodProgressLabel');
  var statusEl = document.getElementById('prodStatusText');

  if (fillEl) fillEl.style.width = progress + '%';
  if (pctEl) pctEl.textContent = Math.round(progress) + '%';
  if (labelEl) labelEl.textContent = message;
  if (statusEl) statusEl.textContent = message;

  // 스텝 뱃지 업데이트
  var stepOrder = ['tts', 'img_gen', 'veo3', 'video', 'subtitle', 'concat', 'done'];
  var curIdx = stepOrder.indexOf(step);
  stepOrder.forEach(function(s, si) {
    var badge = document.getElementById('prod_badge_' + s);
    if (!badge) return;
    if (si < curIdx) {
      badge.className = 'step-badge done';
    } else if (si === curIdx) {
      badge.className = 'step-badge active';
    } else {
      badge.className = 'step-badge wait';
    }
  });
}

/**
 * 제작 패널 초기 렌더링
 */
function renderProductionPanel() {
  var stepsContainer = document.getElementById('prodStepBadges');
  if (stepsContainer) {
    var stepDefs = [
      { key: 'tts',      label: '🎙 음성' },
      { key: 'img_gen',  label: '🍌 이미지' },
      { key: 'veo3',     label: '🎬 Veo3' },
      { key: 'video',    label: '🎞 클립' },
      { key: 'subtitle', label: '💬 자막' },
      { key: 'concat',   label: '🔗 합치기' },
      { key: 'done',     label: '✅ 완료' }
    ];
    stepsContainer.innerHTML = stepDefs.map(function(s) {
      return '<span class="step-badge wait" id="prod_badge_' + s.key + '">' + s.label + '</span>';
    }).join('');
  }

  var runningEl = document.getElementById('prodRunning');
  var doneEl = document.getElementById('prodDone');
  var errorEl = document.getElementById('prodError');
  if (runningEl) runningEl.style.display = 'block';
  if (doneEl) doneEl.style.display = 'none';
  if (errorEl) errorEl.style.display = 'none';

  renderSegmentCards();
}

/**
 * 세그먼트 카드 목록 렌더링
 */
function renderSegmentCards() {
  var container = document.getElementById('segmentCards');
  if (!container) return;
  if (!state.production.segments.length) return;

  container.innerHTML = state.production.segments.map(function(seg) {
    return renderSegmentCard(seg);
  }).join('');
}

/**
 * 개별 세그먼트 카드 HTML
 */
function renderSegmentCard(segment) {
  var statusClass = {
    pending: '',
    active: 'seg-active',
    done: 'seg-done',
    error: 'seg-error'
  }[segment.status] || '';

  var statusIcon = {
    pending: '○',
    active: '◉',
    done: '✓',
    error: '✕'
  }[segment.status] || '○';

  var iconColor = {
    pending: 'var(--mute)',
    active: '#79c0ff',
    done: '#4ade80',
    error: '#fca5a5'
  }[segment.status] || 'var(--mute)';

  var thumbHtml = segment.thumbnail
    ? '<img src="' + escHtml(segment.thumbnail) + '" style="width:60px;height:60px;object-fit:cover;border-radius:6px;flex-shrink:0" onerror="this.style.display=\'none\'">'
    : '';

  return '<div class="prod-segment-card ' + statusClass + '">' +
    '<div style="display:flex;align-items:center;gap:10px">' +
    '<span style="font-size:18px;color:' + iconColor + ';flex-shrink:0">' + statusIcon + '</span>' +
    '<div style="flex:1;min-width:0">' +
    '<div style="font-size:13px;font-weight:600;color:var(--hi);margin-bottom:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
    escHtml(segment.label) + '</div>' +
    '<div style="font-size:12px;color:var(--mute)">' + escHtml(segment.message) + '</div>' +
    (segment.status === 'active' ? '<div class="progress-track" style="margin-top:6px"><div class="progress-fill" style="width:' + segment.progress + '%;background:var(--blue)"></div></div>' : '') +
    '</div>' +
    thumbHtml +
    '</div>' +
    '</div>';
}

/**
 * 제작 완료 UI
 */
function renderProductionDone(outputPath) {
  var runningEl = document.getElementById('prodRunning');
  var doneEl = document.getElementById('prodDone');
  if (runningEl) runningEl.style.display = 'none';
  if (doneEl) doneEl.style.display = 'block';

  var pathEl = document.getElementById('prodOutputPath');
  if (pathEl) pathEl.textContent = outputPath || '';
}

/**
 * 제작 오류 UI
 */
function renderProductionError(errorMessage) {
  var runningEl = document.getElementById('prodRunning');
  var errorEl = document.getElementById('prodError');
  if (runningEl) runningEl.style.display = 'none';
  if (errorEl) {
    errorEl.style.display = 'block';
    var msgEl = document.getElementById('prodErrorMsg');
    if (msgEl) msgEl.textContent = errorMessage;
  }
}

// ────────────────────────────────────────────────
// STEP 7 — YouTube 업로드
// ────────────────────────────────────────────────

/**
 * 업로드 패널 초기화
 */
function renderUploadPanel() {
  var script = state.scripts[state.selectedScript];

  // 제목 자동 채우기
  var titleEl = document.getElementById('uploadTitle');
  if (titleEl && script && script.title) titleEl.value = script.title;

  // 설명 자동 채우기
  var descEl = document.getElementById('uploadDescription');
  if (descEl && script && script.description) descEl.value = script.description;

  // 태그 자동 채우기
  var tagsEl = document.getElementById('uploadTags');
  if (tagsEl && script && script.tags && script.tags.length) {
    tagsEl.value = script.tags.join(', ');
  }

  // 채널 선택 기본값
  var channelEl = document.getElementById('uploadChannel');
  if (channelEl) channelEl.value = state.upload.channel;

  // 공개 설정 기본값
  var privacyEl = document.getElementById('uploadPrivacy');
  if (privacyEl) privacyEl.value = state.upload.privacy;

  // 출력 경로 표시
  var pathEl = document.getElementById('uploadVideoPath');
  if (pathEl) pathEl.textContent = state.production.outputPath || '(경로 없음)';

  // 업로드 상태 초기화
  var statusEl = document.getElementById('uploadStatus');
  if (statusEl) statusEl.style.display = 'none';

  var successEl = document.getElementById('uploadSuccess');
  if (successEl) successEl.style.display = 'none';
}

/**
 * 업로드 실행
 */
async function handleUpload() {
  if (!state.production.outputPath) {
    showError('업로드할 영상이 없습니다. 먼저 영상을 제작해주세요.');
    return;
  }

  var titleEl = document.getElementById('uploadTitle');
  var descEl = document.getElementById('uploadDescription');
  var tagsEl = document.getElementById('uploadTags');
  var channelEl = document.getElementById('uploadChannel');
  var privacyEl = document.getElementById('uploadPrivacy');

  var title = titleEl ? titleEl.value.trim() : '';
  var description = descEl ? descEl.value.trim() : '';
  var tagsRaw = tagsEl ? tagsEl.value.trim() : '';
  var channel = channelEl ? channelEl.value : state.upload.channel;
  var privacy = privacyEl ? privacyEl.value : state.upload.privacy;

  if (!title) {
    showError('업로드 제목을 입력해주세요.');
    if (titleEl) titleEl.focus();
    return;
  }

  var tags = tagsRaw ? tagsRaw.split(',').map(function(t) { return t.trim(); }).filter(Boolean) : [];

  var metadata = { title: title, description: description, tags: tags, privacyStatus: privacy };

  var btn = document.getElementById('btnUpload');
  var statusEl = document.getElementById('uploadStatus');
  var successEl = document.getElementById('uploadSuccess');

  if (btn) btn.disabled = true;
  if (statusEl) {
    statusEl.style.display = 'block';
    statusEl.style.cssText += ';background:#0c1a3a;border:1px solid #1e3a6e;color:#93c5fd;' +
      'border-radius:8px;padding:12px 14px;font-size:13px;margin-top:12px';
    statusEl.textContent = '📤 YouTube에 업로드 중입니다. 파일 크기에 따라 수 분이 걸릴 수 있습니다...';
  }

  addLog({ level: 'info', message: 'YouTube 업로드 시작: ' + title });

  try {
    var res = await window.ytAutopilot.uploadToYoutube(state.production.outputPath, metadata, channel);

    if (!res || !res.url) throw new Error('업로드 응답 오류');

    if (statusEl) statusEl.style.display = 'none';
    if (successEl) {
      successEl.style.display = 'block';
      successEl.innerHTML = '<div style="background:#052e16;border:1px solid #166534;border-radius:8px;padding:14px 16px;margin-top:12px">' +
        '<div style="color:#4ade80;font-weight:700;font-size:14px;margin-bottom:8px">✅ 업로드 완료!</div>' +
        '<div style="font-size:13px;color:var(--text);margin-bottom:8px">YouTube URL:</div>' +
        '<a href="#" onclick="event.preventDefault();window.ytAutopilot.openPath(\'' + escHtml(res.url) + '\')" style="color:#79c0ff;text-decoration:underline;font-size:13px;word-break:break-all">' +
        escHtml(res.url) + '</a>' +
        '</div>';
    }

    if (btn) {
      btn.textContent = '✅ 업로드 완료';
      btn.disabled = false;
    }

    setStepStatus(7, 'done');
    updateOverallProgress(100, '모든 작업 완료');
    showSuccess('YouTube 업로드 완료!');
    addLog({ level: 'success', message: '업로드 완료: ' + res.url });

  } catch (err) {
    if (statusEl) {
      statusEl.style.cssText += ';background:#450a0a;border-color:#7f1d1d;color:#fca5a5';
      statusEl.textContent = '❌ 업로드 실패: ' + (err.message || err);
    }
    if (btn) btn.disabled = false;
    showError('업로드 실패: ' + (err.message || err));
    addLog({ level: 'error', message: '업로드 오류: ' + (err.message || err) });
  }
}

/**
 * YouTube 채널 인증
 */
async function handleAuthYoutube(channel) {
  var ch = channel || state.upload.channel;
  var btn = document.getElementById('btnAuthYoutube_' + ch);
  if (btn) btn.disabled = true;

  addLog({ level: 'info', message: 'YouTube 인증 시작: 채널 ' + ch });

  try {
    await window.ytAutopilot.authYoutube(ch);
    showSuccess('YouTube 채널 인증 완료');
    addLog({ level: 'success', message: 'YouTube 인증 완료: 채널 ' + ch });
    // 설정 새로고침
    await loadConfig();
  } catch (err) {
    showError('YouTube 인증 실패: ' + (err.message || err));
    addLog({ level: 'error', message: 'YouTube 인증 오류: ' + (err.message || err) });
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ────────────────────────────────────────────────
// 설정 모달
// ────────────────────────────────────────────────

var _currentSettingsTab = 'api';

/**
 * 설정 모달 열기
 */
async function openSettings() {
  var modal = document.getElementById('settingsModal');
  if (modal) modal.style.display = 'flex';
  await loadConfigToSettings();
}

/**
 * 설정 모달 닫기
 */
function closeSettings() {
  var modal = document.getElementById('settingsModal');
  if (modal) modal.style.display = 'none';
}

/**
 * 설정 탭 전환
 */
function switchSettingsTab(tab) {
  _currentSettingsTab = tab;

  var tabs = document.querySelectorAll('.settings-tab-btn');
  tabs.forEach(function(btn) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });

  var panels = document.querySelectorAll('.settings-tab-panel');
  panels.forEach(function(panel) {
    panel.style.display = panel.dataset.tab === tab ? 'block' : 'none';
  });
}

/**
 * 설정 값 로드 → 입력 필드 채우기
 */
async function loadConfigToSettings() {
  try {
    var config = await window.ytAutopilot.getConfig();
    if (!config) return;

    var fields = [
      'claude_apiKey', 'gemini_apiKey', 'openai_apiKey',
      'googleTts_apiKey', 'pexels_apiKey',
      'channelA_id', 'channelA_name',
      'channelB_id', 'channelB_name'
    ];

    fields.forEach(function(field) {
      var el = document.getElementById('cfg_' + field);
      if (!el) return;
      var key = field.replace(/_/g, '.');
      var val = _getNestedValue(config, key) || '';
      el.value = val;
    });
  } catch (err) {
    showError('설정 불러오기 실패: ' + (err.message || err));
  }
}

function _getNestedValue(obj, dotKey) {
  return dotKey.split('.').reduce(function(acc, k) {
    return acc && acc[k] !== undefined ? acc[k] : null;
  }, obj);
}

/**
 * 설정 저장
 */
async function saveSettings() {
  var saveBtn = document.getElementById('btnSaveSettings');
  if (saveBtn) saveBtn.disabled = true;

  try {
    var fields = {
      'claude.apiKey':    document.getElementById('cfg_claude_apiKey'),
      'gemini.apiKey':    document.getElementById('cfg_gemini_apiKey'),
      'openai.apiKey':    document.getElementById('cfg_openai_apiKey'),
      'googleTts.apiKey': document.getElementById('cfg_googleTts_apiKey'),
      'pexels.apiKey':    document.getElementById('cfg_pexels_apiKey'),
      'channelA.id':      document.getElementById('cfg_channelA_id'),
      'channelA.name':    document.getElementById('cfg_channelA_name'),
      'channelB.id':      document.getElementById('cfg_channelB_id'),
      'channelB.name':    document.getElementById('cfg_channelB_name')
    };

    var saves = Object.entries(fields)
      .filter(function(entry) { return entry[1] && entry[1].value.trim() !== ''; })
      .map(function(entry) {
        return window.ytAutopilot.setConfig(entry[0], entry[1].value.trim());
      });

    await Promise.all(saves);
    showSuccess('설정이 저장되었습니다.');
    closeSettings();
  } catch (err) {
    showError('설정 저장 실패: ' + (err.message || err));
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

/**
 * 설정 초기화
 */
async function resetSettings() {
  if (!confirm('모든 설정을 초기화하시겠습니까?')) return;
  try {
    await window.ytAutopilot.resetConfig();
    showSuccess('설정이 초기화되었습니다.');
    await loadConfigToSettings();
  } catch (err) {
    showError('초기화 실패: ' + (err.message || err));
  }
}

/**
 * API 키 표시/숨김 토글 (눈 아이콘)
 */
function toggleApiKeyVisibility(fieldId) {
  var input = document.getElementById(fieldId);
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
}

/**
 * API 연결 테스트
 */
async function testApiConnection(apiType) {
  var btn = document.getElementById('btnTest_' + apiType);
  var resultEl = document.getElementById('testResult_' + apiType);

  if (btn) btn.disabled = true;
  if (resultEl) {
    resultEl.style.display = 'inline';
    resultEl.style.color = '#fcd34d';
    resultEl.textContent = '테스트 중...';
  }

  // 실제 테스트는 getConfig 조회 후 간단 확인 (더 상세한 테스트는 main.js 핸들러 필요)
  try {
    var config = await window.ytAutopilot.getConfig();
    var keyMap = {
      claude: 'claude.apiKey',
      gemini: 'gemini.apiKey',
      openai: 'openai.apiKey',
      googleTts: 'googleTts.apiKey',
      pexels: 'pexels.apiKey'
    };
    var keyPath = keyMap[apiType];
    var keyVal = keyPath ? _getNestedValue(config, keyPath) : null;

    if (keyVal && keyVal.length > 8) {
      if (resultEl) {
        resultEl.style.color = '#4ade80';
        resultEl.textContent = '✓ 키 확인됨 (길이: ' + keyVal.length + ')';
      }
    } else {
      if (resultEl) {
        resultEl.style.color = '#fca5a5';
        resultEl.textContent = '✕ 키가 없거나 너무 짧습니다';
      }
    }
  } catch (err) {
    if (resultEl) {
      resultEl.style.color = '#fca5a5';
      resultEl.textContent = '✕ 오류: ' + (err.message || err);
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ────────────────────────────────────────────────
// 설정 로드 (앱 시작 시)
// ────────────────────────────────────────────────

var _config = {};

async function loadConfig() {
  try {
    _config = (await window.ytAutopilot.getConfig()) || {};
  } catch (err) {
    _config = {};
    addLog({ level: 'warn', message: '설정 로드 실패: ' + (err.message || err) });
  }
}

// ────────────────────────────────────────────────
// 파일 열기 / 폴더 표시
// ────────────────────────────────────────────────

async function openOutputFile() {
  var path = state.production.outputPath;
  if (!path) { showError('출력 파일 경로가 없습니다.'); return; }
  try {
    await window.ytAutopilot.openPath(path);
  } catch (err) {
    showError('파일 열기 실패: ' + (err.message || err));
  }
}

async function showOutputInFolder() {
  var path = state.production.outputPath;
  if (!path) { showError('출력 파일 경로가 없습니다.'); return; }
  try {
    await window.ytAutopilot.showInFolder(path);
  } catch (err) {
    showError('폴더 표시 실패: ' + (err.message || err));
  }
}

// ────────────────────────────────────────────────
// 전역 이벤트 핸들러 구독
// ────────────────────────────────────────────────

function subscribeGlobalEvents() {
  // 진행 이벤트 (제작 중에만 활성)
  // _unsubProgress는 startProduction() 내에서 별도 관리

  // 로그 이벤트
  if (_unsubLog) { _unsubLog(); _unsubLog = null; }
  _unsubLog = window.ytAutopilot.onLog(function(entry) {
    addLog(entry);
  });

  // 에러 이벤트
  if (_unsubError) { _unsubError(); _unsubError = null; }
  _unsubError = window.ytAutopilot.onError(function(data) {
    var msg = (data && data.message) ? data.message : String(data);
    showError(msg);
    addLog({ level: 'error', message: msg });
  });
}

// ────────────────────────────────────────────────
// 이벤트 리스너 전체 설정
// ────────────────────────────────────────────────

function setupEventListeners() {
  // Step 1
  initStep1();

  // Step 2 버튼
  var btnAddAsset = document.getElementById('btnAddAsset');
  if (btnAddAsset) btnAddAsset.addEventListener('click', handleAddAsset);

  var btnStep2Next = document.getElementById('btnStep2Next');
  if (btnStep2Next) btnStep2Next.addEventListener('click', handleStep2Next);

  var btnStep2Back = document.getElementById('btnStep2Back');
  if (btnStep2Back) btnStep2Back.addEventListener('click', function() { goToStep(1); });

  // Step 3 버튼
  var btnGenerateScripts = document.getElementById('btnGenerateScripts');
  if (btnGenerateScripts) btnGenerateScripts.addEventListener('click', handleGenerateScripts);

  var btnStep3Next = document.getElementById('btnStep3Next');
  if (btnStep3Next) btnStep3Next.addEventListener('click', handleStep3Next);

  var btnStep3Back = document.getElementById('btnStep3Back');
  if (btnStep3Back) {
    btnStep3Back.addEventListener('click', function() {
      goToStep(state.assets.all.length > 0 ? 2 : 1);
    });
  }

  // Step 4-6 제작
  var btnCancelProd = document.getElementById('btnCancelProduction');
  if (btnCancelProd) btnCancelProd.addEventListener('click', handleCancelProduction);

  var btnOpenOutput = document.getElementById('btnOpenOutput');
  if (btnOpenOutput) btnOpenOutput.addEventListener('click', openOutputFile);

  var btnShowFolder = document.getElementById('btnShowInFolder');
  if (btnShowFolder) btnShowFolder.addEventListener('click', showOutputInFolder);

  var btnGoUpload = document.getElementById('btnGoToUpload');
  if (btnGoUpload) {
    btnGoUpload.addEventListener('click', function() {
      renderUploadPanel();
      goToStep(7);
    });
  }

  // Step 7 업로드
  var btnUpload = document.getElementById('btnUpload');
  if (btnUpload) btnUpload.addEventListener('click', handleUpload);

  var btnStep7Back = document.getElementById('btnStep7Back');
  if (btnStep7Back) {
    btnStep7Back.addEventListener('click', function() { goToStep(6); });
  }

  // 설정 모달
  var btnOpenSettings = document.getElementById('btnOpenSettings');
  if (btnOpenSettings) btnOpenSettings.addEventListener('click', openSettings);

  var btnCloseSettings = document.getElementById('btnCloseSettings');
  if (btnCloseSettings) btnCloseSettings.addEventListener('click', closeSettings);

  var btnSaveSettings = document.getElementById('btnSaveSettings');
  if (btnSaveSettings) btnSaveSettings.addEventListener('click', saveSettings);

  var btnResetSettings = document.getElementById('btnResetSettings');
  if (btnResetSettings) btnResetSettings.addEventListener('click', resetSettings);

  // 설정 탭
  var settingsTabBtns = document.querySelectorAll('.settings-tab-btn');
  settingsTabBtns.forEach(function(btn) {
    btn.addEventListener('click', function() {
      switchSettingsTab(this.dataset.tab);
    });
  });

  // 모달 배경 클릭으로 닫기
  var settingsModal = document.getElementById('settingsModal');
  if (settingsModal) {
    settingsModal.addEventListener('click', function(e) {
      if (e.target === settingsModal) closeSettings();
    });
  }

  // 스텝 네비게이션 클릭 (이벤트 위임)
  var stepNavEl = document.getElementById('stepNav');
  if (stepNavEl) {
    stepNavEl.addEventListener('click', function(e) {
      var item = e.target.closest('[data-step]');
      if (!item) return;
      var stepId = parseInt(item.dataset.step, 10);
      if (stepId && stepId !== state.currentStep) {
        goToStep(stepId);
      }
    });
  }

  // 로그 토글
  var btnToggleLog = document.getElementById('btnToggleLog');
  if (btnToggleLog) btnToggleLog.addEventListener('click', toggleLog);

  var btnClearLog = document.getElementById('btnClearLog');
  if (btnClearLog) btnClearLog.addEventListener('click', clearLog);

  // YouTube 인증 버튼 (설정)
  var btnAuthA = document.getElementById('btnAuthYoutube_A');
  if (btnAuthA) btnAuthA.addEventListener('click', function() { handleAuthYoutube('A'); });

  var btnAuthB = document.getElementById('btnAuthYoutube_B');
  if (btnAuthB) btnAuthB.addEventListener('click', function() { handleAuthYoutube('B'); });

  // API 연결 테스트 버튼
  ['claude', 'gemini', 'openai', 'googleTts', 'pexels'].forEach(function(api) {
    var btn = document.getElementById('btnTest_' + api);
    if (btn) btn.addEventListener('click', function() { testApiConnection(api); });
  });

  // API 키 눈 아이콘
  ['claude_apiKey', 'gemini_apiKey', 'openai_apiKey', 'googleTts_apiKey', 'pexels_apiKey'].forEach(function(field) {
    var btn = document.getElementById('eye_' + field);
    if (btn) btn.addEventListener('click', function() { toggleApiKeyVisibility('cfg_' + field); });
  });

  // 키보드 단축키
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      var modal = document.getElementById('settingsModal');
      if (modal && modal.style.display !== 'none') closeSettings();
    }
  });
}

// ────────────────────────────────────────────────
// 초기 Step 패널 렌더링 (HTML에 없는 경우 동적 생성)
// ────────────────────────────────────────────────

/**
 * Step 패널 동적 생성 (HTML에 .step-panel 요소가 없을 때)
 */
function ensureStepPanels() {
  var main = document.getElementById('stepPanelContainer') || document.getElementById('main') || document.body;

  var panelDefs = [
    { id: 1, title: '기본 설정',       sub: '영상 주제, 채널, 에셋 폴더를 설정하세요' },
    { id: 2, title: '에셋 큐레이션',    sub: '매칭된 에셋을 확인하고 사용 방법을 지정하세요' },
    { id: 3, title: '스크립트 선택',    sub: 'AI가 생성한 스크립트 중 하나를 선택하세요' },
    { id: 4, title: 'TTS 음성 생성',   sub: '스크립트를 음성으로 변환하는 중입니다' },
    { id: 5, title: '이미지/영상 생성', sub: 'AI가 장면 이미지와 영상 클립을 생성하는 중입니다' },
    { id: 6, title: '최종 합성',       sub: '모든 클립과 자막을 합칩니다' },
    { id: 7, title: 'YouTube 업로드',  sub: '완성된 영상을 YouTube에 업로드합니다' }
  ];

  panelDefs.forEach(function(def) {
    if (!document.getElementById('step-panel-' + def.id)) {
      var panel = document.createElement('div');
      panel.id = 'step-panel-' + def.id;
      panel.className = 'step-panel';
      panel.style.cssText = 'display:none;height:100%;overflow-y:auto;padding:24px 28px 40px';
      panel.innerHTML = _buildPanelHtml(def);
      main.appendChild(panel);
    }
  });
}

function _buildPanelHtml(def) {
  switch (def.id) {
    case 1: return _buildStep1Html(def);
    case 2: return _buildStep2Html(def);
    case 3: return _buildStep3Html(def);
    case 4: return _buildStep4Html(def);
    case 5: return _buildStep5Html(def);
    case 6: return _buildStep6Html(def);
    case 7: return _buildStep7Html(def);
    default: return '<div class="page-title">' + escHtml(def.title) + '</div>';
  }
}

function _buildStep1Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    '<div style="max-width:640px">' +
    '<div class="card" style="margin-bottom:14px">' +
    '<div class="section-label">주제 / 키워드</div>' +
    '<input id="inputTopic" class="input" type="text" placeholder="예: 수전 교체 DIY, 욕실 리모델링 꿀팁" style="margin-bottom:14px">' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
    '<div>' +
    '<label class="field-label">영상 타입</label>' +
    '<select id="selectVideoType" class="input">' +
    '<option value="shorts">쇼츠 (Shorts)</option>' +
    '<option value="long">일반 영상</option>' +
    '</select>' +
    '</div>' +
    '<div>' +
    '<label class="field-label">목표 길이 (초)</label>' +
    '<input id="inputDuration" class="input" type="number" min="10" max="60" value="30">' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<div class="card" style="margin-bottom:14px">' +
    '<div class="section-label">채널 / 스타일</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px">' +
    '<div>' +
    '<label class="field-label">채널</label>' +
    '<select id="selectChannel" class="input">' +
    '<option value="waterwel">waterwel</option>' +
    '<option value="channelB">채널 B</option>' +
    '</select>' +
    '</div>' +
    '<div>' +
    '<label class="field-label">스타일</label>' +
    '<select id="selectStyle" class="input">' +
    '<option value="tutorial">튜토리얼</option>' +
    '<option value="vlog">브이로그</option>' +
    '<option value="review">리뷰</option>' +
    '<option value="promo">프로모션</option>' +
    '</select>' +
    '</div>' +
    '<div>' +
    '<label class="field-label">어조</label>' +
    '<select id="selectTone" class="input">' +
    '<option value="friendly">친근한</option>' +
    '<option value="professional">전문적인</option>' +
    '<option value="energetic">에너제틱</option>' +
    '<option value="calm">차분한</option>' +
    '</select>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<div class="card" style="margin-bottom:20px">' +
    '<div class="section-label">에셋 폴더 (선택)</div>' +
    '<div style="font-size:12px;color:var(--lo);margin-bottom:10px">제품 이미지, 참고 영상 등이 있는 폴더를 선택하면 AI가 자동으로 매칭합니다.</div>' +
    '<button id="btnSelectFolder" class="btn btn-ghost" style="width:100%;justify-content:center;margin-bottom:8px">📁 폴더 선택</button>' +
    '<div id="folderSelectedCard" style="display:none;align-items:center;gap:8px;background:var(--raised);border-radius:8px;padding:8px 12px">' +
    '<span style="font-size:14px">📂</span>' +
    '<span id="selectedFolderPath" style="font-size:12px;color:var(--hi);overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>' +
    '</div>' +
    '</div>' +
    '<button id="btnStep1Next" class="btn btn-blue" style="width:100%;justify-content:center;font-size:14px;padding:12px">다음 단계 →</button>' +
    '</div>';
}

function _buildStep2Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    '<div id="assetWarnings"></div>' +
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">' +
    '<div style="font-size:13px;color:var(--lo)">드래그로 순서를 바꾸고, 배지를 클릭해 사용 방법을 변경하세요.</div>' +
    '<button id="btnAddAsset" class="btn btn-ghost btn-sm">+ 에셋 추가</button>' +
    '</div>' +
    '<div id="assetGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;margin-bottom:20px"></div>' +
    '<div style="display:flex;gap:10px;justify-content:space-between">' +
    '<button id="btnStep2Back" class="btn btn-ghost">← 이전</button>' +
    '<button id="btnStep2Next" class="btn btn-blue">다음 단계 →</button>' +
    '</div>';
}

function _buildStep3Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    '<div id="scriptGeneratingOverlay" style="display:none;position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(13,17,23,0.85);z-index:100;flex-direction:column;align-items:center;justify-content:center;gap:16px">' +
    '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#388bfd" stroke-width="2" style="animation:spin 1s linear infinite"><circle cx="12" cy="12" r="10" stroke-opacity=".25"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>' +
    '<div style="font-size:15px;font-weight:700;color:var(--hi)">Claude가 스크립트를 작성하는 중...</div>' +
    '<div style="font-size:13px;color:var(--mute)">2개의 스크립트를 동시에 생성합니다</div>' +
    '</div>' +
    '<button id="btnGenerateScripts" class="btn btn-blue" style="margin-bottom:20px">✨ 스크립트 생성</button>' +
    '<div id="scriptsContainer" style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px"></div>' +
    '<div style="display:flex;gap:10px;justify-content:space-between">' +
    '<button id="btnStep3Back" class="btn btn-ghost">← 이전</button>' +
    '<button id="btnStep3Next" class="btn btn-blue" disabled>제작 시작 →</button>' +
    '</div>';
}

function _buildStep4Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    _buildProductionSharedHtml(4);
}

function _buildStep5Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    _buildProductionSharedHtml(5);
}

function _buildStep6Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    _buildProductionSharedHtml(6);
}

function _buildProductionSharedHtml(stepId) {
  // Step 4,5,6은 공통 제작 진행 UI를 공유 (단, 처음 한 번만 렌더링)
  if (stepId !== 4) {
    return '<div style="text-align:center;padding:40px;color:var(--mute)">제작 진행 중... Step 4 화면을 확인하세요</div>';
  }
  return '<div id="prodRunning">' +
    '<div style="margin-bottom:16px">' +
    '<div id="prodStepBadges" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px"></div>' +
    '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--lo);margin-bottom:5px">' +
    '<span id="prodProgressLabel">준비 중...</span>' +
    '<span id="prodProgressPct">0%</span>' +
    '</div>' +
    '<div class="progress-track"><div id="prodProgressFill" class="progress-fill" style="width:0%;background:var(--blue)"></div></div>' +
    '</div>' +
    '<div id="prodStatusText" style="font-size:13px;color:var(--lo);margin-bottom:16px"></div>' +
    '<div class="section-label">세그먼트 진행 상황</div>' +
    '<div id="segmentCards" style="margin-bottom:16px"></div>' +
    '<div class="log" id="prodLog" style="max-height:200px"></div>' +
    '<button id="btnCancelProduction" class="btn btn-red btn-sm" style="margin-top:12px">■ 제작 취소</button>' +
    '</div>' +
    '<div id="prodDone" style="display:none">' +
    '<div style="background:#052e16;border:1px solid #166534;border-radius:12px;padding:20px;text-align:center;margin-bottom:16px">' +
    '<div style="font-size:32px;margin-bottom:10px">🎬</div>' +
    '<div style="font-size:18px;font-weight:700;color:#4ade80;margin-bottom:8px">영상 제작 완료!</div>' +
    '<div id="prodOutputPath" style="font-size:12px;color:var(--lo);font-family:monospace;margin-bottom:14px;word-break:break-all"></div>' +
    '<div style="display:flex;gap:8px;justify-content:center">' +
    '<button id="btnOpenOutput" class="btn btn-ghost btn-sm">▶ 열기</button>' +
    '<button id="btnShowInFolder" class="btn btn-ghost btn-sm">📁 폴더 보기</button>' +
    '<button id="btnGoToUpload" class="btn btn-blue btn-sm">☁ YouTube 업로드 →</button>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<div id="prodError" style="display:none">' +
    '<div style="background:#450a0a;border:1px solid #7f1d1d;border-radius:12px;padding:20px;text-align:center">' +
    '<div style="font-size:14px;font-weight:700;color:#fca5a5;margin-bottom:8px">❌ 제작 실패</div>' +
    '<div id="prodErrorMsg" style="font-size:13px;color:#fbbf24;margin-bottom:14px"></div>' +
    '<button onclick="goToStep(3)" class="btn btn-ghost btn-sm">← 스크립트로 돌아가기</button>' +
    '</div>' +
    '</div>';
}

function _buildStep7Html(def) {
  return '<div class="page-title">' + def.title + '</div>' +
    '<div class="page-sub">' + def.sub + '</div>' +
    '<div style="max-width:600px">' +
    '<div class="card" style="margin-bottom:14px">' +
    '<div class="section-label">출력 영상</div>' +
    '<div id="uploadVideoPath" style="font-size:12px;color:var(--lo);font-family:monospace;padding:8px 0;word-break:break-all"></div>' +
    '</div>' +
    '<div class="card" style="margin-bottom:14px">' +
    '<div class="section-label">업로드 설정</div>' +
    '<div class="field">' +
    '<label class="field-label">제목 *</label>' +
    '<input id="uploadTitle" class="input" type="text" placeholder="YouTube 영상 제목">' +
    '</div>' +
    '<div class="field">' +
    '<label class="field-label">설명</label>' +
    '<textarea id="uploadDescription" class="input" rows="4" placeholder="영상 설명을 입력하세요" style="resize:vertical"></textarea>' +
    '</div>' +
    '<div class="field">' +
    '<label class="field-label">태그 (쉼표로 구분)</label>' +
    '<input id="uploadTags" class="input" type="text" placeholder="태그1, 태그2, 태그3">' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
    '<div>' +
    '<label class="field-label">채널</label>' +
    '<select id="uploadChannel" class="input">' +
    '<option value="waterwel">waterwel (채널 A)</option>' +
    '<option value="channelB">채널 B</option>' +
    '</select>' +
    '</div>' +
    '<div>' +
    '<label class="field-label">공개 설정</label>' +
    '<select id="uploadPrivacy" class="input">' +
    '<option value="private">비공개</option>' +
    '<option value="unlisted">일부 공개</option>' +
    '<option value="public">공개</option>' +
    '</select>' +
    '</div>' +
    '</div>' +
    '</div>' +
    '<div id="uploadStatus" style="display:none"></div>' +
    '<div id="uploadSuccess" style="display:none"></div>' +
    '<div style="display:flex;gap:10px;justify-content:space-between;margin-top:16px">' +
    '<button id="btnStep7Back" class="btn btn-ghost">← 이전</button>' +
    '<button id="btnUpload" class="btn btn-blue" style="justify-content:center">☁ YouTube에 업로드</button>' +
    '</div>' +
    '</div>';
}

// ────────────────────────────────────────────────
// 전체 진행률 바 및 로그 패널 HTML 보장
// ────────────────────────────────────────────────

function ensureProgressBar() {
  if (!document.getElementById('overallProgressBar')) {
    var bar = document.createElement('div');
    bar.id = 'overallProgressBar';
    bar.style.cssText = [
      'position:fixed', 'bottom:0', 'left:220px', 'right:0',
      'height:36px', 'background:var(--surface)',
      'border-top:1px solid var(--border)',
      'display:flex', 'align-items:center', 'gap:12px',
      'padding:0 16px', 'z-index:50', 'font-size:12px',
      'color:var(--lo)'
    ].join(';');
    bar.innerHTML = '<div class="progress-track" style="flex:1"><div id="overallProgressFill" class="progress-fill" style="width:0%;background:linear-gradient(90deg,var(--blue),var(--purple))"></div></div>' +
      '<span id="overallProgressLabel" style="min-width:120px;text-align:right"></span>' +
      '<span id="overallProgressPct" style="min-width:36px;font-weight:700;color:var(--hi)">0%</span>' +
      '<button id="btnToggleLog" style="background:var(--raised);border:1px solid var(--border);border-radius:6px;color:var(--mute);padding:4px 10px;font-size:11px;cursor:pointer;font-family:var(--font)">로그 ▸</button>';
    document.body.appendChild(bar);
  }
}

function ensureLogPanel() {
  if (!document.getElementById('logPanel')) {
    var panel = document.createElement('div');
    panel.id = 'logPanel';
    panel.style.cssText = [
      'position:fixed', 'bottom:36px', 'left:220px', 'right:0',
      'height:200px', 'background:#030712',
      'border-top:1px solid var(--border)',
      'display:none', 'flex-direction:column',
      'z-index:49'
    ].join(';');
    panel.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 14px;border-bottom:1px solid var(--border);flex-shrink:0">' +
      '<span style="font-size:11px;font-weight:700;color:var(--mute);text-transform:uppercase;letter-spacing:.8px">실행 로그</span>' +
      '<button id="btnClearLog" style="background:none;border:none;color:var(--mute);font-size:11px;cursor:pointer">지우기</button>' +
      '</div>' +
      '<div id="logContent" style="flex:1;overflow-y:auto;padding:8px 14px"></div>';
    document.body.appendChild(panel);
  }
}

function ensureSettingsModal() {
  if (!document.getElementById('settingsModal')) {
    var modal = document.createElement('div');
    modal.id = 'settingsModal';
    modal.style.cssText = [
      'position:fixed', 'top:0', 'left:0', 'right:0', 'bottom:0',
      'background:rgba(0,0,0,0.7)', 'z-index:200',
      'display:none', 'align-items:center', 'justify-content:center'
    ].join(';');
    modal.innerHTML = '<div style="background:#1e1e2e;border:1px solid rgba(255,255,255,0.15);border-radius:16px;width:640px;max-height:80vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,0.7)">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:18px 20px;border-bottom:1px solid var(--border);flex-shrink:0">' +
      '<span style="font-size:16px;font-weight:700">⚙ 설정</span>' +
      '<button id="btnCloseSettings" style="background:none;border:none;color:var(--mute);font-size:20px;cursor:pointer;line-height:1">×</button>' +
      '</div>' +
      '<div class="tabs" style="padding:0 20px;flex-shrink:0">' +
      '<button class="tab settings-tab-btn active" data-tab="api">API 키</button>' +
      '<button class="tab settings-tab-btn" data-tab="channel">채널</button>' +
      '<button class="tab settings-tab-btn" data-tab="production">제작 설정</button>' +
      '</div>' +
      '<div style="flex:1;overflow-y:auto;padding:16px 20px">' +
      _buildSettingsApiTab() +
      _buildSettingsChannelTab() +
      _buildSettingsProductionTab() +
      '</div>' +
      '<div style="display:flex;gap:10px;justify-content:space-between;padding:14px 20px;border-top:1px solid var(--border);flex-shrink:0">' +
      '<button id="btnResetSettings" class="btn btn-ghost btn-sm" style="color:var(--red)">초기화</button>' +
      '<div style="display:flex;gap:8px">' +
      '<button id="btnCloseSettings2" class="btn btn-ghost" onclick="closeSettings()">취소</button>' +
      '<button id="btnSaveSettings" class="btn btn-blue">저장</button>' +
      '</div>' +
      '</div>' +
      '</div>';
    document.body.appendChild(modal);
  }
}

function _buildSettingsApiTab() {
  var apis = [
    { key: 'claude',    label: 'Claude API Key',      hint: 'Anthropic Claude API 키' },
    { key: 'gemini',    label: 'Gemini API Key',       hint: 'Google Gemini (이미지/영상 생성)' },
    { key: 'openai',    label: 'OpenAI API Key',       hint: '선택 사항' },
    { key: 'googleTts', label: 'Google TTS API Key',   hint: '없으면 Edge TTS 사용' },
    { key: 'pexels',    label: 'Pexels API Key',       hint: '웹 이미지 검색용' }
  ];

  return '<div class="settings-tab-panel" data-tab="api">' +
    apis.map(function(api) {
      return '<div class="field">' +
        '<label class="field-label">' + api.label + '</label>' +
        '<div class="field-desc">' + api.hint + '</div>' +
        '<div class="api-key-field" style="position:relative">' +
        '<input id="cfg_' + api.key + '_apiKey" class="input input-mono" type="password" placeholder="키를 입력하세요" style="padding-right:80px">' +
        '<div style="position:absolute;right:8px;top:50%;transform:translateY(-50%);display:flex;gap:4px;align-items:center">' +
        '<button id="eye_' + api.key + '_apiKey" class="eye-btn" title="표시/숨김">👁</button>' +
        '<button id="btnTest_' + api.key + '" class="btn btn-ghost btn-sm" style="font-size:11px;padding:3px 8px" title="연결 테스트">테스트</button>' +
        '</div>' +
        '</div>' +
        '<span id="testResult_' + api.key + '" style="display:none;font-size:11px;margin-top:4px"></span>' +
        '</div>';
    }).join('') +
    '</div>';
}

function _buildSettingsChannelTab() {
  return '<div class="settings-tab-panel" data-tab="channel" style="display:none">' +
    '<div style="margin-bottom:20px">' +
    '<div style="font-size:13px;font-weight:700;color:var(--hi);margin-bottom:12px;display:flex;align-items:center;gap:8px">' +
    '<div style="width:10px;height:10px;border-radius:50%;background:#ef4444"></div>채널 A' +
    '</div>' +
    '<div class="field">' +
    '<label class="field-label">채널 ID</label>' +
    '<input id="cfg_channelA_id" class="input" type="text" placeholder="YouTube 채널 ID">' +
    '</div>' +
    '<div class="field">' +
    '<label class="field-label">채널 이름</label>' +
    '<input id="cfg_channelA_name" class="input" type="text" placeholder="채널 표시 이름">' +
    '</div>' +
    '<button id="btnAuthYoutube_A" class="btn btn-ghost btn-sm">🔐 Google 계정 인증</button>' +
    '</div>' +
    '<div style="border-top:1px solid var(--border);padding-top:20px">' +
    '<div style="font-size:13px;font-weight:700;color:var(--hi);margin-bottom:12px;display:flex;align-items:center;gap:8px">' +
    '<div style="width:10px;height:10px;border-radius:50%;background:#388bfd"></div>채널 B' +
    '</div>' +
    '<div class="field">' +
    '<label class="field-label">채널 ID</label>' +
    '<input id="cfg_channelB_id" class="input" type="text" placeholder="YouTube 채널 ID">' +
    '</div>' +
    '<div class="field">' +
    '<label class="field-label">채널 이름</label>' +
    '<input id="cfg_channelB_name" class="input" type="text" placeholder="채널 표시 이름">' +
    '</div>' +
    '<button id="btnAuthYoutube_B" class="btn btn-ghost btn-sm">🔐 Google 계정 인증</button>' +
    '</div>' +
    '</div>';
}

function _buildSettingsProductionTab() {
  return '<div class="settings-tab-panel" data-tab="production" style="display:none">' +
    '<div class="hint-box" style="margin-bottom:16px">제작 관련 설정은 영상 제작 Step 3에서 직접 조정할 수 있습니다.</div>' +
    '<div class="field">' +
    '<label class="field-label">기본 출력 폴더</label>' +
    '<div class="field-desc">영상 파일이 저장될 기본 경로</div>' +
    '<input id="cfg_outputDir" class="input" type="text" placeholder="예: C:\\Users\\user\\Videos\\Output">' +
    '</div>' +
    '</div>';
}

// ────────────────────────────────────────────────
// 스텝 네비게이션 컨테이너 보장
// ────────────────────────────────────────────────

function ensureStepNavContainer() {
  if (!document.getElementById('stepNav')) {
    var sidebar = document.getElementById('sidebar');
    if (!sidebar) return;

    // 기존 nav 뒤에 step nav 삽입 (없으면 새로 생성)
    var existingNav = sidebar.querySelector('nav');
    var stepNavWrapper = document.createElement('div');
    stepNavWrapper.style.cssText = 'padding:8px 10px;flex:1;overflow-y:auto';
    stepNavWrapper.innerHTML = '<div style="font-size:10px;font-weight:700;color:var(--mute);text-transform:uppercase;letter-spacing:.8px;padding:4px 4px 8px">제작 단계</div>' +
      '<div id="stepNav"></div>';

    if (existingNav) {
      existingNav.parentNode.insertBefore(stepNavWrapper, existingNav.nextSibling);
    } else {
      sidebar.appendChild(stepNavWrapper);
    }
  }
}

// ────────────────────────────────────────────────
// DOMContentLoaded — 초기화
// ────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async function() {

  // 1. 필수 UI 요소 생성 (HTML에 없는 경우)
  ensureStepNavContainer();
  ensureStepPanels();
  ensureProgressBar();
  ensureLogPanel();
  ensureSettingsModal();

  // 2. 이벤트 리스너 등록
  setupEventListeners();

  // 3. 전역 이벤트 구독 (onLog, onError)
  if (window.ytAutopilot) {
    subscribeGlobalEvents();
  } else {
    console.warn('[renderer] window.ytAutopilot API 없음 — preload.js를 확인하세요');
  }

  // 4. 설정 로드
  await loadConfig();

  // 5. Step 1 활성화
  goToStep(1);
  renderStepNav();

  // 6. 설정 버튼 (사이드바에 있는 경우)
  var settingsNavBtn = document.querySelector('.nav-btn[data-page="settings"]');
  if (settingsNavBtn) {
    settingsNavBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      openSettings();
    });
  }

  // 7. 초기 로그
  addLog({ level: 'info', message: 'YT Autopilot v2.0 초기화 완료' });
  addLog({ level: 'info', message: '설정에서 API 키를 입력하고 Step 1을 진행하세요.' });

  // 8. 설정 키 미등록 경고
  try {
    var cfg = await window.ytAutopilot.getConfig();
    var claudeKey = cfg && cfg.claude && cfg.claude.apiKey;
    if (!claudeKey) {
      showInfo('Claude API 키가 설정되어 있지 않습니다. 설정에서 입력해주세요.');
    }
  } catch (e) {
    // 조용히 무시
  }

});
