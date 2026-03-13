'use strict'
const fs   = require('fs')
const path = require('path')
const { exec } = require('child_process')

const BGM_DIR = path.join(__dirname, '../assets/bgm')

// mood → 파일명 키워드 매핑
const MOOD_KEYWORDS = {
  bright:   ['bright', 'happy', 'upbeat', 'cheerful'],
  warm:     ['warm', 'soft', 'gentle', 'cozy'],
  cool:     ['cool', 'calm', 'ambient', 'chill'],
  dramatic: ['dramatic', 'epic', 'powerful', 'intense']
}

async function selectBgm(mood, customBgmFolder) {
  const folder = customBgmFolder || BGM_DIR
  if (!fs.existsSync(folder)) return null

  const files = fs.readdirSync(folder).filter(f => /\.(mp3|wav|aac|m4a)$/i.test(f))
  if (files.length === 0) return null

  const keywords = MOOD_KEYWORDS[mood] || MOOD_KEYWORDS['bright']
  const lower = files.map(f => f.toLowerCase())

  for (const kw of keywords) {
    const match = files.find((f, i) => lower[i].includes(kw))
    if (match) return path.join(folder, match)
  }

  // 키워드 매칭 없으면 첫 번째 파일
  return path.join(folder, files[0])
}

async function mixWithNarration(videoPath, bgmPath, bgmVolume, outputPath, onProgress) {
  if (!bgmPath || !fs.existsSync(bgmPath)) {
    // BGM 없으면 그냥 복사
    fs.copyFileSync(videoPath, outputPath)
    return outputPath
  }

  onProgress && onProgress({ step: 'bgm', status: 'processing', message: 'BGM 믹싱 중...' })

  const vol = bgmVolume != null ? bgmVolume : 0.3
  // amix: narration + BGM (BGM 볼륨 낮춤), BGM은 루프
  const cmd = [
    `ffmpeg -y`,
    `-i "${videoPath}"`,
    `-stream_loop -1 -i "${bgmPath}"`,
    `-filter_complex "[0:a]volume=1.0[narr];[1:a]volume=${vol}[bgm];[narr][bgm]amix=inputs=2:duration=first:dropout_transition=3[aout]"`,
    `-map 0:v -map "[aout]"`,
    `-c:v copy -c:a aac -b:a 192k`,
    `-shortest`,
    `"${outputPath}"`
  ].join(' ')

  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 120000 }, (err) => {
      if (err) {
        console.error('[bgm] 믹싱 실패, 원본 복사:', err.message)
        fs.copyFileSync(videoPath, outputPath)
        resolve(outputPath)
      } else {
        onProgress && onProgress({ step: 'bgm', status: 'done', message: 'BGM 믹싱 완료' })
        resolve(outputPath)
      }
    })
  })
}

module.exports = { selectBgm, mixWithNarration }
