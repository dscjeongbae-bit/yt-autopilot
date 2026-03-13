'use strict'
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron')
const path = require('path')
const fs   = require('fs')
const { exec } = require('child_process')

// ── 모듈 로드 (개발 중 없어도 크래시 방지) ────────────────────────
function safeRequire(modulePath) {
  try { return require(modulePath) } catch(e) {
    console.warn(`[main] 모듈 로드 실패: ${modulePath} — ${e.message}`)
    return null
  }
}

const configManager     = safeRequire('./modules/config-manager')
const assetAnalyzer     = safeRequire('./modules/asset-analyzer')
const assetMatcher      = safeRequire('./modules/asset-matcher')
const scriptGenerator   = safeRequire('./modules/script-generator')
const cutoutExtractor   = safeRequire('./modules/cutout-extractor')
const characterGenerator= safeRequire('./modules/character-generator')
const ttsGenerator      = safeRequire('./modules/tts-generator')
const keyframeGenerator = safeRequire('./modules/keyframe-generator')
const videoGenerator    = safeRequire('./modules/video-generator')
const videoAssembler    = safeRequire('./modules/video-assembler')
const bgmMixer          = safeRequire('./modules/bgm-mixer')
const youtubeUploader   = safeRequire('./modules/youtube-uploader')
const taskManager       = safeRequire('./modules/task-manager')

// ── 출력 폴더 초기화 ─────────────────────────────────────────────
const OUTPUT_DIR = path.join(__dirname, 'output')
const TEMP_DIR   = path.join(__dirname, 'temp')
fs.mkdirSync(OUTPUT_DIR, { recursive: true })
fs.mkdirSync(TEMP_DIR,   { recursive: true })

// ── 메인 윈도우 ───────────────────────────────────────────────────
let mainWindow = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#1a1a2e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  mainWindow.loadFile('index.html')
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => { mainWindow = null })
}

app.whenReady().then(createWindow)
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (!mainWindow) createWindow() })

// ── 헬퍼 ─────────────────────────────────────────────────────────
function send(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data)
  }
}
function progress(data) { send('progress:update', data) }
function log(level, message) { send('log:message', { level, message, timestamp: Date.now() }) }
function emitError(message, detail) { send('error:occurred', { message, detail, timestamp: Date.now() }) }

// ── IPC: 설정 ────────────────────────────────────────────────────
ipcMain.handle('config:get', async () => {
  if (!configManager) return {}
  return configManager.getAll()
})
ipcMain.handle('config:set', async (_, key, value) => {
  if (!configManager) return
  configManager.set(key, value)
})
ipcMain.handle('config:reset', async () => {
  if (!configManager) return
  configManager.reset()
})

// ── IPC: 자료 관리 ───────────────────────────────────────────────
ipcMain.handle('asset:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] })
  return result.canceled ? null : result.filePaths[0]
})

ipcMain.handle('asset:analyze', async (_, folderPath) => {
  if (!assetAnalyzer) throw new Error('asset-analyzer 모듈 없음')
  log('info', `자료폴더 분석 시작: ${folderPath}`)
  return await assetAnalyzer.analyze(folderPath, evt => progress(evt))
})

ipcMain.handle('asset:match', async (_, topic, indexPath) => {
  if (!assetMatcher) throw new Error('asset-matcher 모듈 없음')
  return await assetMatcher.match(topic, indexPath)
})

// ── IPC: 스크립트 생성 ───────────────────────────────────────────
ipcMain.handle('script:generate', async (_, params) => {
  if (!scriptGenerator) throw new Error('script-generator 모듈 없음')
  log('info', '스크립트 생성 시작...')
  return await scriptGenerator.generate(params, entry => send('log:message', entry))
})

// ── IPC: 파일 다이얼로그 ─────────────────────────────────────────
ipcMain.handle('dialog:selectFile', async (_, filters = []) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters.length > 0 ? filters : [{ name: '모든 파일', extensions: ['*'] }]
  })
  return result.canceled ? null : result.filePaths[0]
})

// ── IPC: 제작 파이프라인 ─────────────────────────────────────────
ipcMain.handle('production:start', async (_, script, assets, options = {}) => {
  if (!taskManager) throw new Error('task-manager 모듈 없음')
  taskManager.start('production')

  const geminiKey = configManager?.get('gemini.apiKey') || ''
  const videoType = options.videoType || 'shorts'

  try {
    // STEP 4: 병렬 사전 준비
    progress({ step: 'prep', status: 'processing', message: '사전 준비 시작 (병렬)...', progress: 0 })
    log('info', 'STEP 4: 사전 준비 시작')

    // 4-1. 누끼 추출 대상
    const cutoutAssets = (assets || []).filter(a => a.usage === 'cutout' && a.filePath)
    const cutoutPaths  = cutoutAssets.map(a => a.filePath)

    // 4-2. 레퍼런스 이미지들
    const references = { cutouts: {}, characters: [], environments: [] }

    const [cutoutResult, charResult, envResult, ttsResult] = await Promise.all([
      // 누끼 추출
      cutoutPaths.length > 0 && cutoutExtractor
        ? cutoutExtractor.extract(cutoutPaths, evt => progress(evt)).then(r => {
            r.results.forEach(res => {
              const name = path.basename(res.input)
              // 누끼 성공이든 실패(원본 폴백)든 항상 등록
              references.cutouts[name] = res.output || res.input
            })
            return r
          })
        : Promise.resolve({ results: [] }),

      // 캐릭터 레퍼런스
      script.characterDesign && characterGenerator && geminiKey
        ? characterGenerator.generateCharacter(script.characterDesign, geminiKey, evt => progress(evt)).then(r => {
            references.characters = r.images || []
            return r
          })
        : Promise.resolve({ images: [] }),

      // 환경 레퍼런스
      script.environmentDesign && characterGenerator && geminiKey
        ? characterGenerator.generateEnvironment(script.environmentDesign, geminiKey, evt => progress(evt)).then(r => {
            references.environments = r.images || []
            return r
          })
        : Promise.resolve({ images: [] }),

      // TTS
      ttsGenerator
        ? ttsGenerator.generate(script.segments, evt => progress(evt))
        : Promise.resolve({ results: [] })
    ])

    if (taskManager.isCancelled()) throw new Error('사용자가 취소했습니다')

    progress({ step: 'prep', status: 'done', message: '사전 준비 완료', progress: 30 })
    log('info', 'STEP 4 완료')

    // STEP 5: 장면별 키프레임 + 영상 생성
    progress({ step: 'scene', status: 'processing', message: '장면 생성 시작...', progress: 30 })
    log('info', 'STEP 5: 장면 생성 시작')

    const ttsResults  = ttsResult.results || []
    const clipResults = []

    // 로컬 이미지 풀 구성 (Gemini 실패 시 폴백용)
    const IMG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])
    const localImagePool = [
      ...Object.values(references.cutouts),
      ...(assets || []).map(a => a.filePath).filter(Boolean)
    ].filter(p => p && fs.existsSync(p) && IMG_EXTS.has(path.extname(p).toLowerCase()))
    const uniqueLocalImages = [...new Set(localImagePool)]

    // 최대 3개 동시 처리
    const CONCURRENCY = 3
    const segments = script.segments || []

    for (let i = 0; i < segments.length; i += CONCURRENCY) {
      if (taskManager.isCancelled()) throw new Error('사용자가 취소했습니다')

      const batch = segments.slice(i, i + CONCURRENCY)
      const batchResults = await Promise.all(batch.map(async (seg, batchIdx) => {
        const tts = ttsResults.find(t => t.segmentId === seg.id)
        const audioDuration = tts?.duration || (seg.endTime - seg.startTime) || 5

        // 키프레임 생성
        let keyframePath = null
        if (keyframeGenerator && geminiKey) {
          try {
            const kfResult = await keyframeGenerator.generate(seg, references, geminiKey, evt => progress(evt))
            keyframePath = kfResult.imagePath
          } catch(e) {
            log('warn', `키프레임 생성 실패 (${seg.id}): ${e.message}`)
          }
        }

        // 키프레임 없으면 → 로컬 자료 이미지 사용
        if (!keyframePath || !fs.existsSync(keyframePath)) {
          // 1순위: segment.scene.product.source와 일치하는 파일
          const productSrc = seg.scene?.product?.source
          if (productSrc && references.cutouts[productSrc] && fs.existsSync(references.cutouts[productSrc])) {
            keyframePath = references.cutouts[productSrc]
            log('info', `로컬 제품 이미지 사용: ${seg.id} → ${productSrc}`)
          } else if (uniqueLocalImages.length > 0) {
            // 2순위: 풀에서 순환 선택
            keyframePath = uniqueLocalImages[(i + batchIdx) % uniqueLocalImages.length]
            log('info', `로컬 이미지 폴백: ${seg.id} → ${path.basename(keyframePath)}`)
          }
        }

        // 영상 생성
        if (keyframePath && fs.existsSync(keyframePath) && videoGenerator) {
          try {
            const clipResult = await videoGenerator.generateClip(seg, keyframePath, audioDuration, evt => progress(evt))
            return { ...clipResult, segmentId: seg.id }
          } catch(e) {
            log('warn', `영상 생성 실패 (${seg.id}): ${e.message}`)
          }
        }

        // 최종 폴백: 단색 플레이스홀더
        try {
          const placeholderPath = path.join(TEMP_DIR, 'video_clips', `${seg.id}.mp4`)
          fs.mkdirSync(path.dirname(placeholderPath), { recursive: true })
          await generatePlaceholderClip(audioDuration, placeholderPath)
          log('info', `플레이스홀더 클립 생성: ${seg.id}`)
          return { segmentId: seg.id, clipPath: placeholderPath, method: 'placeholder' }
        } catch(pe) {
          log('warn', `플레이스홀더 생성 실패 (${seg.id}): ${pe.message}`)
          return { segmentId: seg.id, clipPath: null }
        }
      }))

      clipResults.push(...batchResults)
      const overallPct = 30 + Math.round(((i + batch.length) / segments.length) * 50)
      progress({ step: 'scene', status: 'processing', message: `장면 생성 중... (${i + batch.length}/${segments.length})`, progress: overallPct })
    }

    if (taskManager.isCancelled()) throw new Error('사용자가 취소했습니다')

    progress({ step: 'scene', status: 'done', message: '장면 생성 완료', progress: 80 })
    log('info', 'STEP 5 완료')

    // STEP 6: 최종 편집
    progress({ step: 'assemble', status: 'processing', message: '최종 편집 시작...', progress: 80 })
    log('info', 'STEP 6: 최종 편집 시작')

    if (!videoAssembler) throw new Error('video-assembler 모듈 없음')

    // BGM 선택
    const dominantMood = getDominantMood(script.segments)
    const bgmPath = options.bgmPath || (bgmMixer ? await bgmMixer.selectBgm(dominantMood, null) : null)

    const outputPath = path.join(OUTPUT_DIR, `${sanitizeFilename(script.title || 'output')}_${Date.now()}.mp4`)

    const assembleResult = await videoAssembler.assemble(
      script,
      clipResults,
      ttsResults,
      bgmPath,
      {
        subtitleEnabled:  options.subtitleEnabled !== false,
        subtitleSize:     options.subtitleSize || 42,
        bgmVolume:        options.bgmVolume != null ? options.bgmVolume : 0.3,
        targetDuration:   options.duration || null,
        outputPath,
        videoType
      },
      evt => progress(evt)
    )

    progress({ step: 'done', status: 'done', message: '영상 제작 완료!', progress: 100 })
    log('info', `STEP 6 완료: ${assembleResult.outputPath}`)

    taskManager.reset()
    return { success: true, outputPath: assembleResult.outputPath }

  } catch(e) {
    log('error', `제작 실패: ${e.message}`)
    emitError(e.message, e.stack)
    taskManager.reset()
    throw e
  }
})

ipcMain.handle('production:cancel', async () => {
  if (taskManager) taskManager.cancel()
  log('warn', '제작이 취소되었습니다.')
})

// ── IPC: YouTube ─────────────────────────────────────────────────
// 'A'/'B' → 'channelA'/'channelB' 매핑
function resolveChannelKey(key) {
  if (key === 'A') return 'channelA'
  if (key === 'B') return 'channelB'
  return key // 이미 'channelA'/'channelB'/'waterwel' 등
}

ipcMain.handle('youtube:auth', async (_, channelKey) => {
  if (!youtubeUploader) throw new Error('youtube-uploader 모듈 없음')
  const key = resolveChannelKey(channelKey)
  log('info', `YouTube 인증: ${key}`)
  await youtubeUploader.authenticate(key)
  return { success: true }
})

ipcMain.handle('youtube:upload', async (_, videoPath, metadata, channelKey) => {
  if (!youtubeUploader) throw new Error('youtube-uploader 모듈 없음')
  const key = resolveChannelKey(channelKey)
  log('info', `YouTube 업로드 시작: ${metadata.title}`)
  const result = await youtubeUploader.upload(videoPath, metadata, key, evt => progress(evt))
  log('info', `업로드 완료: ${result.url}`)
  return result
})

// ── IPC: Shell ───────────────────────────────────────────────────
ipcMain.handle('shell:openPath', async (_, filePath) => { await shell.openPath(filePath) })
ipcMain.handle('shell:showItemInFolder', async (_, filePath) => { shell.showItemInFolder(filePath) })

// ── 유틸 ─────────────────────────────────────────────────────────
function getDominantMood(segments = []) {
  const counts = {}
  for (const seg of segments) {
    const mood = seg.scene?.mood || 'bright'
    counts[mood] = (counts[mood] || 0) + 1
  }
  return Object.entries(counts).sort((a,b) => b[1]-a[1])[0]?.[0] || 'bright'
}

function sanitizeFilename(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 60)
}

function generatePlaceholderClip(durationSec, outputPath) {
  const dur = Math.max(durationSec, 1)
  const ffmpegBin = (() => { try { return require('ffmpeg-static') } catch(e) { return 'ffmpeg' } })()
  // 1080x1920 단색(짙은 남색) 영상 생성
  const cmd = `"${ffmpegBin}" -y -f lavfi -i color=c=0x1a1a2e:s=1080x1920:r=24 -t ${dur} -c:v libx264 -preset fast -crf 28 "${outputPath}"`
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 30000 }, (err) => {
      if (err) reject(new Error(`플레이스홀더 영상 생성 실패: ${err.message}`))
      else resolve()
    })
  })
}
