'use strict'
const https    = require('https')
const fs       = require('fs')
const path     = require('path')
const { exec } = require('child_process')
const configManager = require('./config-manager')
const FFMPEG_BIN = (() => { try { return require('ffmpeg-static') } catch(e) { return 'ffmpeg' } })()

const TEMP_DIR = path.join(__dirname, '../temp/audio')

// ── 메인 진입점 ───────────────────────────────────────────────────
async function generate(segments, onProgress) {
  fs.mkdirSync(TEMP_DIR, { recursive: true })
  const apiKey = configManager.get('googleTts.apiKey') || ''
  const voice  = configManager.get('ttsVoice') || 'ko-KR-Wavenet-A'
  const results = []

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const narration = seg.narration || seg.text || seg.caption || ''
    const pct = Math.round((i / segments.length) * 90)

    onProgress && onProgress({
      step: 'tts', segmentId: seg.id, status: 'processing',
      message: `TTS 생성 중: ${seg.id} (${i+1}/${segments.length})`, progress: pct
    })

    if (!narration.trim()) {
      // 나레이션 없는 세그먼트 → 무음 파일 생성
      const silPath = path.join(TEMP_DIR, `${seg.id}.wav`)
      const silDur  = (seg.endTime || 0) - (seg.startTime || 0) || 3
      await generateSilence(silPath, silDur)
      results.push({ segmentId: seg.id, audioPath: silPath, duration: silDur, timepoints: [], success: true, silent: true })
      continue
    }

    let audioPath = null
    let timepoints = []
    let duration = 0
    let success = false

    // 1차: Google Cloud TTS
    if (apiKey) {
      try {
        const wavPath = path.join(TEMP_DIR, `${seg.id}.wav`)
        timepoints = await generateGoogleTTS(narration, wavPath, apiKey, voice)
        audioPath = wavPath
        duration  = await getAudioDuration(wavPath)
        success   = true
        onProgress && onProgress({ step: 'tts', segmentId: seg.id, status: 'done', message: `TTS 완료: ${seg.id} (${duration.toFixed(1)}초)` })
      } catch(e) {
        console.warn(`[tts] Google TTS 실패 (${seg.id}): ${e.message} → Edge TTS 폴백`)
      }
    }

    // 2차: msedge-tts 폴백
    if (!success) {
      try {
        const mp3Path = path.join(TEMP_DIR, `${seg.id}.mp3`)
        await generateEdgeTTS(narration, mp3Path, 'ko-KR-SunHiNeural')
        audioPath = mp3Path
        duration  = await getAudioDuration(mp3Path)
        success   = true
        onProgress && onProgress({ step: 'tts', segmentId: seg.id, status: 'done', message: `TTS 완료 (Edge): ${seg.id} (${duration.toFixed(1)}초)` })
      } catch(e) {
        console.warn(`[tts] Edge TTS도 실패 (${seg.id}): ${e.message} → 무음 폴백`)
      }
    }

    // 3차: 무음 폴백
    if (!success) {
      const silPath = path.join(TEMP_DIR, `${seg.id}.wav`)
      const silDur  = (seg.endTime || 0) - (seg.startTime || 0) || 3
      try {
        await generateSilence(silPath, silDur)
        audioPath = silPath
        duration  = silDur
        success   = true
      } catch(e) {
        console.error(`[tts] 무음 생성도 실패 (${seg.id}):`, e.message)
      }
    }

    results.push({ segmentId: seg.id, audioPath, duration, timepoints, success })
  }

  onProgress && onProgress({
    step: 'tts', status: 'done',
    message: `TTS 완료 (${results.filter(r=>r.success).length}/${results.length})`, progress: 100
  })
  return { results }
}

// ── Google Cloud TTS ──────────────────────────────────────────────
async function generateGoogleTTS(text, outputPath, apiKey, voice, retries = 3) {
  const body = JSON.stringify({
    input: { text },
    voice: { languageCode: 'ko-KR', name: voice },
    audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate: 1.0 }
  })

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const data = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'texttospeech.googleapis.com',
          path: `/v1/text:synthesize?key=${apiKey}`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, res => {
          let d = ''
          res.on('data', c => d += c)
          res.on('end', () => {
            try {
              const parsed = JSON.parse(d)
              if (parsed.error) reject(new Error(parsed.error.message || JSON.stringify(parsed.error)))
              else resolve(parsed)
            } catch(e) { reject(e) }
          })
        })
        req.on('error', reject)
        req.setTimeout(30000, () => { req.destroy(); reject(new Error('TTS 요청 타임아웃')) })
        req.write(body)
        req.end()
      })

      if (!data.audioContent) throw new Error('audioContent 없음')
      fs.writeFileSync(outputPath, Buffer.from(data.audioContent, 'base64'))
      return data.timepoints || []
    } catch(e) {
      if (attempt === retries) throw e
      await sleep(attempt * 1000)
    }
  }
}

// ── msedge-tts 폴백 ──────────────────────────────────────────────
async function generateEdgeTTS(text, mp3OutputPath, voice = 'ko-KR-SunHiNeural') {
  const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts')
  const tts = new MsEdgeTTS()

  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
  const readable = tts.toStream(text)

  return new Promise((resolve, reject) => {
    const chunks = []
    readable.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
    readable.on('end', () => {
      try {
        fs.writeFileSync(mp3OutputPath, Buffer.concat(chunks))
        resolve()
      } catch(e) { reject(e) }
    })
    readable.on('error', reject)
    setTimeout(() => reject(new Error('Edge TTS 타임아웃')), 30000)
  })
}

// ── 무음 WAV 생성 (ffmpeg 없으면 빈 파일) ────────────────────────
async function generateSilence(outputPath, durationSec) {
  return new Promise((resolve) => {
    const cmd = `"${FFMPEG_BIN}" -y -f lavfi -i anullsrc=r=24000:cl=mono -t ${durationSec} "${outputPath}"`
    exec(cmd, { timeout: 15000 }, (err) => {
      if (err) {
        // ffmpeg 실패 시 44바이트짜리 최소 WAV 헤더 생성
        const header = createMinimalWav(durationSec)
        fs.writeFileSync(outputPath, header)
      }
      resolve()
    })
  })
}

function createMinimalWav(durationSec) {
  const sampleRate = 24000
  const numSamples = Math.floor(sampleRate * durationSec)
  const dataSize   = numSamples * 2  // 16-bit mono
  const buf = Buffer.alloc(44 + dataSize, 0)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8); buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16);   // chunk size
  buf.writeUInt16LE(1, 20);    // PCM
  buf.writeUInt16LE(1, 22);    // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // byte rate
  buf.writeUInt16LE(2, 32);    // block align
  buf.writeUInt16LE(16, 34);   // bits per sample
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40)
  return buf
}

// ── ffprobe 오디오 길이 ───────────────────────────────────────────
async function getAudioDuration(audioPath) {
  if (!audioPath || !fs.existsSync(audioPath)) return 3
  return new Promise(resolve => {
    const ffprobeBin = (() => { try { return require('ffprobe-static').path } catch(e) { return 'ffprobe' } })()
    exec(`"${ffprobeBin}" -v quiet -show_entries format=duration -of csv=p=0 "${audioPath}"`, { timeout: 10000 }, (err, stdout) => {
      if (err || !stdout.trim()) { resolve(3); return }
      const dur = parseFloat(stdout.trim())
      resolve(isNaN(dur) ? 3 : dur)
    })
  })
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

module.exports = { generate, generateGoogleTTS, generateEdgeTTS, getAudioDuration }
