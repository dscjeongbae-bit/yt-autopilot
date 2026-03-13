'use strict'
const fs     = require('fs')
const path   = require('path')
const { exec } = require('child_process')
const configManager = require('./config-manager')
const FFMPEG_BIN = (() => { try { return require('ffmpeg-static') } catch(e) { return 'ffmpeg' } })()

const TEMP_DIR = path.join(__dirname, '../temp')

async function assemble(script, clipResults, ttsResults, bgmPath, options, onProgress) {
  const { subtitleEnabled = true, subtitleSize = 42, bgmVolume = 0.3, targetDuration = null, outputPath, videoType = 'shorts' } = options
  fs.mkdirSync(TEMP_DIR, { recursive: true })

  const workDir = path.join(TEMP_DIR, `assemble_${Date.now()}`)
  fs.mkdirSync(workDir, { recursive: true })

  onProgress && onProgress({ step: 'assemble', status: 'processing', message: '영상 클립 합치는 중...', progress: 10 })

  // 1. 각 클립에 나레이션 오디오 합치기
  const syncedClips = []
  for (let i = 0; i < script.segments.length; i++) {
    const seg = script.segments[i]
    const clip = clipResults.find(c => c.segmentId === seg.id || c.id === seg.id)
    const tts  = ttsResults.find(t => t.segmentId === seg.id)

    if (!clip?.clipPath || !fs.existsSync(clip.clipPath)) continue

    const syncedPath = path.join(workDir, `synced_${seg.id}.mp4`)

    if (tts?.audioPath && fs.existsSync(tts.audioPath)) {
      await mergeVideoAudio(clip.clipPath, tts.audioPath, tts.duration, syncedPath)
    } else {
      fs.copyFileSync(clip.clipPath, syncedPath)
    }
    syncedClips.push({ path: syncedPath, segment: seg, duration: tts?.duration || (seg.endTime - seg.startTime) })
  }

  onProgress && onProgress({ step: 'assemble', status: 'processing', message: '클립 연결 중...', progress: 40 })

  if (syncedClips.length === 0) {
    throw new Error('유효한 클립이 없습니다. Gemini API 키를 확인하거나 키프레임 생성 로그를 확인해주세요.')
  }

  // 2. 모든 클립 concat
  const concatPath = path.join(workDir, 'concat.mp4')
  await concatClips(syncedClips.map(c => c.path), concatPath)

  onProgress && onProgress({ step: 'assemble', status: 'processing', message: '자막 생성 중...', progress: 60 })

  // 3. 자막 파일 생성
  let subtitlePath = null
  if (subtitleEnabled) {
    subtitlePath = path.join(workDir, 'subtitle.ass')
    const assContent = createAssSubtitle(script.segments, syncedClips, ttsResults, subtitleSize)
    fs.writeFileSync(subtitlePath, assContent, 'utf-8')
  }

  onProgress && onProgress({ step: 'assemble', status: 'processing', message: 'BGM 믹싱 + 최종 렌더링...', progress: 80 })

  // 4. 최종 합성 (자막 + BGM)
  const finalPath = outputPath || path.join(path.join(__dirname, '../output'), `output_${Date.now()}.mp4`)
  fs.mkdirSync(path.dirname(finalPath), { recursive: true })

  await renderFinal(concatPath, bgmPath, bgmVolume, subtitlePath, finalPath, targetDuration)

  // 5. 임시 파일 정리
  if (configManager.get('autoCleanTemp')) {
    try { fs.rmSync(workDir, { recursive: true, force: true }) } catch(e) {}
  }

  onProgress && onProgress({ step: 'assemble', status: 'done', message: '최종 영상 완성!', progress: 100 })
  return { outputPath: finalPath }
}

async function mergeVideoAudio(videoPath, audioPath, duration, outputPath) {
  const dur = duration ? `-t ${duration}` : ''
  const cmd = `"${FFMPEG_BIN}" -y -i "${videoPath}" -i "${audioPath}" -map 0:v -map 1:a -c:v copy -c:a aac -b:a 128k -shortest ${dur} "${outputPath}"`
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 60000 }, (err) => {
      if (err) reject(new Error(`오디오 합치기 실패: ${err.message}`))
      else resolve()
    })
  })
}

async function concatClips(clipPaths, outputPath) {
  if (clipPaths.length === 0) throw new Error('클립이 없습니다')
  if (clipPaths.length === 1) {
    fs.copyFileSync(clipPaths[0], outputPath)
    return
  }

  const listFile = outputPath + '.txt'
  const content = clipPaths.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n')
  fs.writeFileSync(listFile, content, 'utf-8')

  const cmd = `"${FFMPEG_BIN}" -y -f concat -safe 0 -i "${listFile}" -c copy "${outputPath}"`
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 300000 }, (err) => {
      try { fs.unlinkSync(listFile) } catch(e) {}
      if (err) reject(new Error(`클립 합치기 실패: ${err.message}`))
      else resolve()
    })
  })
}

async function renderFinal(videoPath, bgmPath, bgmVolume, subtitlePath, outputPath, targetDuration = null) {
  const parts = [`"${FFMPEG_BIN}" -y -i "${videoPath}"`]

  if (bgmPath && fs.existsSync(bgmPath)) {
    parts.push(`-stream_loop -1 -i "${bgmPath}"`)
  }

  const vfFilters = []
  if (subtitlePath && fs.existsSync(subtitlePath)) {
    // Windows 경로에서 콜론 이스케이프
    const assPath = subtitlePath.replace(/\\/g, '/').replace(':', '\\:')
    vfFilters.push(`ass='${assPath}'`)
  }

  if (bgmPath && fs.existsSync(bgmPath)) {
    const vol = bgmVolume != null ? bgmVolume : 0.3
    parts.push(`-filter_complex "[0:a]volume=1.0[narr];[1:a]volume=${vol}[bgm];[narr][bgm]amix=inputs=2:duration=first:dropout_transition=3[aout]"`)
    parts.push(`-map 0:v -map "[aout]"`)
  } else {
    parts.push(`-map 0:v -map 0:a?`)
  }

  if (vfFilters.length > 0) {
    parts.push(`-vf "${vfFilters.join(',')}"`)
  }

  const durFlag = targetDuration ? `-t ${targetDuration}` : '-shortest'
  parts.push(`-c:v libx264 -preset medium -crf 23 -c:a aac -b:a 192k ${durFlag} "${outputPath}"`)

  const cmd = parts.join(' ')
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 600000 }, (err) => {
      if (err) reject(new Error(`최종 렌더링 실패: ${err.message}`))
      else resolve()
    })
  })
}

function createAssSubtitle(segments, syncedClips, ttsResults, fontSize = 42) {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Glow,나눔스퀘어라운드Bold,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,1,9,0,2,20,20,60,1
Style: Default,나눔스퀘어라운드Bold,${fontSize},&H00FFFFFF,&H00000000,&H80000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,0,2,20,20,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  const events = []
  let cumTime = 0

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const tts = ttsResults?.find(t => t.segmentId === seg.id)
    const clipInfo = syncedClips[i]
    const duration = tts?.duration || (seg.endTime - seg.startTime) || 5

    const startSec = cumTime
    const endSec   = cumTime + duration
    cumTime = endSec

    const text = seg.narration || ''
    const start = secToAss(startSec)
    const end   = secToAss(endSec)

    // Glow 레이어
    events.push(`Dialogue: 0,${start},${end},Glow,,0,0,0,,${text}`)
    // Text 레이어
    events.push(`Dialogue: 1,${start},${end},Default,,0,0,0,,${text}`)
  }

  return header + events.join('\n')
}

function secToAss(sec) {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  const cs = Math.round((sec - Math.floor(sec)) * 100)
  return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}.${String(cs).padStart(2,'0')}`
}

module.exports = { assemble, createAssSubtitle }
