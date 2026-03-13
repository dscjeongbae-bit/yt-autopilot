'use strict'
const https  = require('https')
const http   = require('http')
const fs     = require('fs')
const path   = require('path')
const { exec } = require('child_process')
const configManager = require('./config-manager')
const FFMPEG_BIN = (() => { try { return require('ffmpeg-static') } catch(e) { return 'ffmpeg' } })()

const TEMP_DIR = path.join(__dirname, '../temp/video_clips')
const VEO3_MODEL = 'veo-3.1-fast-generate-preview'

async function generateClip(segment, keyframePath, audioDuration, onProgress) {
  fs.mkdirSync(TEMP_DIR, { recursive: true })
  const outputPath = path.join(TEMP_DIR, `${segment.id}.mp4`)

  if (segment.scene.visualType === 'dynamic') {
    const apiKey = configManager.get('gemini.apiKey')
    if (apiKey) {
      try {
        return await generateVeo3Clip(segment, keyframePath, audioDuration, apiKey, outputPath, onProgress)
      } catch(e) {
        console.warn(`[video-gen] Veo3 실패, Ken Burns 폴백:`, e.message)
      }
    }
  }
  return await generateKenBurnsClip(segment, keyframePath, audioDuration, outputPath, onProgress)
}

async function generateVeo3Clip(segment, keyframePath, targetDuration, apiKey, outputPath, onProgress) {
  onProgress && onProgress({ step: 'video', segmentId: segment.id, status: 'processing', message: `Veo3 영상 생성 중: ${segment.id}` })

  const imageData = fs.readFileSync(keyframePath).toString('base64')
  const mimeType  = path.extname(keyframePath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg'
  const motionPrompt = buildMotionPrompt(segment)

  const body = JSON.stringify({
    instances: [{
      prompt: motionPrompt,
      image: { bytesBase64Encoded: imageData, mimeType }
    }],
    parameters: {
      aspectRatio: '9:16',
      sampleCount: 1,
      durationSeconds: 8
    }
  })

  // Long-running operation 시작
  const operationName = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'generativelanguage.googleapis.com',
      path: `/v1beta/models/${VEO3_MODEL}:predictLongRunning?key=${apiKey}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data)
          if (parsed.error) reject(new Error(parsed.error.message))
          else resolve(parsed.name)
        } catch(e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })

  // 폴링 (최대 120초)
  const videoBytes = await pollOperation(operationName, apiKey, 120000, onProgress, segment.id)

  // 임시 파일 저장
  const rawPath = outputPath.replace('.mp4', '_raw.mp4')
  fs.writeFileSync(rawPath, Buffer.from(videoBytes, 'base64'))

  // TTS 길이에 맞춰 트림
  await trimVideo(rawPath, outputPath, targetDuration)
  if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath)

  onProgress && onProgress({ step: 'video', segmentId: segment.id, status: 'done', message: `Veo3 완료: ${segment.id}` })
  return { clipPath: outputPath, method: 'veo3' }
}

async function pollOperation(operationName, apiKey, timeoutMs, onProgress, segmentId) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    await sleep(5000)
    const result = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: 'generativelanguage.googleapis.com',
        path: `/v1beta/${operationName}?key=${apiKey}`,
        method: 'GET'
      }, res => {
        let data = ''
        res.on('data', c => data += c)
        res.on('end', () => {
          try { resolve(JSON.parse(data)) } catch(e) { reject(e) }
        })
      })
      req.on('error', reject)
      req.end()
    })

    if (result.error) throw new Error(result.error.message)
    if (result.done) {
      const video = result.response?.predictions?.[0]?.bytesBase64Encoded || result.response?.videos?.[0]?.bytesBase64Encoded
      if (video) return video
      throw new Error('영상 데이터 없음')
    }
    onProgress && onProgress({ step: 'video', segmentId, status: 'processing', message: `Veo3 렌더링 대기 중...` })
  }
  throw new Error('Veo3 타임아웃 (120초)')
}

async function generateKenBurnsClip(segment, keyframePath, targetDuration, outputPath, onProgress) {
  onProgress && onProgress({ step: 'video', segmentId: segment.id, status: 'processing', message: `Ken Burns 효과: ${segment.id}` })

  const dur = Math.max(targetDuration, 1)
  const fps = 24
  const frames = Math.round(dur * fps)
  const movement = segment.scene?.movement || 'static'
  const isShorts = true // 기본 세로 형식

  const width = isShorts ? 1080 : 1920
  const height = isShorts ? 1920 : 1080

  const zoomFilter = getZoomFilter(movement, frames, width, height)
  const cmd = `"${FFMPEG_BIN}" -y -loop 1 -i "${keyframePath}" -vf "${zoomFilter},scale=${width}:${height}" -t ${dur} -c:v libx264 -preset fast -crf 23 -r ${fps} "${outputPath}"`

  await new Promise((resolve, reject) => {
    exec(cmd, { timeout: 60000 }, (err) => {
      if (err) reject(new Error(`FFmpeg Ken Burns 실패: ${err.message}`))
      else resolve()
    })
  })

  onProgress && onProgress({ step: 'video', segmentId: segment.id, status: 'done', message: `Ken Burns 완료: ${segment.id}` })
  return { clipPath: outputPath, method: 'ken_burns' }
}

function getZoomFilter(movement, frames, w, h) {
  switch(movement) {
    case 'zoom_in':
      return `zoompan=z='min(zoom+0.0005,1.3)':d=${frames}:s=${w}x${h}`
    case 'zoom_out':
      return `zoompan=z='if(lte(zoom,1.0),1.3,max(1.001,zoom-0.0005))':d=${frames}:s=${w}x${h}`
    case 'pan_left':
      return `zoompan=z=1.2:x='iw/2-(iw/zoom/2)+((on/${frames})*(iw/zoom/4))':d=${frames}:s=${w}x${h}`
    case 'pan_right':
      return `zoompan=z=1.2:x='iw/2-(iw/zoom/2)-((on/${frames})*(iw/zoom/4))':d=${frames}:s=${w}x${h}`
    case 'tilt_up':
      return `zoompan=z=1.2:y='if(lte(on,1),ih/2-(ih/zoom/2)+ih/zoom/4,y-1)':d=${frames}:s=${w}x${h}`
    default: // static
      return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`
  }
}

async function trimVideo(inputPath, outputPath, targetDuration) {
  const cmd = `"${FFMPEG_BIN}" -y -i "${inputPath}" -t ${targetDuration} -c copy "${outputPath}"`
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 30000 }, (err) => {
      if (err) reject(new Error(`트림 실패: ${err.message}`))
      else resolve()
    })
  })
}

function buildMotionPrompt(segment) {
  const { scene } = segment
  const parts = [scene.description]
  if (scene.character?.action) parts.push(scene.character.action)
  const movMap = {
    zoom_in: 'slow zoom in', zoom_out: 'slow zoom out',
    pan_left: 'pan left', pan_right: 'pan right',
    tilt_up: 'tilt up', static: 'static camera'
  }
  parts.push(movMap[scene.movement] || 'smooth camera movement')
  parts.push('cinematic quality, Korean commercial style')
  return parts.join(', ')
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

module.exports = { generateClip, generateKenBurnsClip }
