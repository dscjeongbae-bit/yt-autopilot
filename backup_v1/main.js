const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron')
const path = require('path')
const { randomUUID } = require('crypto')

// ── electron-store ────────────────────────────────────────
let store
try {
  const Store = require('electron-store')
  store = new Store({ name: 'yt-autopilot-config' })
} catch(e) {
  const mem = {}
  store = { get: k => mem[k], set: (k,v) => { mem[k]=v }, delete: k => { delete mem[k] } }
}

let mainWindow = null
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280, height: 800, minWidth: 1000, minHeight: 650,
    webPreferences: { nodeIntegration:false, contextIsolation:true, preload:path.join(__dirname,'preload.js') },
    backgroundColor: '#0d1117', title: 'YT Autopilot — 사내 전용', show: false
  })
  mainWindow.loadFile(path.join(__dirname,'index.html'))
  mainWindow.once('ready-to-show', () => mainWindow.show())
}
app.whenReady().then(createWindow)
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

// ── 설정 저장 ─────────────────────────────────────────────
ipcMain.handle('store:get', (_, key) => store.get(key))
ipcMain.handle('store:set', (_, key, val) => { store.set(key, val); return true })
ipcMain.handle('store:delete', (_, key) => { store.delete(key); return true })

// ── YouTube API ───────────────────────────────────────────
async function getValidAuth(tokens) {
  const { google } = require('googleapis')
  const oauth2 = new google.auth.OAuth2()
  oauth2.setCredentials(tokens)
  if (tokens.expiry_date && Date.now() > tokens.expiry_date - 60000) {
    const stored = store.get('oauth.' + (tokens._suffix||'A')) || {}
    if (stored.clientId && stored.clientSecret && tokens.refresh_token) {
      const o2 = new google.auth.OAuth2(stored.clientId, stored.clientSecret)
      o2.setCredentials(tokens)
      const { credentials } = await o2.refreshAccessToken()
      const newTokens = { ...tokens, ...credentials, _suffix: tokens._suffix }
      store.set('tokens.' + (tokens._suffix||'A'), newTokens)
      oauth2.setCredentials(newTokens)
    }
  }
  return oauth2
}

ipcMain.handle('youtube:getChannel', async (_, accessToken) => {
  try {
    const { google } = require('googleapis')
    const auth = await getValidAuth(accessToken)
    const yt = google.youtube({ version:'v3', auth })
    const r = await yt.channels.list({ part:'snippet,statistics,brandingSettings', mine:true })
    return { ok:true, data: r.data.items?.[0] || null }
  } catch(e) { return { ok:false, error:e.message } }
})
ipcMain.handle('youtube:getVideos', async (_, accessToken) => {
  try {
    const { google } = require('googleapis')
    const auth = await getValidAuth(accessToken)
    const yt = google.youtube({ version:'v3', auth })
    const search = await yt.search.list({ part:'id', forMine:true, type:'video', maxResults:50, order:'date' })
    const ids = (search.data.items||[]).map(i=>i.id.videoId).filter(Boolean)
    if (!ids.length) return { ok:true, data:[] }
    const details = await yt.videos.list({ part:'snippet,statistics,contentDetails', id:ids.join(',') })
    return { ok:true, data: details.data.items||[] }
  } catch(e) { return { ok:false, error:e.message } }
})

// ── Claude 채널 분석 ──────────────────────────────────────
ipcMain.handle('claude:analyze', async (_, { apiKey, channel, videos }) => {
  try {
    const Anthropic = require('@anthropic-ai/sdk')
    const client = new Anthropic.default({ apiKey })
    const prompt = `유튜브 채널 분석 전문가로서 아래 채널과 영상 데이터를 분석해 한국어로 상세한 인사이트를 제공하세요.\n채널: ${JSON.stringify({name:channel?.snippet?.title,subs:channel?.statistics?.subscriberCount,views:channel?.statistics?.viewCount,desc:channel?.snippet?.description?.slice(0,300)})}\n최근영상(${videos?.length||0}개): ${JSON.stringify((videos||[]).slice(0,10).map(v=>({title:v.snippet?.title,views:v.statistics?.viewCount,likes:v.statistics?.likeCount,duration:v.contentDetails?.duration})))}\n분석항목: 채널강점/약점, 인기콘텐츠패턴, 개선점, 성장전략, 다음콘텐츠추천`
    const msg = await client.messages.create({ model:'claude-sonnet-4-6', max_tokens:2000, messages:[{role:'user',content:prompt}] })
    return { ok:true, data: msg.content[0].text }
  } catch(e) { return { ok:false, error:e.message } }
})

// ── OAuth2 ────────────────────────────────────────────────
ipcMain.handle('oauth:open', async (_, { clientId, clientSecret, channelSuffix }) => {
  try {
    const { google } = require('googleapis')
    const oauth2 = new google.auth.OAuth2(clientId, clientSecret, 'urn:ietf:wg:oauth:2.0:oob')
    store.set('oauth.' + channelSuffix, { clientId, clientSecret })
    const url = oauth2.generateAuthUrl({ access_type:'offline', scope:['https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/youtube.upload'], prompt:'consent' })
    const { shell } = require('electron')
    shell.openExternal(url)
    return { ok:true, url }
  } catch(e) { return { ok:false, error:e.message } }
})
ipcMain.handle('oauth:exchange', async (_, { code, clientId, clientSecret }) => {
  try {
    const { google } = require('googleapis')
    const oauth2 = new google.auth.OAuth2(clientId, clientSecret, 'urn:ietf:wg:oauth:2.0:oob')
    const { tokens } = await oauth2.getToken(code)
    return { ok:true, tokens }
  } catch(e) { return { ok:false, error:e.message } }
})

// ── 폴더/파일 선택 ───────────────────────────────────────
ipcMain.handle('dialog:selectFolder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties:['openDirectory'] })
  return r.canceled ? { ok:false } : { ok:true, path:r.filePaths[0] }
})
ipcMain.handle('dialog:selectOutputDir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties:['openDirectory','createDirectory'], title:'영상 저장 폴더 선택' })
  return r.canceled ? { ok:false } : { ok:true, path:r.filePaths[0] }
})
ipcMain.handle('dialog:selectAudioFile', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: 'BGM 파일 선택',
    filters: [{ name: '오디오', extensions: ['mp3','wav','aac','m4a','ogg','flac'] }]
  })
  return r.canceled ? { ok:false } : { ok:true, path:r.filePaths[0] }
})
ipcMain.handle('dialog:selectImageFile', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: '수전/설치 참고 이미지 선택',
    filters: [{ name: '이미지', extensions: ['jpg','jpeg','png','webp'] }]
  })
  return r.canceled ? { ok:false } : { ok:true, path:r.filePaths[0] }
})

// ── 파일 스캔 (기본) ──────────────────────────────────────
ipcMain.handle('files:scan', async (_, folderPath) => {
  try {
    const fs = require('fs'), pathM = require('path')
    const IMAGE_EXT=['.jpg','.jpeg','.png','.webp']
    const VIDEO_EXT=['.mp4','.mov','.avi','.mkv','.wmv','.webm','.m4v']
    const DOC_EXT  =['.pdf','.pptx','.ppt','.docx','.doc','.xlsx','.xls','.txt','.md']
    const results = { images:[], videos:[], docs:[], total:0 }
    function scanDir(dir, depth) {
      if (depth > 4) return
      if (pathM.basename(dir).startsWith('_ytap')) return
      let entries; try { entries = fs.readdirSync(dir,{withFileTypes:true}) } catch { return }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue
        const full = pathM.join(dir, e.name)
        if (e.isDirectory()) {
          if (!['node_modules','$RECYCLE.BIN','Windows','Program Files'].includes(e.name)) scanDir(full, depth+1)
        } else {
          const ext = pathM.extname(e.name).toLowerCase()
          let stat; try { stat=fs.statSync(full) } catch { continue }
          const info = { name:e.name, path:full, ext, size:stat.size, modified:stat.mtime.getTime(), folder:pathM.relative(folderPath,dir)||'.' }
          if (IMAGE_EXT.includes(ext)) results.images.push(info)
          else if (VIDEO_EXT.includes(ext)) results.videos.push(info)
          else if (DOC_EXT.includes(ext)) results.docs.push(info)
        }
      }
    }
    scanDir(folderPath, 0)
    results.total = results.images.length + results.videos.length + results.docs.length
    return { ok:true, data:results, folderPath }
  } catch(e) { return { ok:false, error:e.message } }
})


// ══════════════════════════════════════════════════════════════
//  자산 분석 시스템 — 폴더의 모든 자료를 Claude Vision으로 분석
//  결과를 _ytap_index.json 으로 저장 → 앱 재시작 후에도 유지
// ══════════════════════════════════════════════════════════════

function sendAnalyzeProgress(pct, msg) {
  if (mainWindow) mainWindow.webContents.send('analyze:progress', { pct, msg })
}

// 비디오 썸네일 추출 (FFmpeg)
function extractVideoThumb(videoPath, outPath) {
  return new Promise((resolve) => {
    let ffmpeg, fp
    try { ffmpeg=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ffmpeg.setFfmpegPath(fp) }
    catch(_) { resolve(false); return }
    const pathM = require('path')
    ffmpeg(videoPath)
      .screenshots({ count:1, timemarks:['00:00:02'], filename:pathM.basename(outPath), folder:pathM.dirname(outPath), size:'640x360' })
      .on('end', () => resolve(true))
      .on('error', () => resolve(false))
  })
}

// 이미지 특정 영역 크롭 (FFmpeg)
function cropImage(srcPath, destPath, x, y, w, h) {
  return new Promise((resolve, reject) => {
    let ff, fp
    try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
    catch(e) { reject(new Error('FFmpeg 로드')); return }
    ff().input(srcPath)
      .outputOptions(['-vframes','1','-q:v','2','-vf',`crop=${Math.round(w)}:${Math.round(h)}:${Math.round(x)}:${Math.round(y)}`])
      .output(destPath)
      .on('end', () => resolve(destPath))
      .on('error', e => reject(new Error('crop: '+e.message)))
      .run()
    setTimeout(() => reject(new Error('crop 타임아웃')), 30000)
  })
}

// 영상에서 특정 초에 프레임 1장 추출
function extractFrameAt(videoPath, outPath, timeSec) {
  return new Promise(resolve => {
    let ff, fp
    try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
    catch(_) { resolve(false); return }
    const mm = String(Math.floor(timeSec/60)).padStart(2,'0')
    const ss = String(Math.floor(timeSec%60)).padStart(2,'0')
    ff(videoPath)
      .seekInput(`00:${mm}:${ss}`)
      .outputOptions(['-vframes','1','-q:v','3','-s','640x360'])
      .output(outPath)
      .on('end', () => resolve(true))
      .on('error', () => resolve(false))
      .run()
    setTimeout(() => resolve(false), 20000)
  })
}

// 영상 구간 자동 장면 태깅 (5초 간격 썸네일 → Claude Vision 일괄 분석)
async function extractVideoScenes(videoPath, claudeClient, tmpDir) {
  const fs = require('fs'), pathM = require('path')
  try {
    // 영상 길이 측정
    const duration = await getAudioDuration(videoPath)
    if (duration < 5) return []

    // 5초 간격, 최대 8개 타임스탬프 생성 (첫 5초~끝 3초 제외)
    const interval = Math.max(5, Math.floor(duration / 8))
    const timestamps = []
    for (let t = interval; t < duration - 2; t += interval) {
      timestamps.push(Math.round(t))
      if (timestamps.length >= 8) break
    }
    if (!timestamps.length) timestamps.push(Math.round(duration / 2))

    // 썸네일 추출
    const thumbEntries = []
    for (const ts of timestamps) {
      const thumbPath = pathM.join(tmpDir, `scthumb_${Math.round(ts)}.jpg`)
      const ok = await extractFrameAt(videoPath, thumbPath, ts)
      if (ok && fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 1000) {
        thumbEntries.push({ path: thumbPath, ts })
      }
    }
    if (!thumbEntries.length || !claudeClient) return []

    // Claude Vision 일괄 분석 (이미지 + 타임스탬프 레이블)
    const contentBlocks = []
    for (const { path: tp, ts } of thumbEntries) {
      const buf = fs.readFileSync(tp)
      contentBlocks.push({ type:'image', source:{ type:'base64', media_type:'image/jpeg', data:buf.toString('base64') } })
      contentBlocks.push({ type:'text', text:`[${ts}초]` })
    }
    contentBlocks.push({ type:'text', text:`위 ${thumbEntries.length}개 영상 프레임을 순서대로 분석하여 JSON 배열만 출력 (코드블록 없이):\n[{"start":초,"scene":"한국어 장면 설명 1문장","tag":"product_demo|installation|lifestyle|comparison|closeup|b_roll|text_screen|outdoor","quality":1~10}]` })

    const msg = await claudeClient.messages.create({
      model: 'claude-sonnet-4-6', max_tokens: 800,
      messages: [{ role:'user', content: contentBlocks }]
    })
    const raw = msg.content[0].text.replace(/```json|```/g,'').trim()
    let scenes; try { scenes = JSON.parse(raw) } catch(_) { return [] }
    if (!Array.isArray(scenes)) return []

    // end 계산: 다음 씬 start 또는 +interval
    return scenes.map((sc, idx) => ({
      start: sc.start,
      end:   scenes[idx+1] ? scenes[idx+1].start : Math.min((sc.start||0) + interval, Math.round(duration)),
      scene: sc.scene,
      tag:   sc.tag,
      quality: sc.quality || 6
    }))
  } catch(e) {
    console.warn('[extractVideoScenes] 실패:', e.message)
    return []
  }
}

// 문서 텍스트 추출 (txt/md/pdf 단순 버전)
function extractDocText(filePath, ext) {
  const fs = require('fs')
  try {
    if (['.txt','.md'].includes(ext)) return fs.readFileSync(filePath,'utf8').slice(0,2000)
    if (ext==='.pdf') {
      const buf = fs.readFileSync(filePath)
      const str = buf.toString('latin1')
      const matches = str.match(/BT[\s\S]*?ET/g) || []
      const texts = []
      for (const block of matches.slice(0,100)) {
        const tjs = block.match(/\(([^)]{2,100})\)\s*Tj/g) || []
        for (const t of tjs) texts.push(t.replace(/^\(|\)\s*Tj$/g,''))
      }
      return texts.join(' ').replace(/[^\uAC00-\uD7A3\u0020-\u007E]/g,' ').replace(/\s+/g,' ').slice(0,1500)
    }
  } catch(_) {}
  return ''
}

function getImageDimensions(imgPath) {
  return new Promise(resolve => {
    try {
      const ff = require('fluent-ffmpeg'), fp = require('ffmpeg-static')
      ff.setFfmpegPath(fp)
      ff.ffprobe(imgPath, (err, data) => {
        if (err) return resolve(null)
        const stream = (data.streams || []).find(s => s.codec_type === 'video') || data.streams?.[0]
        if (stream?.width && stream?.height) resolve({ width: stream.width, height: stream.height })
        else resolve(null)
      })
    } catch(_) { resolve(null) }
  })
}

function validateCropRegions(regions, imgWidth, imgHeight) {
  if (!Array.isArray(regions) || !imgWidth || !imgHeight) return regions || []
  return regions.map(r => {
    const x = Math.max(0, Math.min(Math.round(r.x || 0), imgWidth - 10))
    const y = Math.max(0, Math.min(Math.round(r.y || 0), imgHeight - 10))
    const w = Math.max(20, Math.min(Math.round(r.width || 100), imgWidth - x))
    const h = Math.max(20, Math.min(Math.round(r.height || 100), imgHeight - y))
    return {
      label: r.label || 'unknown',
      tag:   r.tag || 'misc',
      x, y, width: w, height: h,
      relX: +(x / imgWidth).toFixed(4),
      relY: +(y / imgHeight).toFixed(4),
      relW: +(w / imgWidth).toFixed(4),
      relH: +(h / imgHeight).toFixed(4)
    }
  }).filter(r => r.width >= 20 && r.height >= 20)
}

// ── 핵심: 폴더 완전 분석 ─────────────────────────────────
ipcMain.handle('assets:analyzeFolder', async (_, { folderPath, forceReanalyze }) => {
  const fs    = require('fs')
  const pathM = require('path')
  const os    = require('os')

  const claudeKey = await store.get('claude.apiKey')
  if (!claudeKey) return { ok:false, error:'Claude API Key가 필요합니다' }

  const indexPath = pathM.join(folderPath, '_ytap_index.json')

  // 기존 인덱스 로드 (증분 분석용)
  let existingMap = {}
  if (!forceReanalyze && fs.existsSync(indexPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(indexPath,'utf8'))
      for (const item of (saved.assets||[])) existingMap[item.path] = item
    } catch(_) {}
  }

  const IMAGE_EXT = ['.jpg','.jpeg','.png','.webp']
  const VIDEO_EXT = ['.mp4','.mov','.avi','.mkv','.wmv','.webm','.m4v']
  const DOC_EXT   = ['.pdf','.pptx','.ppt','.docx','.doc','.txt','.md','.xlsx','.xls']

  // 전체 파일 스캔
  const allFiles = []
  function scanDir(dir, depth) {
    if (depth > 5) return
    if (pathM.basename(dir).startsWith('_ytap')) return
    let entries; try { entries=fs.readdirSync(dir,{withFileTypes:true}) } catch { return }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const full = pathM.join(dir, e.name)
      if (e.isDirectory()) {
        if (!['node_modules','$RECYCLE.BIN','System Volume Information'].includes(e.name)) scanDir(full, depth+1)
      } else {
        const ext = pathM.extname(e.name).toLowerCase()
        let stat; try { stat=fs.statSync(full) } catch { continue }
        if ([...IMAGE_EXT,...VIDEO_EXT,...DOC_EXT].includes(ext))
          allFiles.push({ name:e.name, path:full, ext, size:stat.size, modified:stat.mtime.getTime(), folder:pathM.relative(folderPath,dir)||'.' })
      }
    }
  }
  scanDir(folderPath, 0)

  const total = allFiles.length
  if (!total) return { ok:false, error:'분석할 파일이 없습니다' }

  sendAnalyzeProgress(2, `📁 ${total}개 파일 발견. Claude Vision 분석 시작...`)

  const Anthropic = require('@anthropic-ai/sdk')
  const client    = new Anthropic.default({ apiKey: claudeKey })
  const tmpDir    = pathM.join(os.tmpdir(), 'ytap-analyze-' + Date.now())
  fs.mkdirSync(tmpDir, { recursive:true })

  const results = []
  let done = 0, skipped = 0, newlyAnalyzed = 0

  for (const file of allFiles) {
    done++
    const pct = Math.round(3 + (done / total) * 85)

    // 이미 분석됐고 수정일 동일하면 재사용
    const cached = existingMap[file.path]
    if (cached && cached.modified === file.modified && cached.analyzed) {
      results.push(cached)
      skipped++
      sendAnalyzeProgress(pct, `♻️ 캐시 (${done}/${total}): ${file.name}`)
      continue
    }

    sendAnalyzeProgress(pct, `🔍 Vision 분석 (${done}/${total}): ${file.name}`)
    newlyAnalyzed++

    // ── 이미지 분석 ──────────────────────────────────────
    if (IMAGE_EXT.includes(file.ext)) {
      try {
        if (file.size > 8*1024*1024) {
          // 8MB 초과: 파일명/폴더로 추론
          results.push({ ...file, category:'image', assetType:'misc', description:`대용량 이미지: ${file.name} (폴더: ${file.folder})`, tags:[file.name.replace(/\.[^.]+$/,''), file.folder], isProductShot:false, productName:null, quality:4, useFor:[], backgroundQuality:'unknown', shootingAngle:'none', suggestedNbPrompt:null, imgWidth:null, imgHeight:null, cropRegions:[], analyzed:false, skipReason:'large_file' })
          continue
        }
        const dims = await getImageDimensions(file.path)
        const imgW = dims?.width || null
        const imgH = dims?.height || null
        const dimInfo = imgW && imgH ? `\n\n이미지 해상도: ${imgW}×${imgH}px — cropRegions 좌표는 반드시 이 해상도 기준 절대 픽셀값으로 지정하세요.` : ''
        const buf  = fs.readFileSync(file.path)
        const b64  = buf.toString('base64')
        const mime = file.ext==='.png'?'image/png':file.ext==='.webp'?'image/webp':'image/jpeg'

        const msg = await client.messages.create({
          model: 'claude-sonnet-4-6',
          max_tokens: 700,
          messages: [{
            role: 'user',
            content: [
              { type:'image', source:{ type:'base64', media_type:mime, data:b64 } },
              { type:'text', text:`이 이미지를 분석하세요. 반드시 JSON만 출력 (코드블록, 설명 없이):${dimInfo}
{"assetType":"product_shot|product_cutout|lifestyle|installation|usage|before_after|diagram|text_graphic|packaging|certification|person|misc","description":"이미지에 무엇이 있는지 2~3문장 한국어 설명","productName":"제품명 또는 null","tags":["태그1","태그2","태그3","태그4"],"isProductShot":true/false,"shootingAngle":"front|side|top|angle|closeup|installed|wide|none","backgroundQuality":"clean|average|cluttered|poor","quality":1~10,"useFor":["intro","product_feature","comparison","lifestyle","background","closing","b_roll","installation"],"suggestedNbPrompt":"이 이미지를 홍보영상용으로 개선하기 위한 나노바나나 영문 프롬프트 또는 null","cropRegions":[{"label":"한국어 레이블 (예: 제품 전체, 성능비교표, 인증마크, 설치부위, 로고, 필터 내부, 수전 연결부 등)","tag":"product_body|comparison_table|certification|installation_detail|logo|filter_inside|connector|text_info|spec_table|before_after|misc","x":좌상단X픽셀,"y":좌상단Y픽셀,"width":폭픽셀,"height":높이픽셀}]}
★ cropRegions 작성 규칙:
- 이미지에서 독립적으로 활용 가능한 영역을 모두 식별 (최소 1개, 최대 6개)
- 제품이 있으면 반드시 "제품 전체" 영역 포함
- 비교표/스펙표가 있으면 해당 표 영역 별도 지정
- 인증마크/로고가 있으면 별도 영역 지정
- tag는 위 목록에서 가장 적합한 것 선택
- 좌표는 이미지 좌상단(0,0) 기준 절대 픽셀값` }
            ]
          }]
        })
        const raw  = msg.content[0].text.replace(/```json|```/g,'').trim()
        let meta; try { meta=JSON.parse(raw) } catch(_) { meta={ assetType:'misc', description:file.name, tags:[file.name.replace(/\.[^.]+$/,'')], isProductShot:false, productName:null, quality:5, useFor:[], backgroundQuality:'unknown', shootingAngle:'none', suggestedNbPrompt:null, cropRegions:[] } }
        if (meta.cropRegions && imgW && imgH) {
          meta.cropRegions = validateCropRegions(meta.cropRegions, imgW, imgH)
          if (meta.cropRegions.length) console.log(`[CropRegions] ${file.name}: ${meta.cropRegions.length}개 영역`)
        }
        results.push({ ...file, category:'image', ...meta, imgWidth:imgW, imgHeight:imgH, analyzed:true })
      } catch(e) {
        results.push({ ...file, category:'image', assetType:'misc', description:file.name, tags:[file.name.replace(/\.[^.]+$/,'')], isProductShot:false, productName:null, quality:5, useFor:[], backgroundQuality:'unknown', shootingAngle:'none', suggestedNbPrompt:null, imgWidth:null, imgHeight:null, cropRegions:[], analyzed:false, error:e.message })
      }
    }

    // ── 영상 분석 (썸네일→Vision) ────────────────────────
    else if (VIDEO_EXT.includes(file.ext)) {
      try {
        const thumbPath = pathM.join(tmpDir, `thumb_${done}.jpg`)
        const thumbOk   = await extractVideoThumb(file.path, thumbPath)
        let meta = { assetType:'b_roll', description:`영상: ${file.name}`, tags:[file.name.replace(/\.[^.]+$/,''), file.folder], isProductShot:false, productName:null, quality:6, useFor:['b_roll','dynamic_scene'], analyzed:false }

        if (thumbOk && fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 1000) {
          const buf = fs.readFileSync(thumbPath)
          const msg2 = await client.messages.create({
            model: 'claude-sonnet-4-6',
            max_tokens: 300,
            messages: [{ role:'user', content:[
              { type:'image', source:{ type:'base64', media_type:'image/jpeg', data:buf.toString('base64') } },
              { type:'text', text:'영상 썸네일입니다. JSON만 출력:\n{"assetType":"product_demo|lifestyle_video|tutorial|comparison|b_roll|outdoor|indoor","description":"영상 내용 한국어 2문장","productName":"제품명 또는 null","tags":["태그1","태그2","태그3"],"isProductShot":true/false,"quality":1~10,"useFor":["dynamic_scene","product_demo","lifestyle","b_roll","comparison"]}' }
            ]}]
          })
          const raw2 = msg2.content[0].text.replace(/```json|```/g,'').trim()
          try { meta={ ...meta, ...JSON.parse(raw2), analyzed:true } } catch(_) {}
        }
        // 장면 자동 태깅 (5초 간격 썸네일 → Claude Vision 일괄 분석)
        let scenes = []
        try {
          sendAnalyzeProgress(pct, `🎬 장면 분석 (${done}/${total}): ${file.name}`)
          scenes = await extractVideoScenes(file.path, client, tmpDir)
          if (scenes.length) console.log(`[Scenes] ${file.name}: ${scenes.length}개 장면 태깅`)
        } catch(_) {}
        results.push({ ...file, category:'video', ...meta, scenes })
      } catch(e) {
        results.push({ ...file, category:'video', assetType:'b_roll', description:`영상: ${file.name}`, tags:[file.name.replace(/\.[^.]+$/,'')], isProductShot:false, productName:null, quality:5, useFor:['b_roll'], analyzed:false })
      }
    }

    // ── 문서 분석 ──────────────────────────────────────────
    else if (DOC_EXT.includes(file.ext)) {
      const docText = extractDocText(file.path, file.ext)
      let meta = { assetType:'document', description:`문서: ${file.name}`, tags:[file.name.replace(/\.[^.]+$/,'')], summary:'', quality:6, useFor:['script_reference','product_info'], analyzed:false }
      if (docText.length > 30) {
        try {
          const msg3 = await client.messages.create({
            model: 'claude-sonnet-4-6',
            max_tokens: 300,
            messages: [{ role:'user', content:`문서 내용 분석. JSON만:\n{"summary":"핵심 내용 2~3문장 한국어","tags":["태그1","태그2","태그3"],"mainTopic":"제품명/주제","useFor":["script_reference","product_info","spec_data","marketing_copy"]}\n\n내용:\n${docText}` }]
          })
          const raw3 = msg3.content[0].text.replace(/```json|```/g,'').trim()
          try { meta={ ...meta, ...JSON.parse(raw3), analyzed:true } } catch(_) {}
        } catch(_) {}
      }
      results.push({ ...file, category:'document', ...meta })
    }
  }

  sendAnalyzeProgress(89, '🗂 자료 정리 및 분류 폴더 생성 중...')

  // ── 자동 정리: _ytap_organized 폴더 ─────────────────────
  const organizedDir = pathM.join(folderPath, '_ytap_organized')
  const catDirs = {
    product_shot:'01_제품샷',  lifestyle:'02_라이프스타일',
    before_after:'03_비포에프터', diagram:'04_다이어그램',
    text_graphic:'05_텍스트그래픽', packaging:'06_패키징',
    certification:'07_인증서', person:'08_인물',
    video:'09_영상', document:'10_문서', misc:'99_기타'
  }
  for (const d of Object.values(catDirs)) {
    fs.mkdirSync(pathM.join(organizedDir, d), { recursive:true })
  }

  for (const item of results) {
    try {
      let destSubDir
      if (item.category==='video')    destSubDir = catDirs.video
      else if (item.category==='document') destSubDir = catDirs.document
      else destSubDir = catDirs[item.assetType] || catDirs.misc

      const destDir  = pathM.join(organizedDir, destSubDir)
      const destPath = pathM.join(destDir, item.name)
      if (!fs.existsSync(destPath)) {
        try { fs.copyFileSync(item.path, destPath) } catch(_) {}
      }
      item.organizedPath = destPath
    } catch(_) { item.organizedPath = item.path }
  }

  sendAnalyzeProgress(92, '🎨 Brand Asset Guide 생성 중...')

  // ── Brand_Asset_Guide 생성 ────────────────────────────────
  // 제품샷 상위 3개 + 문서 요약으로 브랜드 정체성 추출
  const productShots = results.filter(r=>r.isProductShot && r.category==='image').sort((a,b)=>(b.quality||5)-(a.quality||5))
  let brandGuide = null
  try {
    const topShots = productShots.slice(0, 3)
    const docSummaries = results.filter(r=>r.category==='document').map(d=>d.summary||d.description).filter(Boolean).slice(0,3).join(' / ')
    if (topShots.length > 0) {
      const contentBlocks = []
      for (const shot of topShots) {
        try {
          const buf = fs.readFileSync(shot.path)
          const mime = shot.ext==='.png'?'image/png':shot.ext==='.webp'?'image/webp':'image/jpeg'
          contentBlocks.push({ type:'image', source:{ type:'base64', media_type:mime, data:buf.toString('base64') } })
        } catch(_) {}
      }
      contentBlocks.push({ type:'text', text:`제품 문서 요약: ${docSummaries||'없음'}\n\n위 제품 이미지들을 분석해 브랜드 가이드를 JSON으로만 출력하라:\n{"productName":"제품명","brandColors":["주색상1","주색상2"],"productTexture":"외형 재질/질감 설명","logoPosition":"로고 위치","keyFeatures":["핵심특징1","핵심특징2","핵심특징3"],"brandTone":"브랜드 감성 키워드 (예: 프리미엄, 청결, 기술력)","visualStyle":"영상 스타일 제안 (예: 미니멀 럭셔리, 클린 사이언스)","colorGrade":"AI 이미지 생성용 색감 지시 영문 (예: cool blue and clean white tones, cinematic)","reusableCutTypes":["재사용 가능한 영상 컷 유형 (예: water flowing, filter closeup)"],"hookConcept":"후킹 첫 장면 아이디어 영문"}` })
      const bgMsg = await client.messages.create({ model:'claude-sonnet-4-6', max_tokens:600, messages:[{ role:'user', content:contentBlocks }] })
      const raw = bgMsg.content[0].text.replace(/```json|```/g,'').trim()
      try { brandGuide = JSON.parse(raw) } catch(_) {}
    }
  } catch(e) { console.warn('[BrandGuide] 생성 실패:', e.message) }
  if (brandGuide) console.log('[BrandGuide] 생성 완료:', brandGuide.productName, '/', brandGuide.brandTone)

  sendAnalyzeProgress(95, '💾 인덱스 저장 중...')

  // ── 인덱스 저장 ──────────────────────────────────────────
  const index = {
    version: 4,
    folderPath,
    analyzedAt: new Date().toISOString(),
    brandGuide,
    stats: {
      total: results.length,
      newlyAnalyzed,
      fromCache: skipped,
      productShots: productShots.length,
      lifestyle:    results.filter(r=>r.assetType==='lifestyle').length,
      videos:       results.filter(r=>r.category==='video').length,
      documents:    results.filter(r=>r.category==='document').length,
      installation: results.filter(r=>r.assetType==='installation').length,
      withCropRegions: results.filter(r=>r.cropRegions?.length > 0).length,
      totalCropRegions: results.reduce((n,r) => n + (r.cropRegions?.length || 0), 0)
    },
    assets: results
  }

  try { fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf8') } catch(e) { console.warn('인덱스 파일 저장 실패:', e.message) }
  store.set('assetIndex.' + Buffer.from(folderPath).toString('base64').slice(0,40), { ...index, assets: index.assets.slice(0,200) })

  try { fs.rmSync(tmpDir,{recursive:true,force:true}) } catch(_) {}

  sendAnalyzeProgress(100, `✅ 완료! ${results.length}개 분석 (신규:${newlyAnalyzed}, 캐시:${skipped})`)
  return { ok:true, index, indexPath }
})

// ── 저장된 인덱스 로드 ────────────────────────────────────
ipcMain.handle('assets:loadIndex', async (_, folderPath) => {
  const fs   = require('fs')
  const pathM= require('path')
  const indexPath = pathM.join(folderPath, '_ytap_index.json')
  if (fs.existsSync(indexPath)) {
    try { return { ok:true, index:JSON.parse(fs.readFileSync(indexPath,'utf8')), fromFile:true } }
    catch(e) { return { ok:false, error:'인덱스 파일 손상: '+e.message } }
  }
  const storeKey = 'assetIndex.' + Buffer.from(folderPath).toString('base64').slice(0,40)
  const cached = store.get(storeKey)
  if (cached) return { ok:true, index:cached, fromFile:false }
  return { ok:false, error:'분석된 인덱스 없음. 자료 분석을 먼저 실행하세요.' }
})


// 크롭 영역 미리보기 생성
ipcMain.handle('assets:cropPreview', async (_, { imagePath, cropRegion, outputPath }) => {
  try {
    const fs = require('fs')
    if (!fs.existsSync(imagePath)) return { ok: false, error: '이미지 파일 없음' }
    const { x, y, width, height } = cropRegion
    if (!width || !height) return { ok: false, error: '유효하지 않은 크롭 영역' }
    await cropImage(imagePath, outputPath, x, y, width, height)
    const exists = fs.existsSync(outputPath) && fs.statSync(outputPath).size > 500
    return exists ? { ok: true, path: outputPath } : { ok: false, error: '크롭 실패' }
  } catch (e) { return { ok: false, error: e.message } }
})

// 전체 크롭 영역 요약 조회
ipcMain.handle('assets:getCropSummary', async (_, folderPath) => {
  const fs = require('fs'), pathM = require('path')
  try {
    const indexPath = pathM.join(folderPath, '_ytap_index.json')
    if (!fs.existsSync(indexPath)) return { ok: false, error: '인덱스 없음' }
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
    const croppable = (index.assets || [])
      .filter(a => a.cropRegions?.length > 0)
      .map(a => ({
        name: a.name, path: a.path,
        imgWidth: a.imgWidth, imgHeight: a.imgHeight,
        assetType: a.assetType, cropRegions: a.cropRegions
      }))
    return {
      ok: true,
      totalImages: croppable.length,
      totalRegions: croppable.reduce((n, a) => n + a.cropRegions.length, 0),
      assets: croppable
    }
  } catch (e) { return { ok: false, error: e.message } }
})

// ── 콘텐츠 기획 (인덱스 기반) ────────────────────────────
ipcMain.handle('claude:planContent', async (_, { apiKey, files, channelInfo, assetIndex, request }) => {
  try {
    const Anthropic = require('@anthropic-ai/sdk')
    const client = new Anthropic.default({ apiKey })

    // assetIndex가 있으면 더 풍부한 정보 사용
    let assetSummary = ''
    if (assetIndex?.assets?.length > 0) {
      const assets = assetIndex.assets
      const productShots = assets.filter(a=>a.isProductShot).slice(0,20)
      const topOthers    = assets.filter(a=>!a.isProductShot && a.category==='image' && (a.quality||5)>=7).slice(0,10)
      const videos       = assets.filter(a=>a.category==='video').slice(0,10)
      const docs         = assets.filter(a=>a.category==='document').slice(0,5)
      assetSummary = `
분석된 자산 인덱스 요약 (총 ${assets.length}개):
제품샷 (${productShots.length}개): ${JSON.stringify(productShots.map(a=>({ name:a.name, desc:a.description?.slice(0,60), product:a.productName, tags:a.tags?.slice(0,3) })))}
라이프스타일/기타 고품질 이미지: ${JSON.stringify(topOthers.map(a=>({ name:a.name, desc:a.description?.slice(0,60) })))}
영상 (${videos.length}개): ${JSON.stringify(videos.map(a=>({ name:a.name, desc:a.description?.slice(0,60) })))}
문서 (${docs.length}개): ${JSON.stringify(docs.map(a=>({ name:a.name, summary:a.summary?.slice(0,100) })))}`
    } else {
      assetSummary = `이미지 ${files?.images?.length||0}개, 영상 ${files?.videos?.length||0}개, 문서 ${files?.docs?.length||0}개`
    }

    const prompt = `당신은 유튜브 콘텐츠 기획 전문가입니다.
채널: ${channelInfo ? JSON.stringify({name:channelInfo.snippet?.title,subs:channelInfo.statistics?.subscriberCount,desc:channelInfo.snippet?.description?.slice(0,200)}) : '없음'}
${assetSummary}
요청: ${request||'보유 자료를 최대한 활용한 유튜브 영상 아이디어 제안'}

JSON만 출력(코드블록 없이):
{"overview":"전략 요약","ideas":[{"title":"영상 제목","concept":"콘셉트","keyAssets":["활용할 핵심 자산 파일명1","파일명2"],"script_outline":["인트로","본론1","본론2","아웃트로"],"thumbnail":"썸네일 아이디어","tags":["태그1","태그2"],"duration":"예상 길이","priority":"높음/중간/낮음"}],"tip":"자산 활용 팁"}`

    const msg = await client.messages.create({ model:'claude-sonnet-4-6', max_tokens:4000, messages:[{role:'user',content:prompt}] })
    const raw = msg.content[0].text.replace(/```json|```/g,'').trim()
    let parsed; try { parsed=JSON.parse(raw) } catch(pe) {
      const lastComma = raw.lastIndexOf('},')
      if (lastComma>0) { try { parsed=JSON.parse(raw.substring(0,lastComma+1)+']}'); parsed._truncated=true } catch(_) { return {ok:false,error:'파싱 오류: '+pe.message} } }
      else return { ok:false, error:'파싱 오류: '+pe.message }
    }
    return { ok:true, data:parsed }
  } catch(e) { return { ok:false, error:e.message } }
})

// ── 스크립트 생성 (인덱스 기반) ──────────────────────────
ipcMain.handle('claude:generateScript', async (_, { apiKey, idea, channelInfo, assetIndex }) => {
  try {
    const Anthropic = require('@anthropic-ai/sdk')
    const client = new Anthropic.default({ apiKey })

    // 분석된 인덱스에서 관련 자산 추출
    let relevantAssets = []
    if (assetIndex?.assets?.length > 0) {
      relevantAssets = assetIndex.assets
        .filter(a => a.category==='image' && a.quality >= 6)
        .sort((a,b) => (b.isProductShot?1:0)-(a.isProductShot?1:0) || (b.quality||5)-(a.quality||5))
        .slice(0,40)
    }

    const prompt = `당신은 10년 경력의 유튜브 광고 영상 감독 겸 스크립트 작가입니다. 나레이션 한 문장 한 문장이 실제 영상 화면과 1:1로 대응되어야 합니다.

채널: ${channelInfo?.snippet?.title || '제품 채널'}
영상 제목: ${idea.title}
콘셉트: ${idea.concept}

보유 자산 목록 (참고용 — 나레이션 내용과 정확히 일치할 때만 사용):
${relevantAssets.length > 0
  ? relevantAssets.map(a=>`파일: ${a.name} | 유형: ${a.assetType} | 설명: ${a.description?.slice(0,80)} | 제품샷: ${a.isProductShot?'Y':'N'} | 품질: ${a.quality||5}/10`).join('\n')
  : '(보유 자산 없음 — AI 이미지 생성으로 모든 화면 제작)'}

=== 핵심 원칙 (반드시 지킬 것) ===
1. 나레이션이 말하는 내용이 화면에 그대로 보여야 한다
   - 나레이션: "잔류염소가 피부를 자극합니다" → 화면: 수돗물 속 화학물질이 피부에 닿아 붉게 반응하는 장면 (제품 사진 절대 불가)
   - 나레이션: "샤워 후 건조함이 느껴집니다" → 화면: 샤워 후 피부가 당기는 사람의 표정/동작
   - 나레이션: "제품을 사용해보세요" → 화면: 실제 제품을 손에 들고 사용하는 장면

2. nbPrompt 작성 규칙 (모든 세그먼트 필수):
   - 나레이션에서 묘사하는 정확한 장면을 영문으로 묘사 (80~120 words)
   - Photorealistic, cinematic quality, professional advertisement style
   - 구체적 피사체 + 환경 + 조명 + 색감 + 분위기 모두 포함
   - 절대 "product photo" 또는 제품 단독샷으로 대체 금지 (개념/상황 묘사가 우선)

3. veoPrompt 작성 규칙 (모든 세그먼트 필수):
   - 해당 장면이 8초간 어떻게 움직이는지 영문으로 (30~50 words)
   - 카메라 움직임(pan, zoom, dolly, static 등) + 피사체 동작 모두 포함

4. primaryAsset 지정 기준:
   - 보유 자산이 나레이션 내용과 장면이 동일할 때만 파일명 기재
   - 단순히 "제품과 관련 있음" 수준이면 null로 기재

=== 세그먼트 구성 ===
- 총 6~8개 세그먼트 (영상 60초~4분 분량)
- 도입(문제 제시) → 원인 설명 → 해결책 소개 → 제품 특징 → 사용 후기/효과 → CTA 흐름

JSON만 출력(코드블록 없이):
{"title":"최종 영상 제목","description":"YouTube 설명글 SEO 최적화 200자","tags":["태그1","태그2","태그3","태그4","태그5"],"segments":[{"order":1,"text":"나레이션 텍스트 (TTS 읽힐 내용, 자연스러운 완성된 문장)","caption":"화면 자막 20자 이내","primaryAsset":"자산파일명 또는 null","nbPrompt":"Detailed English image generation prompt (80-120 words) depicting EXACTLY what the narration describes. Include subject, environment, lighting, color, mood. Photorealistic cinematic advertisement style.","veoPrompt":"English camera and motion description for 8-second video clip: camera movement type, subject action, pace."}]}`

    const msg = await client.messages.create({ model:'claude-sonnet-4-6', max_tokens:3500, messages:[{role:'user',content:prompt}] })
    const text = msg.content[0].text.replace(/```json|```/g,'').trim()
    let parsed; try { parsed=JSON.parse(text) } catch(e) { return {ok:false,error:'스크립트 파싱 오류: '+e.message} }
    return { ok:true, data:parsed }
  } catch(e) { return { ok:false, error:e.message } }
})

// ── TTS 음성 목록 (Google Cloud TTS or Edge TTS fallback) ──
ipcMain.handle('elevenlabs:getVoices', async (_, apiKey) => {
  const isGoogleKey = apiKey && apiKey !== 'edge-tts' && apiKey.length > 20
  if (isGoogleKey) {
    const googleVoices = [
      { voice_id:'ko-KR-Neural2-A', name:'Neural2-A (여성·자연스러움)', labels:{ language:'한국어', style:'자연스러움', provider:'Google' } },
      { voice_id:'ko-KR-Neural2-B', name:'Neural2-B (남성·자연스러움)', labels:{ language:'한국어', style:'자연스러움', provider:'Google' } },
      { voice_id:'ko-KR-Neural2-C', name:'Neural2-C (남성·표준)',       labels:{ language:'한국어', style:'표준',       provider:'Google' } },
      { voice_id:'ko-KR-Neural2-D', name:'Neural2-D (여성·표준)',       labels:{ language:'한국어', style:'표준',       provider:'Google' } },
      { voice_id:'ko-KR-Wavenet-A', name:'Wavenet-A (여성·부드러움)',   labels:{ language:'한국어', style:'부드러움',   provider:'Google' } },
      { voice_id:'ko-KR-Wavenet-B', name:'Wavenet-B (여성·밝음)',       labels:{ language:'한국어', style:'밝음',       provider:'Google' } },
      { voice_id:'ko-KR-Wavenet-C', name:'Wavenet-C (남성·차분)',       labels:{ language:'한국어', style:'차분',       provider:'Google' } },
      { voice_id:'ko-KR-Wavenet-D', name:'Wavenet-D (남성·친근함)',     labels:{ language:'한국어', style:'친근함',     provider:'Google' } },
      { voice_id:'ko-KR-Standard-A', name:'Standard-A (여성·표준)',     labels:{ language:'한국어', style:'표준',       provider:'Google' } },
      { voice_id:'ko-KR-Standard-B', name:'Standard-B (여성·표준)',     labels:{ language:'한국어', style:'표준',       provider:'Google' } },
      { voice_id:'ko-KR-Standard-C', name:'Standard-C (남성·표준)',     labels:{ language:'한국어', style:'표준',       provider:'Google' } },
      { voice_id:'ko-KR-Standard-D', name:'Standard-D (남성·표준)',     labels:{ language:'한국어', style:'표준',       provider:'Google' } },
    ]
    return { ok:true, voices: googleVoices }
  }
  // Edge TTS fallback
  const voices = [
    { voice_id:'ko-KR-SunHiNeural',    name:'선희 (여성·표준)',        labels:{ language:'한국어', style:'표준',       provider:'Edge' } },
    { voice_id:'ko-KR-InJoonNeural',   name:'인준 (남성·표준)',        labels:{ language:'한국어', style:'표준',       provider:'Edge' } },
    { voice_id:'ko-KR-HyunsuNeural',   name:'현수 (남성·자연스러움)', labels:{ language:'한국어', style:'자연스러움', provider:'Edge' } },
    { voice_id:'ko-KR-BongJinNeural',  name:'봉진 (남성·친근함)',     labels:{ language:'한국어', style:'친근함',     provider:'Edge' } },
    { voice_id:'ko-KR-GookMinNeural',  name:'국민 (남성·차분)',        labels:{ language:'한국어', style:'차분',       provider:'Edge' } },
    { voice_id:'ko-KR-JiMinNeural',    name:'지민 (여성·밝음)',        labels:{ language:'한국어', style:'밝음',       provider:'Edge' } },
    { voice_id:'ko-KR-SeoHyeonNeural', name:'서현 (여성·부드러움)',   labels:{ language:'한국어', style:'부드러움',   provider:'Edge' } },
    { voice_id:'ko-KR-YuJinNeural',    name:'유진 (여성·따뜻함)',     labels:{ language:'한국어', style:'따뜻함',     provider:'Edge' } },
  ]
  return { ok:true, voices }
})


// ══════════════════════════════════════════════════════════════
//  AI 헬퍼 함수
// ══════════════════════════════════════════════════════════════

// TTS
async function generateTTS(apiKey, text, voiceId, outputPath) {
  const fs    = require('fs')
  const https = require('https')
  const voice = voiceId || 'ko-KR-Neural2-A'

  // ── 방법 1: Google Cloud TTS ──────────────────────
  const isGoogleKey = apiKey && apiKey !== 'edge-tts' && apiKey.length > 20
  if (isGoogleKey) {
    try {
      const langMatch = voice.match(/^([a-z]{2}-[A-Z]{2})/)
      const langCode  = langMatch ? langMatch[1] : 'ko-KR'
      const body = JSON.stringify({
        input:       { text },
        voice:       { languageCode: langCode, name: voice },
        audioConfig: { audioEncoding: 'MP3', speakingRate: 1.0, pitch: 0.0 }
      })
      const audioB64 = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'texttospeech.googleapis.com',
          path:     '/v1/text:synthesize',
          method:   'POST',
          headers:  { 'Content-Type':'application/json', 'X-Goog-Api-Key': apiKey, 'Content-Length': Buffer.byteLength(body) }
        }, res => {
          let str = ''; res.on('data', d => str += d)
          res.on('end', () => {
            try {
              const j = JSON.parse(str)
              if (j.audioContent) resolve(j.audioContent)
              else reject(new Error(j.error?.message || JSON.stringify(j).slice(0, 200)))
            } catch(e) { reject(e) }
          })
        })
        req.on('error', reject)
        req.write(body); req.end()
        setTimeout(() => reject(new Error('Google TTS 타임아웃')), 20000)
      })
      fs.writeFileSync(outputPath, Buffer.from(audioB64, 'base64'))
      if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 500) {
        console.log('[TTS] Google Cloud TTS 성공:', voice)
        return
      }
    } catch(e1) { console.warn('[TTS] Google Cloud TTS 실패:', e1.message) }
  }

  // ── 방법 2: Edge TTS toStream (폴백) ─────────────
  // Edge TTS 전용 음성 매핑 (Google Neural2 음성명은 Edge에서 사용 불가)
  const EDGE_VOICE_MAP = {
    'ko-KR-Neural2-A': 'ko-KR-SunHiNeural',
    'ko-KR-Neural2-B': 'ko-KR-InJoonNeural',
    'ko-KR-Neural2-C': 'ko-KR-SunHiNeural',
    'ko-KR-Neural2-D': 'ko-KR-InJoonNeural',
    'ko-KR-Standard-A': 'ko-KR-SunHiNeural',
    'ko-KR-Standard-B': 'ko-KR-SunHiNeural',
    'ko-KR-Standard-C': 'ko-KR-InJoonNeural',
    'ko-KR-Standard-D': 'ko-KR-InJoonNeural',
    'ko-KR-Wavenet-A':  'ko-KR-SunHiNeural',
    'ko-KR-Wavenet-B':  'ko-KR-SunHiNeural',
    'ko-KR-Wavenet-C':  'ko-KR-InJoonNeural',
    'ko-KR-Wavenet-D':  'ko-KR-InJoonNeural',
  }
  const edgeVoice = EDGE_VOICE_MAP[voice] || (voice.endsWith('Neural') && voice.startsWith('ko-KR-') ? voice : 'ko-KR-SunHiNeural')
  try {
    const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts')
    const tts = new MsEdgeTTS()
    await tts.setMetadata(edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(outputPath)
      const readable = tts.toStream(text)
      out.on('finish', resolve); out.on('error', reject)
      readable.on('error', reject); readable.pipe(out)
      setTimeout(() => reject(new Error('타임아웃')), 25000)
    })
    if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 500) { console.log('[TTS] Edge TTS 성공:', edgeVoice); return }
  } catch(e2) { console.warn('[TTS] Edge TTS toStream 실패:', e2?.message || String(e2)) }

  // ── 방법 3: Edge TTS toFile ───────────────────────
  try {
    const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts')
    const tts = new MsEdgeTTS()
    await tts.setMetadata(edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    await tts.toFile(outputPath, text)
    if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 500) { console.log('[TTS] Edge TTS toFile 성공:', edgeVoice); return }
  } catch(e3) { console.warn('[TTS] Edge TTS toFile 실패:', e3?.message || String(e3)) }

  // ── 방법 4: Windows PowerShell TTS ───────────────
  try {
    const { execSync } = require('child_process')
    const wavPath    = outputPath.replace(/\.mp3$/, '.wav')
    const wavPathEsc = wavPath.split('\\').join('\\\\')
    const textEsc    = text.replace(/'/g, "''").slice(0, 500)
    const psCmd = 'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile(\'' + wavPathEsc + '\'); $s.Speak(\'' + textEsc + '\'); $s.Dispose()'
    execSync('powershell -NoProfile -Command "' + psCmd + '"', { timeout: 30000 })
    if (fs.existsSync(wavPath) && fs.statSync(wavPath).size > 1000) {
      const ffmpeg = require('fluent-ffmpeg'), fp = require('ffmpeg-static')
      ffmpeg.setFfmpegPath(fp)
      await new Promise((res, rej) => {
        ffmpeg(wavPath).output(outputPath).audioCodec('libmp3lame').on('end', res).on('error', rej).run()
      })
      try { fs.unlinkSync(wavPath) } catch(_) {}
      if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 500) return
    }
  } catch(e4) { console.warn('[TTS] PowerShell 실패:', e4.message) }

  // ── 최후 폴백: 무음 mp3 ──────────────────────────
  console.warn('[TTS] 모든 방법 실패 → 무음 오디오 생성')
  await new Promise((res, rej) => {
    let ff, fp
    try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) } catch(e){rej(e);return}
    ff().input('anullsrc=r=44100:cl=stereo').inputOptions(['-f','lavfi'])
      .outputOptions(['-t','4','-c:a','libmp3lame','-b:a','128k']).output(outputPath)
      .on('end', res).on('error', rej).run()
  })
}

// Claude 호출
async function callClaude(apiKey, prompt, maxTokens=1000) {
  const Anthropic = require('@anthropic-ai/sdk')
  const client = new Anthropic.default({ apiKey })
  const msg = await client.messages.create({ model:'claude-sonnet-4-6', max_tokens:maxTokens, messages:[{role:'user',content:prompt}] })
  return msg.content[0].text
}

// Gemini API 공통 요청
async function callGemini(apiKey, body) {
  const https  = require('https')
  const model  = body.model || 'gemini-2.0-flash-exp'
  const endpoint = body.endpoint || 'generateContent'
  delete body.model; delete body.endpoint
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = https.request({
      hostname:'generativelanguage.googleapis.com',
      path:`/v1beta/models/${model}:${endpoint}?key=${apiKey}`,
      method:'POST', headers:{ 'Content-Type':'application/json','Content-Length':Buffer.byteLength(data) }
    }, res => {
      let str=''; res.on('data',d=>str+=d); res.on('end',()=>{ try{resolve(JSON.parse(str))}catch(e){reject(e)} })
    })
    req.on('error', reject); req.write(data); req.end()
  })
}

// Gemini 이미지 파트 추출 헬퍼
function extractImageFromGeminiResponse(res, label) {
  const parts = res?.candidates?.[0]?.content?.parts || []
  for (const part of parts) {
    if (part.inlineData?.mimeType?.startsWith('image/')) {
      const buf = Buffer.from(part.inlineData.data, 'base64')
      if (buf.length > 2000) return buf
    }
  }
  // 실패 시 응답 디버그 로그
  const errDetail = JSON.stringify({
    error:      res?.error,
    blocked:    res?.promptFeedback?.blockReason,
    finishReason: res?.candidates?.[0]?.finishReason,
    candidates: res?.candidates?.length,
    parts:      res?.candidates?.[0]?.content?.parts?.map(p => p.text ? `text:${p.text.slice(0,60)}` : (p.inlineData?.mimeType || 'unknown'))
  }).slice(0, 600)
  console.warn(`[${label}] 이미지 추출 실패:`, errDetail)
  return null
}

// Gemini 이미지 생성 가능 모델 목록 동적 탐색 (캐싱)
let _cachedImgModels = null
async function getGeminiImageModels(apiKey) {
  if (_cachedImgModels) return _cachedImgModels
  const https = require('https')
  try {
    const all = await new Promise((resolve, reject) => {
      https.get(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}&pageSize=200`, res => {
        let s = ''; res.on('data', d => s += d); res.on('end', () => { try { resolve(JSON.parse(s)) } catch(e) { reject(e) } })
      }).on('error', reject)
    })
    // "image"가 이름에 포함된 모델만 필터 (TTS/lite 등 제외)
    const imgModels = (all.models || [])
      .map(m => m.name.replace('models/', ''))
      .filter(n => n.includes('image'))
      // image-generation > image-preview 순 정렬
      .sort((a, b) => {
        const score = n => n.includes('image-generation') ? 0 : n.includes('image-preview') ? 1 : n.includes('image') ? 2 : 3
        return score(a) - score(b)
      })
    console.log('[Gemini 이미지 모델]', imgModels)
    // 탐색된 모델 우선, 구버전 폴백
    const candidates = [...imgModels, 'gemini-2.0-flash-preview-image-generation', 'gemini-2.0-flash-exp-image-generation']
    _cachedImgModels = [...new Set(candidates)]
    return _cachedImgModels
  } catch(e) {
    console.warn('[Gemini 모델 탐색 실패]', e.message)
    return ['gemini-2.5-flash-image', 'gemini-3.1-flash-image-preview', 'gemini-3-pro-image-preview', 'gemini-2.0-flash-preview-image-generation']
  }
}

// 429 재시도 딜레이 (지수 백오프)
const _nbDelay = ms => new Promise(r => setTimeout(r, ms))
// 세그먼트 간 기본 딜레이 (Gemini 무료 쿼터 보호)
const NB_INTER_DELAY = 3000   // 세그먼트 사이 3초
const NB_RETRY_DELAYS = [8000, 20000, 45000]  // 429 재시도: 8s, 20s, 45s

// Gemini 이미지 요청 공통 래퍼 (429 재시도 + 백오프 포함)
async function callGeminiWithRetry(geminiKey, body, label) {
  const MAX_RETRIES = 3
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const res = await callGemini(geminiKey, { ...body })
    if (res?.error?.code === 429) {
      const wait = NB_RETRY_DELAYS[Math.min(attempt, NB_RETRY_DELAYS.length - 1)]
      console.warn(`[${label}] 429 쿼터 초과 — ${wait/1000}초 후 재시도 (${attempt+1}/${MAX_RETRIES})`)
      if (attempt < MAX_RETRIES) { await _nbDelay(wait); continue }
      return res  // 최대 재시도 초과 → 그대로 반환
    }
    return res
  }
}

// 나노바나나: 이미지 + 프롬프트로 배경/환경 개선
async function nanoBananaEditImage(geminiKey, imageBase64, mimeType, editPrompt, destPath) {
  const fs = require('fs')
  const models = await getGeminiImageModels(geminiKey)
  for (const model of models) {
    try {
      const res = await callGeminiWithRetry(geminiKey, {
        model,
        contents: [{
          role: 'user',
          parts: [
            { inline_data: { mime_type: mimeType, data: imageBase64 } },
            { text: editPrompt }
          ]
        }],
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
      }, `NB-Edit/${model}`)
      if (res?.error?.code === 429) { console.warn(`[NB-Edit/${model}] 쿼터 한계 초과 → 다음 모델`); continue }
      if (res?.error?.code === 404) { console.warn(`[NB-Edit/${model}] 모델 없음 → 다음 모델`); continue }
      const buf = extractImageFromGeminiResponse(res, `NB-Edit/${model}`)
      if (buf) {
        fs.writeFileSync(destPath, buf)
        console.log(`[NB-Edit] ✅ 성공 (${model})`)
        await _nbDelay(NB_INTER_DELAY)  // 다음 요청 전 쿨다운
        return { ok: true, path: destPath }
      }
    } catch(e) { console.warn(`[NB-Edit/${model}] 예외:`, e.message) }
  }
  return { ok: false, error: '이미지 편집 실패 (모든 모델 + 재시도 소진)' }
}

// 나노바나나: 참고 이미지 + 프롬프트 → 새 이미지 생성 (장면 참고용)
// refImagePaths: 실제 사용하지 않고 장면 구성 참고만 하는 자료 이미지 경로들 (최대 3장)
async function nanoBananaGenerateImageWithRef(geminiKey, refImagePaths, prompt, destPath) {
  const fs = require('fs'), pathM = require('path')
  // 참고 이미지 parts 구성
  const parts = []
  for (const rp of (refImagePaths || []).slice(0, 3)) {
    try {
      if (!fs.existsSync(rp) || fs.statSync(rp).size > 4*1024*1024) continue
      const ext  = pathM.extname(rp).toLowerCase()
      const mime = ext==='.png'?'image/png':ext==='.webp'?'image/webp':'image/jpeg'
      parts.push({ inline_data: { mime_type: mime, data: fs.readFileSync(rp).toString('base64') } })
    } catch(_) {}
  }
  if (!parts.length) return nanoBananaGenerateImage(geminiKey, prompt, destPath)

  // 참고 이미지 포함 프롬프트
  parts.push({ text: `The images above are REFERENCE ONLY — do NOT reproduce them directly. Use them to understand the product, environment, and scene context. Generate a completely NEW photorealistic image: ${prompt}` })

  const models = await getGeminiImageModels(geminiKey)
  for (const model of models) {
    try {
      const res = await callGeminiWithRetry(geminiKey, {
        model,
        contents: [{ role:'user', parts }],
        generationConfig: { responseModalities: ['IMAGE','TEXT'] }
      }, `NB-GenRef/${model}`)
      if (res?.error?.code === 429) { console.warn(`[NB-GenRef/${model}] 쿼터 초과`); continue }
      if (res?.error?.code === 404) { console.warn(`[NB-GenRef/${model}] 모델 없음`); continue }
      const buf = extractImageFromGeminiResponse(res, `NB-GenRef/${model}`)
      if (buf) {
        fs.writeFileSync(destPath, buf)
        console.log(`[NB-GenRef] ✅ 성공 (${model})`)
        await _nbDelay(NB_INTER_DELAY)
        return { ok:true, path:destPath }
      }
    } catch(e) { console.warn(`[NB-GenRef/${model}] 예외:`, e.message) }
  }
  // 모두 실패 시 참고 이미지 없는 일반 생성으로 폴백
  console.warn('[NB-GenRef] 모든 모델 실패 → 일반 생성으로 폴백')
  return nanoBananaGenerateImage(geminiKey, prompt, destPath)
}

// 나노바나나: 텍스트→이미지 생성
async function nanoBananaGenerateImage(geminiKey, prompt, destPath) {
  const fs = require('fs')
  const models = await getGeminiImageModels(geminiKey)
  for (const model of models) {
    try {
      const res = await callGeminiWithRetry(geminiKey, {
        model,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
      }, `NB-Gen/${model}`)
      if (res?.error?.code === 429) { console.warn(`[NB-Gen/${model}] 쿼터 한계 초과 → 다음 모델`); continue }
      if (res?.error?.code === 404) { console.warn(`[NB-Gen/${model}] 모델 없음 → 다음 모델`); continue }
      const buf = extractImageFromGeminiResponse(res, `NB-Gen/${model}`)
      if (buf) {
        fs.writeFileSync(destPath, buf)
        console.log(`[NB-Gen] ✅ 성공 (${model})`)
        await _nbDelay(NB_INTER_DELAY)  // 다음 요청 전 쿨다운
        return { ok: true, path: destPath }
      }
    } catch(e) { console.warn(`[NB-Gen/${model}] 예외:`, e.message) }
  }
  return { ok: false, error: '이미지 생성 실패 (모든 모델 + 재시도 소진)' }
}

// Veo2: 텍스트→8초 영상
async function veo2GenerateVideo(geminiKey, prompt, destPath) {
  const https  = require('https')
  const fs     = require('fs')
  const pathM  = require('path')
  try {
    // 1. 요청
    const initBody = JSON.stringify({ instances:[{ prompt }], parameters:{ aspectRatio:'16:9', durationSeconds:8 } })
    const opName = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname:'us-central1-aiplatform.googleapis.com',
        path:'/v1/projects/google-aiplatform/locations/us-central1/publishers/google/models/veo-002:predictLongRunning',
        method:'POST', headers:{ 'Authorization':'Bearer '+geminiKey,'Content-Type':'application/json','Content-Length':Buffer.byteLength(initBody) }
      }, res => {
        let str=''; res.on('data',d=>str+=d); res.on('end',()=>{
          try { const j=JSON.parse(str); resolve(j.name||j.operationName) } catch(e){reject(e)}
        })
      })
      req.on('error',reject); req.write(initBody); req.end()
    })
    if (!opName) return { ok:false, error:'Veo2 작업 이름 없음' }

    // 2. 폴링 (최대 4분)
    for (let i=0; i<48; i++) {
      await new Promise(r=>setTimeout(r,5000))
      const status = await new Promise((resolve, reject) => {
        https.get(`https://us-central1-aiplatform.googleapis.com/v1/${opName}`, { headers:{'Authorization':'Bearer '+geminiKey} }, res => {
          let str=''; res.on('data',d=>str+=d); res.on('end',()=>{ try{resolve(JSON.parse(str))}catch(e){reject(e)} })
        }).on('error',reject)
      })
      if (status.done) {
        const videoB64 = status.response?.predictions?.[0]?.bytesBase64Encoded
        if (videoB64) {
          fs.writeFileSync(destPath, Buffer.from(videoB64,'base64'))
          return { ok:true, path:destPath }
        }
        return { ok:false, error:'Veo2 완료됐으나 영상 데이터 없음' }
      }
    }
    return { ok:false, error:'Veo2 타임아웃 (4분)' }
  } catch(e) { return { ok:false, error:e.message } }
}


// Veo: 이미지→영상 (image-to-video, Gemini predictLongRunning API)
// 사용 가능 모델: veo-3.0-fast-generate-001(빠름), veo-3.0-generate-001(고품질), veo-3.1-generate-preview(최신)
async function veo3ImageToVideo(geminiKey, imageBase64, mimeType, prompt, destPath, aspectRatio) {
  const https = require('https')
  const fs    = require('fs')
  const veoAR = aspectRatio || '16:9'  // Veo3가 지원하는 비율 그대로 전달
  // 빠른 모델 우선, 고품질 모델 폴백
  const veoModels = ['veo-3.0-fast-generate-001', 'veo-3.0-generate-001', 'veo-3.1-generate-preview', 'veo-3.1-fast-generate-preview']
  for (const veoModel of veoModels) {
    try {
      const body = JSON.stringify({
        instances: [{
          prompt: prompt || 'Smooth cinematic motion, professional advertisement quality, 8 seconds.',
          image: { bytesBase64Encoded: imageBase64, mimeType: mimeType || 'image/jpeg' }
        }],
        parameters: { aspectRatio: veoAR, sampleCount: 1, durationSeconds: 6 }
      })
      const opData = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'generativelanguage.googleapis.com',
          path: `/v1beta/models/${veoModel}:predictLongRunning?key=${geminiKey}`,
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, res => { let s=''; res.on('data',d=>s+=d); res.on('end',()=>{ try{resolve(JSON.parse(s))}catch(e){reject(e)} }) })
        req.on('error', reject); req.write(body); req.end()
      })
      if (opData.error) {
        // 429 쿼터 초과 → 다음 모델로
        if (opData.error.code === 429) { console.warn(`[Veo/${veoModel}] 쿼터 초과`); continue }
        // 404 모델 없음 → 다음 모델로
        if (opData.error.code === 404) { console.warn(`[Veo/${veoModel}] 모델 없음`); continue }
        return { ok: false, error: `[Veo/${veoModel}] ${opData.error.message}` }
      }
      const opName = opData.name
      if (!opName) return { ok: false, error: `Veo 작업 시작 실패 (${veoModel}): ` + JSON.stringify(opData).slice(0, 200) }
      console.log(`[Veo/${veoModel}] 작업 시작: ${opName}`)
      // 폴링 (5초 간격, 최대 5분)
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 5000))
        const status = await new Promise((resolve, reject) => {
          https.get(`https://generativelanguage.googleapis.com/v1beta/${opName}?key=${geminiKey}`, res => {
            let s=''; res.on('data',d=>s+=d); res.on('end',()=>{ try{resolve(JSON.parse(s))}catch(e){reject(e)} })
          }).on('error', reject)
        })
        if (status.done) {
          const samples = status.response?.generateVideoResponse?.generatedSamples
                       || status.response?.generatedSamples || []
          for (const sample of samples) {
            const b64 = sample.video?.bytesBase64Encoded || sample.inlineData?.data
            const uri = sample.video?.uri || sample.uri
            if (b64) {
              fs.writeFileSync(destPath, Buffer.from(b64, 'base64'))
              if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1000) return { ok: true, path: destPath }
            }
            if (uri && uri.startsWith('http')) {
              // Gemini Files API: API 키 추가 + 리다이렉트(302→200) 처리
              const dlUri = uri + (uri.includes('?') ? '&' : '?') + 'key=' + geminiKey
              try { await downloadFile(dlUri, destPath) } catch(_) {}
              if (fs.existsSync(destPath) && fs.statSync(destPath).size > 10000) {
                console.log(`[Veo/${veoModel}] ✅ URI 다운로드 성공 (${Math.round(fs.statSync(destPath).size/1024)}KB)`)
                return { ok: true, path: destPath }
              }
            }
          }
          return { ok: false, error: `Veo 완료 but 비디오 데이터 없음 (${veoModel}): ` + JSON.stringify(status.response).slice(0, 300) }
        }
      }
      return { ok: false, error: `Veo 타임아웃 5분 (${veoModel})` }
    } catch(e) { console.warn(`[Veo/${veoModel}] 예외:`, e.message) }
  }
  return { ok: false, error: 'Veo 전체 모델 실패' }
}

// 파일 다운로드 (리다이렉트 처리)
function downloadFile(url, destPath) {
  const https = require('https'), http = require('http'), fs = require('fs')
  return new Promise((resolve, reject) => {
    const get = url.startsWith('https') ? https.get : http.get
    get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadFile(res.headers.location, destPath).then(resolve).catch(reject)
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`))
      const file = fs.createWriteStream(destPath)
      res.pipe(file)
      file.on('finish', () => { file.close(); resolve(destPath) })
      file.on('error', reject)
    }).on('error', reject)
  })
}

// Pexels 이미지/영상 검색 + 상위 결과 URL 반환
async function searchPexels(apiKey, query, mediaType) {
  const https = require('https')
  const path  = mediaType === 'video'
    ? `/videos/search?query=${encodeURIComponent(query)}&per_page=8&orientation=landscape`
    : `/v1/search?query=${encodeURIComponent(query)}&per_page=8&orientation=landscape&size=large`
  return new Promise((resolve) => {
    https.get({ hostname:'api.pexels.com', path, headers:{ Authorization: apiKey } }, res => {
      let str = ''; res.on('data', d => str += d)
      res.on('end', () => {
        try {
          const j = JSON.parse(str)
          if (mediaType === 'video') {
            const items = (j.videos||[]).map(v => {
              const hd = v.video_files?.find(f => f.width >= 1280) || v.video_files?.[0]
              return hd ? { url:hd.link, width:v.width, height:v.height } : null
            }).filter(Boolean)
            resolve({ ok:true, results:items })
          } else {
            const items = (j.photos||[]).map(p => ({ url:p.src?.large2x||p.src?.large, width:p.width, height:p.height })).filter(i=>i.url)
            resolve({ ok:true, results:items })
          }
        } catch(e) { resolve({ ok:false, error:e.message }) }
      })
    }).on('error', e => resolve({ ok:false, error:e.message }))
  })
}

// FFmpeg 이미지 합성 — 배경(bg) 위에 오버레이(fg) 중앙 배치
function compositeImages(bgPath, fgPath, outPath, fgScale) {
  return new Promise((resolve, reject) => {
    let ff, fp
    try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
    catch(e) { reject(new Error('FFmpeg 로드')); return }
    const scale = fgScale || 0.42
    ff()
      .input(bgPath).input(fgPath)
      .complexFilter([
        `[0:v]scale=${VW}:${VH}:force_original_aspect_ratio=increase,crop=${VW}:${VH}[bg]`,
        `[1:v]scale=iw*${scale}:-1[fg]`,
        `[bg][fg]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2:format=auto`
      ])
      // 정적 JPEG 1장 출력 (vframes 1) — imgToClip에서 이미지로 올바르게 인식
      .outputOptions(['-vframes', '1', '-q:v', '2'])
      .output(outPath)
      .on('end', resolve).on('error', reject).run()
    setTimeout(() => reject(new Error('합성 타임아웃')), 60000)
  })
}

// ── 제품 보존 오버레이: Veo3 생성 영상 위에 원본 제품 이미지 덮어씌우기 ──
// Veo3가 제품 형태를 변형해도 최종 영상에서 원본 제품이 보존됨
function overlayProductOnVideo(videoPath, productPath, outPath, fgScale, vw, vh) {
  return new Promise((resolve, reject) => {
    let ff, fp
    try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
    catch(e) { reject(new Error('FFmpeg 로드')); return }
    const scale  = fgScale || 0.38
    const VW_    = vw || 1920
    const VH_    = vh || 1080
    // 제품 이미지를 영상의 모든 프레임에 중앙 오버레이
    // 제품이 PNG(투명) 이면 알파채널 그대로 합성, JPEG이면 불투명 합성
    ff()
      .input(videoPath)
      .input(productPath).inputOptions(['-loop', '1'])
      .complexFilter([
        `[1:v]scale=iw*${scale}:-1[prod]`,
        `[0:v][prod]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2:shortest=1:format=auto[out]`
      ], 'out')
      .outputOptions(['-c:v','libx264','-preset','fast','-crf','18','-c:a','copy','-pix_fmt','yuv420p'])
      .output(outPath)
      .on('end', () => { clearTimeout(t); resolve(outPath) })
      .on('error', e => { clearTimeout(t); reject(new Error('overlayProduct: '+e.message)) })
      .run()
    const t = setTimeout(() => { try{ff.kill?.('SIGKILL')}catch(_){} ; reject(new Error('overlayProduct 타임아웃')) }, 120000)
  })
}

// ── Gemini 배경 제거: 제품 이미지에서 배경 제거 → 투명 PNG ──
// nanoBananaEditImage를 활용해 제품만 남긴 PNG 생성
async function removeProductBackground(geminiKey, productPath, outPngPath) {
  const fs = require('fs')
  try {
    const ext  = require('path').extname(productPath).toLowerCase()
    const mime = ext==='.png'?'image/png':ext==='.webp'?'image/webp':'image/jpeg'
    const buf  = fs.readFileSync(productPath)
    const b64  = buf.toString('base64')
    const prompt = 'Remove the background completely. Keep only the product (water filter, shower filter device) exactly as it is — preserve every detail, color, logo, and texture of the product. Output: product on pure white background, no shadows, no reflections on background, high resolution.'
    const r = await nanoBananaEditImage(geminiKey, b64, mime, prompt, outPngPath)
    return r
  } catch(e) { return { ok:false, error:e.message } }
}

// 오디오 길이 측정 (초)
function getAudioDuration(audioPath) {
  return new Promise(resolve => {
    try {
      const ff = require('fluent-ffmpeg'), fp = require('ffmpeg-static')
      ff.setFfmpegPath(fp)
      ff.ffprobe(audioPath, (err, data) => resolve(err ? 5 : (data.format?.duration || 5)))
    } catch(_) { resolve(5) }
  })
}

// ASS 자막 파일 생성 — 2-레이어 화이트 라운딩 (Glow + Text)
function createAssSubtitle(text, duration, assPath, fontSize, vw, vh) {
  const fs = require('fs')
  const VW = vw || 1920
  const VH = vh || 1080
  const sz = fontSize || 52
  const toTs = s => {
    const h=Math.floor(s/3600), m=Math.floor((s%3600)/60), sec=Math.floor(s%60), cs=Math.floor((s%1)*100)
    return `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}.${String(cs).padStart(2,'0')}`
  }
  const endTs = toTs(Math.max((duration||5) - 0.1, 0.5))

  // 줄바꿈: 한글 특성상 18자마다 (너무 길면 가독성 저하)
  const words = (text||'').replace(/\s+/g,' ').trim()
  const lineLen = VW >= 1080 ? 22 : 16   // 세로형은 더 짧게
  const lines = []
  for (let i=0; i<words.length; i+=lineLen) lines.push(words.slice(i,i+lineLen))
  const safeText = lines.slice(0,2).join('\\N').replace(/\{/g,'\\{').replace(/}/g,'\\}')

  // MarginV: 화면 하단 8% 위치
  const marginV = Math.round(VH * 0.08)

  // ── 세련된 광고형 자막 디자인 ──
  // ASS 색상 형식: &HAABBGGRR (Alpha, Blue, Green, Red)
  // Shadow 레이어: 반투명 박스 배경 (BorderStyle 3 = opaque box)
  // Text 레이어: 흰색 볼드 + 얇은 외곽선 + 드롭섀도우
  const ass = [
    '\uFEFF[Script Info]',           // UTF-8 BOM → 한글 깨짐 방지
    'ScriptType: v4.00+',
    'Collisions: Normal',
    `PlayResX: ${VW}`,
    `PlayResY: ${VH}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    // Box 레이어: 반투명 검정 박스 배경 (BorderStyle=3, Outline=패딩)
    `Style: Box,맑은 고딕,${sz},&H00FFFFFF,&H000000FF,&H00000000,&HB4000000,0,0,0,0,100,100,1,0,3,12,0,2,60,60,${marginV},1`,
    // Text 레이어: 흰색 볼드 + 1.5px 어두운 외곽선 + 3px 소프트 섀도우
    `Style: Text,맑은 고딕,${sz},&H00FFFFFF,&H000000FF,&H00151515,&H00000000,-1,0,0,0,100,100,1,0,1,1.5,3,2,60,60,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text',
    `Dialogue: 0,0:00:00.00,${endTs},Box,,0,0,0,,${safeText}`,
    `Dialogue: 1,0:00:00.00,${endTs},Text,,0,0,0,,${safeText}`,
    ''
  ].join('\n')
  // UTF-8 BOM 포함 저장 (한글 깨짐 방지)
  try { fs.writeFileSync(assPath, ass, 'utf8') } catch(_) {}
  return assPath
}

// 클립에 ASS 자막 오버레이 (실패 시 원본 반환)
function addSubtitleToClip(inputPath, assPath, outPath) {
  return new Promise(resolve => {
    let ff, fp
    try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
    catch(_) { resolve(inputPath); return }
    // 경로 정규화: 백슬래시→슬래시, 콜론 이스케이프
    const assEsc = assPath.replace(/\\/g, '/').replace(/:/g, '\\:')
    // 한글 폰트 경로 (맑은 고딕, 나눔고딕 등 포함)
    const fontsDir = 'C\\:/Windows/Fonts'
    ff().input(inputPath)
      .outputOptions([
        '-c:v', 'libx264',
        '-preset', 'fast',        // ultrafast→fast: 압축률/화질 균형
        '-crf', '18',             // 고화질 유지
        '-c:a', 'copy',
        '-pix_fmt', 'yuv420p',
        '-vf', `subtitles='${assEsc}':fontsdir='${fontsDir}':charenc=UTF-8`
      ])
      .output(outPath)
      .on('end', () => { clearTimeout(t); resolve(outPath) })
      .on('error', (e) => { clearTimeout(t); console.warn('[자막 렌더링 오류]', e.message); resolve(inputPath) })
      .run()
    const t = setTimeout(() => { resolve(inputPath) }, 120000)
  })
}


// ══════════════════════════════════════════════════════════════
//  영상 제작 메인 파이프라인
//  - DALL-E 완전 제거
//  - 자산 인덱스 기반 Claude 샷 리스트
//  - 나노바나나 > Veo2 > 로컬 자산 순서
// ══════════════════════════════════════════════════════════════
// 영상 규격별 해상도
const RATIO_DIMS = { '16:9':[1920,1080], '9:16':[1080,1920], '4:5':[1080,1350], '1:1':[1080,1080] }

ipcMain.handle('video:produce', async (_, params) => {
  const { elevenKey, scriptData, assetIndex, voiceId, outputDir, subtitleEnabled, subtitleSize, bgmPath, bgmVolume, aspectRatio, referenceShowerImage } = params
  const [VW, VH] = RATIO_DIMS[aspectRatio] || RATIO_DIMS['16:9']
  const subFontSize = subtitleSize || 44
  const os    = require('os')
  const fs    = require('fs')
  const pathM = require('path')
  const tmpDir= pathM.join(os.tmpdir(), 'ytap-' + Date.now())
  fs.mkdirSync(tmpDir, { recursive:true })

  const claudeKey = await store.get('claude.apiKey')
  const geminiKey = await store.get('gemini.apiKey')

  function prog(pct, msg, step) {
    if (mainWindow) mainWindow.webContents.send('video:progress', { pct, msg, step })
  }

  function verifyFile(p) {
    if (!p) return false
    try { return fs.statSync(p).size > 2000 } catch(_) { return false }
  }

  // 이미지 → 영상 클립 (안정적 scale+crop)
  function imgToClip(imgPath, audioPath, outPath) {
    return new Promise((resolve, reject) => {
      let ff, fp
      try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
      catch(e) { reject(new Error('FFmpeg 로드 실패')); return }
      const cmd = ff()
      if (imgPath && verifyFile(imgPath)) {
        cmd.input(imgPath).inputOptions(['-loop','1','-framerate','25'])
        cmd.input(audioPath).outputOptions([
          '-c:v libx264','-preset ultrafast','-tune stillimage',
          '-c:a aac','-b:a 128k','-pix_fmt yuv420p',
          `-vf`,`scale=${VW}:${VH}:force_original_aspect_ratio=increase,crop=${VW}:${VH}`,
          '-shortest','-avoid_negative_ts make_zero','-r','25'
        ])
      } else {
        // 검정화면 방지용 더미 이미지
        cmd.input(`color=c=black:s=${VW}x${VH}:r=25`).inputOptions(['-f','lavfi'])
        cmd.input(audioPath).outputOptions([
          '-c:v libx264','-preset ultrafast','-c:a aac','-b:a 128k','-pix_fmt yuv420p','-shortest','-r','25'
        ])
      }
      cmd.output(outPath)
        .on('end', () => { clearTimeout(t); resolve(outPath) })
        .on('error', e => { clearTimeout(t); reject(new Error('FFmpeg: '+e.message)) })
        .run()
      const t = setTimeout(() => { try{cmd.kill('SIGKILL')}catch(_){} ; reject(new Error('FFmpeg 타임아웃 120s')) }, 120000)
    })
  }

  // 영상 + 오디오 합성
  function videoWithAudio(videoPath, audioPath, outPath) {
    return new Promise((resolve, reject) => {
      let ff, fp
      try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
      catch(e) { reject(new Error('FFmpeg 로드')); return }
      ff()
        .input(videoPath).input(audioPath)
        .outputOptions([
          '-c:v libx264','-preset ultrafast','-c:a aac','-b:a 128k','-pix_fmt yuv420p',
          `-vf`,`scale=${VW}:${VH}:force_original_aspect_ratio=decrease,pad=${VW}:${VH}:(ow-iw)/2:(oh-ih)/2:color=black`,
          '-map','0:v:0','-map','1:a:0','-shortest','-avoid_negative_ts make_zero'
        ])
        .output(outPath)
        .on('end', () => { clearTimeout(t); resolve(outPath) })
        .on('error', e => { clearTimeout(t); reject(new Error('videoAudio: '+e.message)) })
        .run()
      const t = setTimeout(() => { reject(new Error('videoAudio 타임아웃')) }, 150000)
    })
  }

  try {
    const segments = scriptData.segments || []
    if (!segments.length) throw new Error('스크립트 세그먼트가 없습니다')

    const allAssets   = assetIndex?.assets || []
    const imgAssets   = allAssets.filter(a => a.category==='image' && verifyFile(a.path))
    const vidAssets   = allAssets.filter(a => a.category==='video' && verifyFile(a.path))
    const productShots= imgAssets.filter(a => a.isProductShot).sort((a,b)=>(b.quality||5)-(a.quality||5))

    // 설치/수전 관련 자산 자동 감지 (태그·설명·assetType 기준)
    const installAssets = allAssets.filter(a =>
      a.tags?.some(t => ['설치','installation','수전','shower','showerhead'].includes((t||'').toLowerCase())) ||
      a.description?.match(/설치|수전|샤워기|showerhead/i) ||
      a.assetType === 'diagram'
    ).slice(0, 5)

    prog(3, '🧠 Claude 샷 리스트 생성 중...', 'plan')

    // 스크립트에 명시된 primaryAsset 매핑
    const scriptAssetMap = {}
    for (const seg of segments) {
      if (seg.primaryAsset) {
        const found = allAssets.find(a => a.name === seg.primaryAsset || a.path.endsWith(seg.primaryAsset))
        if (found && verifyFile(found.path)) scriptAssetMap[seg.order || segments.indexOf(seg)] = found
      }
    }

    // 기본 shotList — 나레이션 내용 시각화 최우선
    // nbPrompt가 없으면 나레이션 텍스트를 기반으로 자동 생성
    const bgColorGrade = assetIndex?.brandGuide?.colorGrade || 'Cool Blue & Clean White'
    let shotList = segments.map((s,i) => {
      const localAsset  = scriptAssetMap[s.order||i] || null
      const hasLocal    = localAsset && verifyFile(localAsset.path)
      const isHook      = i === 0
      // nbPrompt 없으면 나레이션 텍스트로 임시 영문 프롬프트 생성 (브랜드 색감 포함)
      const autoPrompt  = isHook
        ? `[Subject] ${s.text} [Action] Dynamic opening scene capturing immediate attention. [Environment] Striking product environment with ${bgColorGrade} color tone, bold lighting, premium aesthetic. [Cinematography] Wide dramatic angle transitioning to close-up, fast-cut energy, eye-catching composition, photorealistic 4K cinematic advertisement quality.`
        : `[Subject/Action] ${s.text} [Environment] Clean environment with ${bgColorGrade} color tone, professional lighting. [Cinematography] Smooth cinematic push-in, shallow depth of field, photorealistic advertisement quality.`
      return {
        segIndex:  i,
        // primaryAsset 지정된 경우만 로컬 자산 사용, 그 외 null
        assetPath: hasLocal ? localAsset.path : null,
        // 항상 nb_veo3로 나레이션 내용 시각화, primaryAsset 있을 때만 use_as_is
        action:    hasLocal ? 'use_as_is' : 'nb_veo3',
        nbPrompt:  s.nbPrompt || autoPrompt,
        veoPrompt: s.veoPrompt || (isHook ? 'Dynamic opening shot with fast dramatic movement, bold composition, camera sweeps in with energy.' : 'Slow cinematic push-in, smooth motion, professional documentary style.'),
        reason:    hasLocal ? '스크립트 지정 자산 사용' : '나레이션 내용 AI 시각화'
      }
    })

    if (claudeKey && allAssets.length > 0) {
      try {
        // 고품질 자산 상위 50개로 인덱스 요약
        const topAssets = [
          ...productShots.slice(0,25),
          ...vidAssets.slice(0,10),
          ...imgAssets.filter(a=>!a.isProductShot && (a.quality||5)>=7).slice(0,10),
          ...allAssets.filter(a=>a.category==='document').slice(0,5)
        ]

        const indexSummary = topAssets.map((a,idx) => {
          const dur = a.duration ? ` | 길이:${a.duration.toFixed(1)}s` : ''
          const scenesInfo = a.scenes?.length
            ? ` | 장면:[${a.scenes.map(sc=>`${sc.start}s~${sc.end}s:${sc.tag}(Q${sc.quality||6})`).join(',')}]`
            : ''
          const cropInfo = a.cropRegions?.length
            ? ` | 크롭영역(${a.cropRegions.length}개):[${a.cropRegions.map(cr=>`${cr.label}(tag:${cr.tag||'misc'})`).join(',')}]`
            : ''
          return `[${idx}] "${a.path}" | ${a.assetType} | "${a.description?.slice(0,70)}" | 제품샷:${a.isProductShot?'Y':'N'} | 품질:${a.quality||5} | 해상도:${a.imgWidth||'?'}×${a.imgHeight||'?'} | 각도:${a.shootingAngle||'?'} | 배경:${a.backgroundQuality||'?'}${dur}${scenesInfo}${cropInfo} | NB프롬프트:"${a.suggestedNbPrompt?.slice(0,60)||''}"`
        }).join('\n')

        // ── Brand Guide 컨텍스트 주입 ────────────────────────────
        const bg = assetIndex?.brandGuide
        const brandCtx = bg ? `
=== 브랜드 가이드 (Brand_Asset_Guide) ===
제품명: ${bg.productName || ''}
브랜드 컬러: ${bg.brandColors || ''}
제품 질감/소재: ${bg.productTexture || ''}
핵심 기능: ${bg.keyFeatures || ''}
브랜드 톤: ${bg.brandTone || ''}
비주얼 스타일: ${bg.visualStyle || ''}
색감 그레이딩: ${bg.colorGrade || 'Cool Blue & Clean White'}
재사용 컷 타입: ${bg.reusableCutTypes || ''}
훅 컨셉: ${bg.hookConcept || ''}
→ 모든 nbPrompt에 위 색감 그레이딩 톤을 반드시 반영하라.
→ composite/nb_veo3 장면 배경에 브랜드 컬러가 드러나도록 묘사하라.` : `
=== 브랜드 컨텍스트 ===
색감 그레이딩: Cool Blue & Clean White — 깨끗하고 신뢰감 있는 톤
→ 모든 nbPrompt에 이 색감 방향을 반드시 반영하라.`

        const shotPrompt = `당신은 10년 경력 광고 영상 감독 겸 AI 프롬프트 전문가입니다.
핵심 원칙: 나레이션 한 문장 = 화면 한 장면. 시청자가 나레이션을 듣는 순간 화면이 그 내용을 100% 시각적으로 표현해야 합니다.
${brandCtx}

영상 제목: "${scriptData.title || ''}"

=== 스크립트 세그먼트 ===
${segments.map((s,i)=>`[${i}]${i===0?' ★HOOK★':''} 나레이션: "${s.text}"
    지정자산: ${s.primaryAsset||'없음'}`).join('\n')}

=== 보유 자산 인덱스 ===
${indexSummary || '(자산 없음)'}
${installAssets.length > 0 ? `\n=== 설치/수전 관련 자산 (자동 감지) ===\n${installAssets.map(a=>`"${a.path}" | ${a.description?.slice(0,80)}`).join('\n')}\n→ 설치 순서 장면의 composite에서 referenceAssets에 반드시 포함할 것` : ''}
${referenceShowerImage ? `\n=== 사용자 제공 수전 참고 이미지 (최우선 참고) ===\n경로: "${referenceShowerImage}"\n→ 모든 설치 관련 composite 세그먼트의 referenceAssets에 반드시 포함. 이 수전 형태 기준으로 설치 배경 생성` : ''}
${(() => {
  const croppable = topAssets.filter(a => a.cropRegions?.length > 0)
  if (!croppable.length) return ''
  const lines = croppable.map(a =>
    `"${a.path}" → [${a.cropRegions.map(cr => `${cr.label}(tag:${cr.tag})`).join(', ')}]`
  ).join('\n')
  return `\n=== 크롭 가능 자산 (crop_edit 2순위 적극 활용) ===
${lines}
→ 나레이션 키워드와 tag가 매칭되면 반드시 crop_edit 사용!
→ 예: 나레이션 "성능 비교" + tag:comparison_table → crop_edit`
})()}

=== 액션 선택 기준 (우선순위 순서 — 위가 최우선) ===

★★★ 최우선: 보유 자산 재활용 (API 비용 절감 + 빠른 처리) ★★★

[clip_video] — 1순위. 보유 영상이 나레이션 장면을 포함할 때
[crop_edit] — 2순위. 이미지의 cropRegion tag가 나레이션 키워드와 매칭될 때
  - tag 매칭 예:
    → 나레이션 "성능 비교" → tag: comparison_table
    → 나레이션 "인증"/"안전" → tag: certification
    → 나레이션 "제품" → tag: product_body
    → 나레이션 "설치"/"연결" → tag: installation_detail
    → 나레이션 "내부 구조" → tag: filter_inside

★★ 중간: 보유 자산 + AI 편집 ★★
[composite] — 3순위. 제품이 화면에 등장
[nanobanana_edit] — 4순위. 배경만 교체

★ AI 생성 ★
[nb_veo3] — 5순위. AI 이미지 생성 → Veo3
[websearch] — 6순위. Pexels 스톡

[use_as_is] — text_graphic/diagram 한정

=== composite 배경 생성 규칙 ===
- nbPrompt 작성 규칙 (매우 중요):
  → 배경/환경/사람만 묘사. 제품·기기·필터·장치는 절대 언급 금지
  → 나쁜 예: "A water filter being installed on a shower head" (제품 언급 → 금지)
  → 좋은 예: "Person's hands reaching toward a shiny chrome shower valve, clean modern bathroom with white tiles, warm soft lighting, cinematic close-up"
  → 제품은 코드가 자동으로 합성하므로 nbPrompt에서 제품 묘사 불필요
- referenceAssets: 자산 인덱스에서 해당 장면과 관련된 이미지 경로들 (설치 사진, 라이프스타일 등)
  → 실제로 사용하지 않고 AI 배경 생성의 참고자료로만 활용
- searchQuery(websearch): 나레이션 핵심 키워드 영문 5~7 단어로 구체적으로 (예: "woman checking child skin rash concern")
- mediaType: 동작 장면은 "video", 정적 장면은 "photo"

=== 도구/준비물 장면 처리 규칙 ===
나레이션에 준비물·도구가 언급될 때 → 반드시 composite. nbPrompt 예시:
- 도구 불필요 (공구 없이, 손으로만, 도구 필요없음 등):
  "A cheerful Korean person in casual clothes standing in bright bathroom, dramatically spreading both hands wide open with exaggerated comic expression meaning 'absolutely nothing needed!', eyebrows raised high, big smile, surprised and delighted posture. [Environment] Clean modern bathroom, white tiles, soft warm lighting. Comic advertisement style, no tools or products visible anywhere."
- 도구 있음 (예: 렌치, 드라이버, 스패너):
  "A cheerful Korean person dramatically holding up a [도구명 영문] with exaggerated excited comic expression, pointing at it enthusiastically, wide eyes, funny pose. [Environment] Clean bathroom background, bright lighting. Comic advertisement style, no other products visible."

=== 설치 순서 수전 일관성 규칙 ===
설치 단계 장면 (수전 돌리기·끼우기·분리·연결·조이기) → 반드시 composite:
- nbPrompt: 사람 손 + 수전 환경만 묘사. 수전 형태는 referenceAssets 이미지와 동일하게 유지
  예: "Close-up of a person's hands reaching toward a chrome round shower valve, rotating counterclockwise, clean white bathroom tiles, soft lighting"
- referenceAssets: 위 "설치/수전 관련 자산"과 "사용자 제공 수전 참고 이미지" 경로 모두 포함
- 전 설치 세그먼트에서 동일한 수전 형태(색상/모양) 유지 → nbPrompt에 수전 묘사 일관되게

[use_as_is] — 텍스트/인포그래픽/다이어그램에만 허용 (assetType: text_graphic, diagram 한정)
- 설치방법 도표, 스펙 비교표, 인증서 등 정보를 그대로 보여줄 때만
- 실제 사람이 나오는 장면, 라이프스타일 사진, 설치 사진 = 절대 use_as_is 금지
- 제품 단독 사진도 use_as_is 금지 → composite으로 처리

[clip_video] — 보유 자산 중 영상이 나레이션 장면을 포함할 때
- startSec/endSec: 인덱스의 장면(scenes) 정보를 참고하여 정확한 구간 지정
- sceneTag: scenes 배열의 tag와 일치하는 값으로 자동 매칭 (startSec 없을 때 사용)
- 예: 인덱스에 "5s~13s:installation" 장면이 있으면 startSec:5, endSec:13 또는 sceneTag:"installation"

[crop_edit] — 이미지의 특정 영역(cropRegion)만 잘라서 나노바나나 편집
- 이미지 인덱스에 cropRegions가 있고, 특정 영역이 나레이션과 매칭될 때
- cropLabel: 사용할 cropRegion의 label (인덱스의 크롭:[...] 목록에서 선택)
- 예: 이미지 전체보다 "성능 비교표" 또는 "제품 전체" 영역만 활용할 때

[nanobanana_edit] — 보유 자산이 장면과 일치하나 배경만 교체 필요할 때

=== nbPrompt 필수 4요소 구조 (nb_veo3, nanobanana_gen, composite 모두 적용) ===
나레이션에서 다음 4요소를 추출해 영문 프롬프트에 모두 포함하라:

① [Subject] 주인공/피사체: 누가·무엇이 (성별/나이/직업, 제품명·모델명 구체적으로)
② [Action] 핵심 동작: Veo3가 구현할 역동적 움직임 (동사 중심, 매우 구체적)
③ [Environment] 배경/환경: Nano Banana가 생성할 트렌디하고 감각적인 배경
   → 브랜드 색감(${bg?.colorGrade || 'Cool Blue & Clean White'}) 반드시 적용
④ [Cinematography] 카메라 워킹: 유튜브 트렌드에 맞는 앵글·움직임
   - 일반 장면: slow zoom-in, dolly shot, close-up, medium shot
   - HOOK(세그먼트 0): 극적인 오프닝 — dynamic angle, fast cut energy, eye-catching composition

→ 영문 100~140 words, 추상적 표현 금지, 나레이션 내용 그대로 장면화
→ [세그먼트 0 HOOK]: 첫 3초를 가장 화려하고 강렬하게. 시선을 즉시 사로잡는 구도와 조명. 브랜드 색감 최대 강조.

나레이션 → nbPrompt 변환 예시:
나레이션: "이사 후 아이 피부가 빨개져서 엄마가 걱정스럽게 바라봅니다"
→ nbPrompt: "[Subject] A worried Korean mother in her early 30s beside her 3-year-old child. [Action] Mother kneeling, gently examining child's arm showing visible red patches and inflamed skin, eyebrows furrowed with deep anxiety. [Environment] Newly moved apartment interior, cardboard moving boxes in background, warm but somber indoor lighting with subtle cool blue tone from window light. [Cinematography] Close-up on the child's reddened arm with mother's hands touching gently, camera slowly pulls back to reveal mother's concerned face, photorealistic cinematic advertising style, shallow depth of field, 4K quality."
→ veoPrompt: "Worried mother kneeling to examine her child's red irritated skin in apartment with moving boxes, camera slowly pushes in on child's arm showing redness, mother's concerned expression fills frame, cinematic depth of field."

나레이션: "잔류염소가 피부 장벽을 무너뜨립니다"
→ nbPrompt: "[Subject] Microscopic cross-section of human skin layers under attack from chlorine particles. [Action] Pale green chlorine molecules descend and penetrate the epidermis barrier, skin cracks and deteriorates on impact. [Environment] Clinical scientific visualization space with clean white background and cool blue tones, cellular damage visible at microscopic level, split-screen: healthy skin on left vs. deteriorating skin on right. [Cinematography] Macro zoom, 8K medical visualization quality, high contrast cool-blue lighting, scientific documentary aesthetic."
→ veoPrompt: "Macro zoom into skin surface as chlorine particles descend and penetrate, skin barrier cracks in slow motion, camera pulls back to show full skin cross-section deteriorating, clinical documentary style."

=== 절대 금지 ===
- 나레이션 내용과 다른 장면 생성 (나레이션이 "아이 피부 발적"인데 성인 피부 사진 사용 등)
- nbPrompt에 브랜드 색감 톤(${bg?.colorGrade || 'Cool Blue & Clean White'})을 빠뜨리는 것
- 나레이션이 특정 주인공을 묘사하는데 무관한 배경 이미지 사용
- 나레이션 내용을 표현하지 못하는 자산 강제 배정
- use_as_is를 라이프스타일/설치/제품 사진에 사용하는 것 (text_graphic·diagram 외 모든 사진 금지)
- 제품이 등장하는 장면에서 composite를 쓰지 않는 것
- referenceAssets를 assetPath와 혼동하는 것 (referenceAssets는 AI 생성 참고자료, assetPath는 직접 사용 자산)

JSON만 출력 (코드블록 없이):
{"shotList":[{"segIndex":0,"assetPath":"경로또는null","action":"composite|nb_veo3|websearch|use_as_is|clip_video|crop_edit|nanobanana_edit|nanobanana_gen","nbPrompt":"[Subject]...[Action]...[Environment]...[Cinematography]... 영문 100~140 words","veoPrompt":"장면 핵심 액션 + 카메라 동작 영문 40~60 words","searchQuery":"websearch용 영문 5~7 단어 구체적 검색어","mediaType":"photo|video","startSec":0,"endSec":6,"sceneTag":"clip_video 자동 매칭용 tag","cropLabel":"crop_edit 사용 시 cropRegion label","referenceAssets":["composite/nb_veo3 장면 생성 시 참고할 자산 경로들 (설치사진,관련이미지 등, 없으면 빈배열)"],"reason":"나레이션 내용 기준 선택 이유 한국어 1문장"}]}`

        // Claude Vision 호출 — 제품 이미지 첨부 (실제 제품을 보고 더 정확한 프롬프트 생성)
        const Anthropic = require('@anthropic-ai/sdk')
        const shotClient = new Anthropic.default({ apiKey: claudeKey })
        const shotContent = []
        // 제품샷 top 3 + 고품질 자산 top 2 이미지 첨부 (4MB 미만만)
        const visionRefImgs = [
          ...productShots.slice(0, 3),
          ...imgAssets.filter(a => !a.isProductShot && (a.quality||5) >= 7).slice(0, 2)
        ]
        for (const img of visionRefImgs) {
          try {
            if (!img.path || img.size > 4*1024*1024) continue
            const buf  = fs.readFileSync(img.path)
            const mime = img.ext==='.png'?'image/png':img.ext==='.webp'?'image/webp':'image/jpeg'
            shotContent.push({ type:'image', source:{ type:'base64', media_type:mime, data:buf.toString('base64') } })
            shotContent.push({ type:'text', text:`[보유자산: ${img.name} | ${img.assetType} | 제품샷:${img.isProductShot?'Y':'N'} | 품질:${img.quality||5}]` })
          } catch(_) {}
        }
        shotContent.push({ type:'text', text: shotPrompt })

        const shotMsg = await shotClient.messages.create({ model:'claude-sonnet-4-6', max_tokens:8000, messages:[{ role:'user', content: shotContent }] })
        const res   = shotMsg.content[0].text
        const clean = res.replace(/```json|```/g,'').trim()
        let parsed
        try { parsed = JSON.parse(clean) }
        catch(_) {
          const lastBracket = clean.lastIndexOf(']}')
          if (lastBracket > 0) try { parsed = JSON.parse(clean.slice(0,lastBracket+2)) } catch(_) {}
        }
        if (parsed?.shotList?.length) {
          shotList = parsed.shotList.map((shot, fi) => {
            const seg  = segments[fi] || {}
            const base = shotList[fi] || {}
            // Claude가 결정한 action을 우선 신뢰
            // 단, use_as_is인데 assetPath가 유효하지 않으면 nb_veo3로 강제 전환
            const claudeAction   = shot.action || base.action || 'nb_veo3'
            const validAssetPath = shot.assetPath && verifyFile(shot.assetPath) ? shot.assetPath : null
            const needsAsset     = ['use_as_is','clip_video','crop_edit','nanobanana_edit'].includes(claudeAction)
            const finalAction    = (needsAsset && !validAssetPath) ? 'nb_veo3' : claudeAction
            // nbPrompt: Claude가 생성한 것 우선, 없으면 스크립트 원본, 없으면 기본
            const finalNbPrompt  = shot.nbPrompt?.trim()  || seg.nbPrompt  || base.nbPrompt  || `Photorealistic cinematic scene: ${seg.text || ''}. Professional advertisement quality.`
            const finalVeoPrompt = shot.veoPrompt?.trim() || seg.veoPrompt || base.veoPrompt || 'Slow cinematic push-in, smooth natural motion.'
            return {
              ...base,
              ...shot,
              action:    finalAction,
              nbPrompt:  finalNbPrompt,
              veoPrompt: finalVeoPrompt,
              assetPath: validAssetPath
            }
          })
          console.log('샷 리스트:\n' + shotList.map(s=>`  [${s.segIndex}] ${s.action} | ${s.reason}`).join('\n'))
        }
      } catch(planErr) { console.warn('샷 리스트 실패:', planErr.message) }
    }

    // ── 설치 관련 세그먼트에 수전 참고 이미지 자동 주입 ──────────
    const installKeywords = ['설치','수전','돌리','끼우','연결','분리','조이','탈거','장착','공구','도구','준비']
    const showerRefPaths = [
      referenceShowerImage,
      ...installAssets.map(a => a.path)
    ].filter(p => p && verifyFile(p))

    if (showerRefPaths.length) {
      shotList = shotList.map(shot => {
        const seg = segments[shot.segIndex] || {}
        const isInstall = installKeywords.some(k => (seg.text||'').includes(k))
        if (isInstall && (shot.action === 'composite' || shot.action === 'nb_veo3')) {
          const existing = (shot.referenceAssets||[]).filter(p => p && verifyFile(p))
          return { ...shot, referenceAssets: [...new Set([...showerRefPaths, ...existing])] }
        }
        return shot
      })
      console.log('[ShowerRef] 설치 세그먼트에 수전 참고 이미지 자동 주입:', showerRefPaths.length + '개')
    }

    // ── 제품 누끼 사전 추출 (1회 캐싱 → 전 세그먼트 동일 누끼 재사용) ──
    let cachedProductNukki = null
    if (productShots[0] && geminiKey) {
      prog(8, '🧹 제품 누끼 추출 중 (1회 캐싱)...', 'plan')
      try {
        const nukkiPath = pathM.join(tmpDir, 'product_nukki_cached.jpg')
        const r = await removeProductBackground(geminiKey, productShots[0].path, nukkiPath)
        if (r.ok && verifyFile(nukkiPath)) {
          cachedProductNukki = nukkiPath
          console.log('[Nukki] ✅ 누끼 사전 추출 완료 → 전 세그먼트 재사용')
        }
      } catch(e) { console.warn('[Nukki] 추출 실패:', e.message) }
    }

    // ── 세그먼트별 제작 ────────────────────────────────────
    const segVideoPaths = []

    for (let i = 0; i < segments.length; i++) {
      const seg  = segments[i]
      const shot = shotList[i] || {}
      const pct  = 10 + Math.round((i / segments.length) * 78)

      // TTS
      prog(pct, `🎙 TTS (${i+1}/${segments.length}): ${seg.text.slice(0,30)}...`, 'tts')
      const audioPath = pathM.join(tmpDir, `aud_${i}.mp3`)
      let ttsOk = false
      try { await generateTTS(elevenKey, seg.text, voiceId, audioPath); ttsOk=verifyFile(audioPath) }
      catch(te) { console.warn(`TTS ${i+1} 실패:`, te.message) }
      if (!ttsOk) {
        try {
          await new Promise((res,rej)=>{
            let ff,fp; try{ff=require('fluent-ffmpeg');fp=require('ffmpeg-static');ff.setFfmpegPath(fp)}catch(e){rej(e);return}
            ff().input('anullsrc=r=44100:cl=stereo').inputOptions(['-f','lavfi'])
              .outputOptions(['-t','4','-c:a','aac','-b:a','128k']).output(audioPath)
              .on('end',res).on('error',rej).run()
          })
        } catch(_) {}
      }

      const segPath = pathM.join(tmpDir, `seg_${i}.mp4`)
      let produced = false

      // 전략 P1: clip_video (자산 폴더 영상 클립 트리밍) — 최우선
      if (!produced && shot.action==='clip_video' && verifyFile(shot.assetPath)) {
        prog(pct, `✂️ 영상 클립 (${i+1}/${segments.length}) — ${pathM.basename(shot.assetPath)}`, 'video')
        try {
          // sceneTag 자동 매칭 (startSec 없을 때 scenes 배열에서 검색)
          let startSec = parseFloat(shot.startSec) || 0
          let endSec   = parseFloat(shot.endSec)   || 0
          if (!shot.startSec && shot.sceneTag) {
            const srcAsset = allAssets.find(a => a.path === shot.assetPath)
            const matched  = srcAsset?.scenes?.find(sc =>
              sc.tag === shot.sceneTag || sc.scene?.includes(shot.sceneTag)
            )
            if (matched) {
              startSec = matched.start
              endSec   = matched.end
              console.log(`[clip_video] sceneTag "${shot.sceneTag}" 매칭: ${startSec}s~${endSec}s`)
            }
          }
          if (!endSec) endSec = startSec + 6
          const duration = Math.max(0.5, endSec - startSec)
          const clippedPath = pathM.join(tmpDir, `clip_${i}.mp4`)
          await new Promise((res, rej) => {
            let ff, fp
            try { ff = require('fluent-ffmpeg'); fp = require('ffmpeg-static'); ff.setFfmpegPath(fp) }
            catch(e) { rej(e); return }
            ff(shot.assetPath)
              .seekInput(startSec)
              .duration(duration)
              .outputOptions(['-c:v', 'libx264', '-preset', 'fast', '-crf', '23',
                              '-vf', `scale=${VW}:${VH}:force_original_aspect_ratio=increase,crop=${VW}:${VH}`,
                              '-an'])
              .output(clippedPath)
              .on('end', res).on('error', rej).run()
          })
          if (verifyFile(clippedPath)) {
            await videoWithAudio(clippedPath, audioPath, segPath)
            if (verifyFile(segPath)) { produced=true; console.log(`✅ clip_video P1 (${i+1}) ${startSec}s~${endSec}s`) }
          }
        } catch(e) { console.warn(`clip_video P1 (${i+1}) 예외:`, e.message) }
      }

      // 전략 P2: crop_edit (이미지 크롭 → 나노바나나 편집 → Veo3) — 2순위
      if (!produced && shot.action==='crop_edit' && geminiKey && verifyFile(shot.assetPath) && shot.cropLabel) {
        prog(pct, `✂️ 스마트 크롭 (${i+1}/${segments.length}) — ${shot.cropLabel}`, 'img_gen')
        try {
          const srcAsset = allAssets.find(a => a.path === shot.assetPath)
          const region   = srcAsset?.cropRegions?.find(r => r.label === shot.cropLabel || r.tag === shot.cropLabel)
          if (region) {
            const cropOut = pathM.join(tmpDir, `crop_${i}.jpg`)
            await cropImage(shot.assetPath, cropOut, region.x, region.y, region.width, region.height)
            if (verifyFile(cropOut)) {
              let workImg = cropOut
              if (shot.nbPrompt) {
                const nbOut = pathM.join(tmpDir, `cropnb_${i}.jpg`)
                const nbR = await nanoBananaEditImage(geminiKey, fs.readFileSync(cropOut).toString('base64'), 'image/jpeg', shot.nbPrompt, nbOut)
                if (nbR.ok && verifyFile(nbOut)) workImg = nbOut
              }
              // Veo3 변환 시도
              const veoOut = pathM.join(tmpDir, `veo3crop_${i}.mp4`)
              const veoR = await veo3ImageToVideo(geminiKey, fs.readFileSync(workImg).toString('base64'), 'image/jpeg', shot.veoPrompt || 'Smooth cinematic motion.', veoOut, aspectRatio)
              if (veoR.ok && verifyFile(veoOut)) {
                await videoWithAudio(veoOut, audioPath, segPath)
                if (verifyFile(segPath)) { produced=true; console.log(`✅ crop_edit→Veo3 P2 (${i+1})`) }
              }
              if (!produced) {
                await imgToClip(workImg, audioPath, segPath)
                if (verifyFile(segPath)) { produced=true; console.log(`✅ crop_edit P2 (${i+1})`) }
              }
            }
          } else {
            console.warn(`crop_edit P2 (${i+1}): cropRegion "${shot.cropLabel}" 없음 → 전체 이미지 사용`)
          }
        } catch(e) { console.warn(`crop_edit P2 (${i+1}) 예외:`, e.message) }
      }

      // 전략 1: Veo2 (텍스트→비디오)
      if (!produced && shot.action==='veo2' && geminiKey && shot.veoPrompt) {
        prog(pct, `🎬 Veo2 생성 (${i+1}/${segments.length}) — ${shot.reason}`, 'video')
        try {
          const veoPath = pathM.join(tmpDir, `veo_${i}.mp4`)
          const r = await veo2GenerateVideo(geminiKey, shot.veoPrompt, veoPath)
          if (r.ok && verifyFile(veoPath)) {
            await videoWithAudio(veoPath, audioPath, segPath)
            if (verifyFile(segPath)) { produced=true; console.log(`✅ Veo2 (${i+1})`) }
          } else console.warn(`Veo2 (${i+1}) 실패:`, r.error)
        } catch(e) { console.warn(`Veo2 (${i+1}) 예외:`, e.message) }
      }

      // 전략 1.5: nb_veo3 (나노바나나 이미지 생성 → Veo3 image-to-video)
      if (!produced && shot.action==='nb_veo3' && geminiKey && shot.nbPrompt) {
        prog(pct, `🍌 나노바나나 이미지 생성 (${i+1}/${segments.length}) — ${shot.reason}`, 'img_gen')
        try {
          const nbOut = pathM.join(tmpDir, `nbveo3_${i}.jpg`)
          const nb3RefPaths = (shot.referenceAssets || []).filter(p => p && verifyFile(p))
          const nbR = nb3RefPaths.length > 0
            ? await nanoBananaGenerateImageWithRef(geminiKey, nb3RefPaths, shot.nbPrompt, nbOut)
            : await nanoBananaGenerateImage(geminiKey, shot.nbPrompt, nbOut)
          if (nbR.ok && verifyFile(nbOut)) {
            prog(pct, `🎬 Veo3 변환 (${i+1}/${segments.length}) — 이미지→비디오`, 'veo3')
            const veoOut = pathM.join(tmpDir, `veo3_${i}.mp4`)
            const ext    = '.jpg', mime = 'image/jpeg'
            const veoR   = await veo3ImageToVideo(geminiKey, fs.readFileSync(nbOut).toString('base64'), mime, shot.veoPrompt || 'Animate this image smoothly with cinematic motion.', veoOut, aspectRatio)
            if (veoR.ok && verifyFile(veoOut)) {
              await videoWithAudio(veoOut, audioPath, segPath)
              if (verifyFile(segPath)) { produced=true; console.log(`✅ NB→Veo3 (${i+1})`) }
            } else {
              const isChildFilter = veoR.error?.includes('photorealistic children')
              if (isChildFilter) {
                // Veo3 아이 이미지 정책 거부 → Pexels 웹검색으로 자동 전환
                console.warn(`Veo3 (${i+1}) 아이 콘텐츠 필터 → Pexels 웹검색 전환`)
                const pexelsKey = store.get('pexels.apiKey')
                const fallbackQuery = shot.searchQuery || (seg.text.slice(0,20) + ' baby child')
                if (pexelsKey) {
                  try {
                    const pxR2 = await searchPexels(pexelsKey, fallbackQuery, 'photo')
                    const pxUrl2 = pxR2.results?.[0]?.url
                    if (pxUrl2) {
                      const pxOut = pathM.join(tmpDir, `pexfb_${i}.jpg`)
                      await downloadFile(pxUrl2, pxOut)
                      if (verifyFile(pxOut)) {
                        await imgToClip(pxOut, audioPath, segPath)
                        if (verifyFile(segPath)) { produced=true; console.log(`✅ NB→Pexels폴백 (${i+1})`) }
                      }
                    }
                  } catch(_) {}
                }
              }
              if (!produced) {
                console.warn(`Veo3 (${i+1}) 실패: ${veoR.error} → 나노바나나 이미지로 폴백`)
                await imgToClip(nbOut, audioPath, segPath)
                if (verifyFile(segPath)) { produced=true; console.log(`✅ NB→Veo3폴백→정지 (${i+1})`) }
              }
            }
          } else console.warn(`NB→Veo3 이미지 생성 (${i+1}) 실패:`, nbR.error)
        } catch(e) { console.warn(`nb_veo3 (${i+1}) 예외:`, e.message) }
      }

      // 전략 2: 나노바나나 이미지 편집
      if (!produced && shot.action==='nanobanana_edit' && geminiKey && shot.assetPath && shot.nbPrompt) {
        prog(pct, `🍌 나노바나나 편집 (${i+1}/${segments.length}) — ${shot.reason}`, 'img_gen')
        try {
          const ext  = pathM.extname(shot.assetPath).toLowerCase()
          const mime = ext==='.png'?'image/png':ext==='.webp'?'image/webp':'image/jpeg'
          const nbOut= pathM.join(tmpDir, `nbedit_${i}.jpg`)
          const r    = await nanoBananaEditImage(geminiKey, fs.readFileSync(shot.assetPath).toString('base64'), mime, shot.nbPrompt, nbOut)
          if (r.ok && verifyFile(nbOut)) {
            // 편집된 이미지를 Veo3로 변환 시도
            if (geminiKey) {
              prog(pct, `🎬 Veo3 변환 (${i+1}/${segments.length}) — 편집 이미지→비디오`, 'veo3')
              const veoOut = pathM.join(tmpDir, `veo3edit_${i}.mp4`)
              const veoR   = await veo3ImageToVideo(geminiKey, fs.readFileSync(nbOut).toString('base64'), 'image/jpeg', shot.veoPrompt || 'Animate this product image smoothly.', veoOut, aspectRatio)
              if (veoR.ok && verifyFile(veoOut)) {
                await videoWithAudio(veoOut, audioPath, segPath)
                if (verifyFile(segPath)) { produced=true; console.log(`✅ NB Edit→Veo3 (${i+1})`) }
              }
            }
            if (!produced) {
              await imgToClip(nbOut, audioPath, segPath)
              if (verifyFile(segPath)) { produced=true; console.log(`✅ NanoBanana Edit (${i+1})`) }
            }
          } else {
            console.warn(`NB Edit (${i+1}) 실패:`, r.error, '→ 로컬 자산으로 폴백')
            if (verifyFile(shot.assetPath)) {
              await imgToClip(shot.assetPath, audioPath, segPath)
              if (verifyFile(segPath)) { produced=true; console.log(`✅ NB폴백→로컬 (${i+1})`) }
            }
          }
        } catch(e) { console.warn(`NB Edit (${i+1}) 예외:`, e.message) }
      }

      // 전략 3: 나노바나나 이미지 생성
      if (!produced && shot.action==='nanobanana_gen' && geminiKey && shot.nbPrompt) {
        prog(pct, `🍌 나노바나나 생성 (${i+1}/${segments.length}) — ${shot.reason}`, 'img_gen')
        try {
          const nbOut= pathM.join(tmpDir, `nbgen_${i}.jpg`)
          const r    = await nanoBananaGenerateImage(geminiKey, shot.nbPrompt, nbOut)
          if (r.ok && verifyFile(nbOut)) {
            // 생성된 이미지를 Veo3로 변환 시도
            if (geminiKey) {
              prog(pct, `🎬 Veo3 변환 (${i+1}/${segments.length}) — 생성 이미지→비디오`, 'veo3')
              const veoOut = pathM.join(tmpDir, `veo3gen_${i}.mp4`)
              const veoR   = await veo3ImageToVideo(geminiKey, fs.readFileSync(nbOut).toString('base64'), 'image/jpeg', shot.veoPrompt || 'Animate this image with smooth natural motion.', veoOut, aspectRatio)
              if (veoR.ok && verifyFile(veoOut)) {
                await videoWithAudio(veoOut, audioPath, segPath)
                if (verifyFile(segPath)) { produced=true; console.log(`✅ NB Gen→Veo3 (${i+1})`) }
              }
            }
            if (!produced) {
              await imgToClip(nbOut, audioPath, segPath)
              if (verifyFile(segPath)) { produced=true; console.log(`✅ NanoBanana Gen (${i+1})`) }
            }
          } else console.warn(`NB Gen (${i+1}) 실패:`, r.error)
        } catch(e) { console.warn(`NB Gen (${i+1}) 예외:`, e.message) }
      }

      // 전략 3.5: websearch (Pexels 스톡 이미지/영상 다운로드)
      if (!produced && shot.action==='websearch' && shot.searchQuery) {
        const pexelsKey = store.get('pexels.apiKey')
        if (pexelsKey) {
          prog(pct, `🔍 웹 검색 (${i+1}/${segments.length}) — ${shot.searchQuery}`, 'img_gen')
          try {
            const pxR = await searchPexels(pexelsKey, shot.searchQuery, shot.mediaType || 'photo')
            // 결과가 여러 개면 랜덤 선택 (항상 첫 번째가 아닌 다양한 결과 활용)
            const pxResults = pxR.results || []
            const pxPick = pxResults.length > 1
              ? pxResults[Math.floor(Math.random() * Math.min(pxResults.length, 3))]
              : pxResults[0]
            const pxUrl = pxPick?.url
            if (pxR.ok && pxUrl) {
              const ext  = shot.mediaType === 'video' ? 'mp4' : 'jpg'
              const dlOut = pathM.join(tmpDir, `pexels_${i}.${ext}`)
              await downloadFile(pxUrl, dlOut)
              if (verifyFile(dlOut)) {
                if (shot.mediaType === 'video') {
                  await videoWithAudio(dlOut, audioPath, segPath)
                } else {
                  // 이미지: Gemini 있으면 Veo3로 애니메이션 시도
                  let srcImg = dlOut
                  const ps = productShots[0]
                  if (ps) {
                    const compOut = pathM.join(tmpDir, `pexcomp_${i}.jpg`)
                    try { await compositeImages(dlOut, ps.path, compOut, 0.38); if (verifyFile(compOut)) srcImg = compOut }
                    catch(_) {}
                  }
                  if (geminiKey) {
                    prog(pct, `🎬 Pexels→Veo3 변환 (${i+1}/${segments.length})`, 'veo3')
                    const veoOut = pathM.join(tmpDir, `veo3pex_${i}.mp4`)
                    try {
                      const veoR = await veo3ImageToVideo(geminiKey, fs.readFileSync(srcImg).toString('base64'), 'image/jpeg', shot.veoPrompt || 'Smooth cinematic motion, natural and realistic.', veoOut, aspectRatio)
                      if (veoR.ok && verifyFile(veoOut)) {
                        await videoWithAudio(veoOut, audioPath, segPath)
                        if (verifyFile(segPath)) { produced=true; console.log(`✅ Pexels→Veo3 (${i+1})`) }
                      }
                    } catch(_) {}
                  }
                  if (!produced) {
                    await imgToClip(srcImg, audioPath, segPath)
                    if (verifyFile(segPath)) { produced=true; console.log(`✅ Pexels 이미지 (${i+1})`) }
                  }
                }
                if (verifyFile(segPath) && !produced) { produced=true; console.log(`✅ Pexels (${i+1})`) }
              }
            } else console.warn(`Pexels (${i+1}) 검색 실패:`, pxR.error)
          } catch(e) { console.warn(`Pexels (${i+1}) 예외:`, e.message) }
        } else {
          console.warn(`Pexels API 키 없음 — websearch 건너뜀 (${i+1})`)
        }
      }

      // 전략 3.7: composite (나노바나나 배경 + 로컬 제품샷 합성 → Veo3 → 제품 오버레이)
      if (!produced && shot.action==='composite' && geminiKey && shot.nbPrompt) {
        prog(pct, `🧩 합성 (${i+1}/${segments.length}) — ${shot.reason}`, 'img_gen')
        try {
          const bgOut  = pathM.join(tmpDir, `compbg_${i}.jpg`)
          // 브랜드 색감 보장 + 제품 생성 완전 금지 (코드 레벨 강제 주입)
          // → Gemini가 배경에 임의의 제품/기기를 그려넣는 것을 방지
          const NO_PRODUCT_SUFFIX = ' CRITICAL: Do NOT draw, include, or show any product, device, filter, appliance, equipment, gadget, or branded item anywhere in this image. Show ONLY the background environment, setting, and/or person. The actual product will be composited on top separately.'
          const compNbPromptBase = shot.nbPrompt.includes(bgColorGrade)
            ? shot.nbPrompt
            : shot.nbPrompt + ` Color grade: ${bgColorGrade}. Premium studio background, clean and elegant.`
          const compNbPrompt = compNbPromptBase + NO_PRODUCT_SUFFIX
          // referenceAssets가 있으면 참고 이미지 기반 생성, 없으면 일반 생성
          const compRefPaths = (shot.referenceAssets || []).filter(p => p && verifyFile(p))
          const bgR = compRefPaths.length > 0
            ? await nanoBananaGenerateImageWithRef(geminiKey, compRefPaths, compNbPrompt, bgOut)
            : await nanoBananaGenerateImage(geminiKey, compNbPrompt, bgOut)
          if (bgR.ok && verifyFile(bgOut)) {
            const ps = productShots[0]
            let sourceImg  = bgOut
            // 캐싱된 누끼 우선 사용 → 전 세그먼트 동일 제품 일관성 보장
            let productImg = cachedProductNukki || ps?.path || null

            if (ps && !cachedProductNukki) {
              // ── STEP A: 누끼 미캐싱 시 즉석 추출 ──
              const cleanProdPath = pathM.join(tmpDir, `prodclean_${i}.jpg`)
              try {
                prog(pct, `🧹 제품 배경 제거 (${i+1}/${segments.length})`, 'img_gen')
                const bgRemR = await removeProductBackground(geminiKey, ps.path, cleanProdPath)
                if (bgRemR.ok && verifyFile(cleanProdPath)) {
                  productImg = cleanProdPath
                  console.log(`[Composite] 배경 제거 성공 (${i+1})`)
                }
              } catch(_) {}
            } else if (cachedProductNukki) {
              console.log(`[Composite] 캐싱 누끼 재사용 (${i+1})`)
            }

            // ── STEP B: 배경 위에 제품 합성 (캐싱/즉석 추출 공통) ──
            if (productImg) {
              const compOut = pathM.join(tmpDir, `composed_${i}.jpg`)
              try {
                await compositeImages(bgOut, productImg, compOut, 0.40)
                if (verifyFile(compOut)) sourceImg = compOut
              } catch(_) {}
            }

            // ── STEP C: Veo3 애니메이션 — 제품 변형 방지 프롬프트 ──
            const productPreservation = 'CRITICAL: Maintain the exact design, shape, logo, color and texture of the central product (water filter / shower filter device) without ANY alteration or morphing. Movement must occur ONLY in the surrounding environment (water flow, background bokeh, steam, ambient light). The product must remain perfectly static and identical to the reference image throughout the entire video.'
            const compVeoPrompt = (shot.veoPrompt || 'Smooth cinematic product showcase with elegant water motion.') + ' ' + productPreservation
            const veoOut = pathM.join(tmpDir, `veo3comp_${i}.mp4`)
            const veoR   = await veo3ImageToVideo(geminiKey, fs.readFileSync(sourceImg).toString('base64'), 'image/jpeg', compVeoPrompt, veoOut, aspectRatio)

            if (veoR.ok && verifyFile(veoOut)) {
              // ── STEP D: 하이브리드 오버레이 — Veo3 결과 위에 원본 제품 재합성 ──
              // Veo3가 제품을 변형했더라도 원본 제품 이미지를 최종 덮어씌워 보존
              let finalVeoPath = veoOut
              if (productImg && verifyFile(productImg)) {
                const overlayOut = pathM.join(tmpDir, `veo3overlay_${i}.mp4`)
                try {
                  await overlayProductOnVideo(veoOut, productImg, overlayOut, 0.38, VW, VH)
                  if (verifyFile(overlayOut)) {
                    finalVeoPath = overlayOut
                    console.log(`[Composite] 제품 오버레이 적용 (${i+1})`)
                  }
                } catch(overlayErr) { console.warn(`[Composite] 오버레이 실패 (${i+1}):`, overlayErr.message) }
              }

              await videoWithAudio(finalVeoPath, audioPath, segPath)
              if (verifyFile(segPath)) { produced=true; console.log(`✅ Composite→Veo3+Overlay (${i+1})`) }
            }

            if (!produced) {
              await imgToClip(sourceImg, audioPath, segPath)
              if (verifyFile(segPath)) { produced=true; console.log(`✅ Composite 이미지 (${i+1})`) }
            }
          } else console.warn(`Composite BG 생성 (${i+1}) 실패:`, bgR.error)
        } catch(e) { console.warn(`Composite (${i+1}) 예외:`, e.message) }
      }

      // (crop_edit은 P2로 이동됨)
      // (clip_video는 P1로 이동됨)

      // 전략 4: 로컬 자산 그대로
      if (!produced && verifyFile(shot.assetPath)) {
        prog(pct, `🖼 로컬 자산 (${i+1}/${segments.length}): ${pathM.basename(shot.assetPath)}`, 'video')
        try {
          await imgToClip(shot.assetPath, audioPath, segPath)
          if (verifyFile(segPath)) { produced=true; console.log(`✅ 로컬 (${i+1})`) }
        } catch(e) { console.warn(`로컬 (${i+1}) 실패:`, e.message) }
      }

      // 최후 폴백: 제품샷 1위 또는 무음 검정
      if (!produced) {
        const fallback = productShots[0] || imgAssets[0]
        const errMsg = `세그 ${i+1}: AI 생성 실패 (action=${shot.action}) → 폴백 사용`
        seg._aiError = errMsg
        prog(pct, `⚠️ AI 생성 실패 — 폴백 사용 (${i+1}/${segments.length}): ${shot.action}`, 'video')
        console.error(errMsg)
        try {
          await imgToClip(fallback?.path || null, audioPath, segPath)
          if (verifyFile(segPath)) { produced=true; console.warn(`⚠️ 폴백 (${i+1})`) }
        } catch(fe) { console.error(`세그먼트 ${i+1} 완전 실패:`, fe.message); seg._lastError = fe.message }
      }

      // ── 자막 오버레이 ────────────────────────────────────
      if (produced && verifyFile(segPath)) {
        if (subtitleEnabled !== false) {
          try {
            prog(pct, `💬 자막 합성 (${i+1}/${segments.length})`, 'subtitle')
            const audioDur  = await getAudioDuration(audioPath)
            const subText   = seg.caption || seg.text.slice(0, 55)
            const assPath   = pathM.join(tmpDir, `sub_${i}.ass`)
            const subOutPath= pathM.join(tmpDir, `subSeg_${i}.mp4`)
            createAssSubtitle(subText, audioDur, assPath, subFontSize, VW, VH)
            const finalPath = await addSubtitleToClip(segPath, assPath, subOutPath)
            segVideoPaths.push(verifyFile(finalPath) ? finalPath : segPath)
            console.log(`✅ 자막 (${i+1})`)
          } catch(se) {
            console.warn(`자막 (${i+1}) 실패:`, se.message)
            segVideoPaths.push(segPath)
          }
        } else {
          segVideoPaths.push(segPath)
        }
      }
    }

    if (!segVideoPaths.length) {
      const errDetails = segments.map((s,i) => `세그먼트${i+1}: ${s._lastError||'알 수 없는 오류'}`).join(' | ')
      throw new Error('생성된 클립이 없습니다. 상세: ' + errDetails)
    }

    prog(93, '🔗 영상 합치는 중...', 'concat')

    const safeTitle = (scriptData.title||'영상').replace(/[\\/:*?"<>|]/g,'').replace(/\s+/g,'_').slice(0,40)
    const timestamp = new Date().toISOString().slice(0,10).replace(/-/g,'')
    const finalPath = pathM.join(outputDir, `${safeTitle}_${timestamp}.mp4`)

    if (segVideoPaths.length===1) {
      fs.copyFileSync(segVideoPaths[0], finalPath)
    } else {
      const listPath = pathM.join(tmpDir,'concat.txt')
      fs.writeFileSync(listPath, segVideoPaths.map(p=>"file '"+p.replace(/\\/g,'/')+"'").join('\n'), 'utf8')
      await new Promise((resolve, reject) => {
        let ff, fp
        try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
        catch(e) { reject(new Error('FFmpeg 로드')); return }
        ff().input(listPath).inputOptions(['-f concat','-safe 0']).outputOptions(['-c copy']).output(finalPath)
          .on('end', resolve).on('error', e=>reject(new Error('합치기: '+e.message))).run()
      })
    }

    // ── BGM 믹싱 ────────────────────────────────────────────────
    if (bgmPath && fs.existsSync(bgmPath)) {
      prog(96, '🎵 BGM 믹싱 중...', 'concat')
      try {
        const vol = Math.max(0.01, Math.min(1, bgmVolume || 0.12))
        const bgmMixPath = pathM.join(tmpDir, 'final_bgm.mp4')
        await new Promise((resolve, reject) => {
          let ff, fp
          try { ff=require('fluent-ffmpeg'); fp=require('ffmpeg-static'); ff.setFfmpegPath(fp) }
          catch(e) { reject(new Error('FFmpeg 로드')); return }
          ff()
            .input(finalPath)
            .input(bgmPath)
            .outputOptions([
              '-c:v copy',
              '-filter_complex', `[0:a]volume=1[a1];[1:a]volume=${vol},aloop=loop=-1:size=2e+09[a2];[a1][a2]amix=inputs=2:duration=first:dropout_transition=3[aout]`,
              '-map', '0:v',
              '-map', '[aout]',
              '-c:a', 'aac', '-b:a', '128k',
              '-shortest'
            ])
            .output(bgmMixPath)
            .on('end', resolve)
            .on('error', e => reject(new Error('BGM 믹싱: ' + e.message)))
            .run()
        })
        if (fs.existsSync(bgmMixPath) && fs.statSync(bgmMixPath).size > 2000) {
          fs.copyFileSync(bgmMixPath, finalPath)
          console.log('[BGM] 믹싱 완료')
        }
      } catch(bgmErr) { console.warn('[BGM] 믹싱 실패(원본 유지):', bgmErr.message) }
    }

    const aiErrors = segments.filter(s=>s._aiError).map(s=>s._aiError)
    if (aiErrors.length) console.warn('[AI 오류 요약]', aiErrors)
    prog(100, aiErrors.length ? `⚠️ 완료 (AI 오류 ${aiErrors.length}건 — 폴백 사용됨)` : '✅ 영상 제작 완료!', 'done')
    try { fs.rmSync(tmpDir,{recursive:true,force:true}) } catch(_) {}
    return { ok:true, path:finalPath, segCount:segVideoPaths.length, aiErrors, shotSummary: shotList.map(s=>({seg:s.segIndex,action:s.action,reason:s.reason})) }

  } catch(e) {
    try { fs.rmSync(tmpDir,{recursive:true,force:true}) } catch(_) {}
    return { ok:false, error:e.message }
  }
})


// ── 기타 핸들러 ───────────────────────────────────────────
ipcMain.handle('shell:showFile', (_, filePath) => {
  shell.showItemInFolder(filePath)
  return true
})

// ── 웹 이미지 검색 (Pexels) ───────────────────────────────
ipcMain.handle('websearch:image', async (_, { query, mediaType }) => {
  try {
    const pexelsKey = store.get('pexels.apiKey')
    if (!pexelsKey) return { ok:false, error:'Pexels API Key 없음 — 설정에서 입력하세요' }
    return await searchPexels(pexelsKey, query, mediaType || 'photo')
  } catch(e) { return { ok:false, error:e.message } }
})

// ── YouTube 업로드 ─────────────────────────────────────────
ipcMain.handle('youtube:upload', async (_, { tokens, videoPath, title, description, tags, privacyStatus, categoryId }) => {
  try {
    const { google } = require('googleapis')
    const fs = require('fs')
    const auth = await getValidAuth(tokens)
    const youtube = google.youtube({ version: 'v3', auth })
    const res = await youtube.videos.insert({
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title:       (title || '제목 없음').slice(0, 100),
          description: description || '',
          tags:        tags || [],
          categoryId:  categoryId || '22'
        },
        status: { privacyStatus: privacyStatus || 'private' }
      },
      media: { body: fs.createReadStream(videoPath) }
    })
    const videoId = res.data.id
    return { ok:true, videoId, url:`https://www.youtube.com/watch?v=${videoId}` }
  } catch(e) {
    return { ok:false, error:e.message }
  }
})

// ── 채널 분석 이력 ────────────────────────────────────────
ipcMain.handle('analysis:save', (_, { suffix, channelData, videosData, reportData }) => {
  const key = 'analysis.history.' + suffix
  const history = store.get(key) || []
  history.unshift({ id:Date.now().toString(), channelData, videosData, reportData, savedAt:new Date().toISOString() })
  store.set(key, history.slice(0,30))
  store.set('analysis.'+suffix, { channelData, videosData, reportData, savedAt:new Date().toISOString() })
  return true
})
ipcMain.handle('analysis:load', (_, suffix) => store.get('analysis.'+suffix) || null)
ipcMain.handle('analysis:history', (_, suffix) => store.get('analysis.history.'+suffix) || [])
ipcMain.handle('analysis:deleteHistory', (_, { suffix, id }) => {
  const key = 'analysis.history.' + suffix
  store.set(key, (store.get(key)||[]).filter(h=>h.id!==id))
  return true
})

// ── 프로젝트 CRUD ─────────────────────────────────────────
ipcMain.handle('projects:save', (_, idea) => {
  const projects = store.get('projects') || []
  const project = { id:randomUUID(), ...idea, status:'saved', savedAt:new Date().toISOString(), producedAt:null, uploadedAt:null, outputPath:null }
  projects.unshift(project)
  store.set('projects', projects)
  return project
})
ipcMain.handle('projects:list', () => store.get('projects') || [])
ipcMain.handle('projects:update', (_, { id, fields }) => {
  const projects = store.get('projects') || []
  const idx = projects.findIndex(p=>p.id===id)
  if (idx===-1) return false
  projects[idx] = { ...projects[idx], ...fields }
  store.set('projects', projects)
  return projects[idx]
})
ipcMain.handle('projects:delete', (_, id) => {
  store.set('projects', (store.get('projects')||[]).filter(p=>p.id!==id))
  return true
})

