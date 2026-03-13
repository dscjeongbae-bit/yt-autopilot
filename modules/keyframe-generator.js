'use strict'
const https = require('https')
const fs    = require('fs')
const path  = require('path')
const { generateImage } = require('./character-generator')

const TEMP_DIR = path.join(__dirname, '../temp/keyframes')

async function generate(segment, references, geminiApiKey, onProgress) {
  fs.mkdirSync(TEMP_DIR, { recursive: true })
  const { scene } = segment
  const outputPath = path.join(TEMP_DIR, `${segment.id}_keyframe.png`)

  onProgress && onProgress({ step: 'keyframe', segmentId: segment.id, status: 'processing', message: `키프레임 생성: ${segment.id}` })

  // direct 사용: 소스 이미지를 그대로 복사
  if (scene.product?.usage === 'direct' && scene.product?.source && references.cutouts?.[scene.product.source]) {
    const src = references.cutouts[scene.product.source]
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, outputPath)
      onProgress && onProgress({ step: 'keyframe', segmentId: segment.id, status: 'done', message: `키프레임 완료 (직접사용): ${segment.id}` })
      return { imagePath: outputPath }
    }
  }

  // Gemini로 키프레임 생성
  const prompt = buildKeyframePrompt(segment, references)
  const parts = [{ text: prompt }]

  // 레퍼런스 이미지 첨부
  const refImages = collectReferenceImages(segment, references)
  for (const refImg of refImages.slice(0, 3)) { // 최대 3개
    if (fs.existsSync(refImg.path)) {
      const b64 = fs.readFileSync(refImg.path).toString('base64')
      const mt  = refImg.path.endsWith('.png') ? 'image/png' : 'image/jpeg'
      parts.push({ inlineData: { mimeType: mt, data: b64 } })
    }
  }
  parts.push({ text: 'Generate the keyframe image based on the description and references above.' })

  const body = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
  })

  try {
    const imageBase64 = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: 'generativelanguage.googleapis.com',
        path: `/v1beta/models/gemini-2.5-flash-image:generateContent?key=${geminiApiKey}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      }, res => {
        let data = ''
        res.on('data', c => data += c)
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data)
            if (parsed.error) { reject(new Error(parsed.error.message)); return }
            const pp = parsed.candidates?.[0]?.content?.parts || []
            const imgPart = pp.find(p => p.inlineData?.mimeType?.startsWith('image/'))
            if (imgPart) resolve(imgPart.inlineData.data)
            else reject(new Error('이미지 없음'))
          } catch(e) { reject(e) }
        })
      })
      req.on('error', reject)
      req.write(body)
      req.end()
    })

    fs.writeFileSync(outputPath, Buffer.from(imageBase64, 'base64'))
    onProgress && onProgress({ step: 'keyframe', segmentId: segment.id, status: 'done', message: `키프레임 완료: ${segment.id}` })
    return { imagePath: outputPath }
  } catch(e) {
    onProgress && onProgress({ step: 'keyframe', segmentId: segment.id, status: 'error', message: `키프레임 실패: ${e.message}` })
    throw e
  }
}

function buildKeyframePrompt(segment, references) {
  const { scene } = segment
  const parts = [
    `Create a high-quality keyframe image for a YouTube video scene.`,
    `Scene description: ${scene.description}`,
    `Camera: ${scene.camera}, Movement: ${scene.movement}`,
    `Environment: ${scene.environment}`,
    `Mood: ${scene.mood}`,
  ]
  if (scene.character?.present) {
    parts.push(`Character action: ${scene.character.action}, Expression: ${scene.character.expression}`)
  }
  if (scene.product?.present && scene.product?.usage !== 'direct') {
    parts.push(`Product is in the scene, position: ${scene.product.position}`)
  }
  parts.push(`Style: photorealistic, cinematic quality, Korean commercial style`)
  parts.push(`IMPORTANT: Use the reference images provided for consistency.`)
  return parts.join('\n')
}

function collectReferenceImages(segment, references) {
  const imgs = []
  const { scene } = segment

  if (scene.character?.present && references.characters?.length > 0) {
    imgs.push({ path: references.characters[0], type: 'character' })
  }
  if (references.environments?.length > 0) {
    imgs.push({ path: references.environments[0], type: 'environment' })
  }
  if (scene.product?.present && scene.product?.source && references.cutouts?.[scene.product.source]) {
    imgs.push({ path: references.cutouts[scene.product.source], type: 'product_cutout' })
  }
  return imgs
}

module.exports = { generate }
