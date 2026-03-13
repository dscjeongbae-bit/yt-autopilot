'use strict'
const https = require('https')
const fs    = require('fs')
const path  = require('path')

const TEMP_DIR = path.join(__dirname, '../temp/references')

async function generateCharacter(characterDesign, geminiApiKey, onProgress) {
  fs.mkdirSync(TEMP_DIR, { recursive: true })

  const views = [
    { suffix: 'front',  prompt: `${characterDesign.consistency_prompt}, front view, facing camera, full body, white background, professional product photography` },
    { suffix: 'side',   prompt: `${characterDesign.consistency_prompt}, side profile view, full body, white background` },
    { suffix: 'three_quarter', prompt: `${characterDesign.consistency_prompt}, three-quarter view, friendly expression, white background` }
  ]

  const images = []
  for (let i = 0; i < views.length; i++) {
    const { suffix, prompt } = views[i]
    onProgress && onProgress({ step: 'character', status: 'processing', message: `캐릭터 레퍼런스 생성 중 (${i+1}/3)...`, progress: Math.round((i/3)*100) })
    try {
      const imgPath = path.join(TEMP_DIR, `character_${suffix}.png`)
      await generateImage(prompt, imgPath, geminiApiKey)
      images.push(imgPath)
    } catch(e) {
      console.error(`[character-gen] ${suffix} 생성 실패:`, e.message)
    }
  }

  onProgress && onProgress({ step: 'character', status: 'done', message: '캐릭터 레퍼런스 완료', progress: 100 })
  return { images }
}

async function generateEnvironment(environmentDesign, geminiApiKey, onProgress) {
  fs.mkdirSync(TEMP_DIR, { recursive: true })

  onProgress && onProgress({ step: 'environment', status: 'processing', message: '환경 레퍼런스 생성 중...', progress: 0 })

  const prompt = `${environmentDesign.consistency_prompt}, wide shot, no people, interior design photography, high quality, detailed`
  const imgPath = path.join(TEMP_DIR, 'environment_main.png')

  try {
    await generateImage(prompt, imgPath, geminiApiKey)
    onProgress && onProgress({ step: 'environment', status: 'done', message: '환경 레퍼런스 완료', progress: 100 })
    return { images: [imgPath] }
  } catch(e) {
    onProgress && onProgress({ step: 'environment', status: 'error', message: `환경 생성 실패: ${e.message}`, progress: 100 })
    return { images: [] }
  }
}

async function generateImage(prompt, outputPath, apiKey, retries = 3) {
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['IMAGE', 'TEXT']
    }
  })

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const imageBase64 = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'generativelanguage.googleapis.com',
          path: `/v1beta/models/gemini-2.5-flash-image:generateContent?key=${apiKey}`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, res => {
          let data = ''
          res.on('data', c => data += c)
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data)
              if (parsed.error) { reject(new Error(parsed.error.message)); return }
              const parts = parsed.candidates?.[0]?.content?.parts || []
              const imgPart = parts.find(p => p.inlineData?.mimeType?.startsWith('image/'))
              if (imgPart) resolve(imgPart.inlineData.data)
              else reject(new Error('이미지 데이터 없음'))
            } catch(e) { reject(e) }
          })
        })
        req.on('error', reject)
        req.write(body)
        req.end()
      })

      fs.writeFileSync(outputPath, Buffer.from(imageBase64, 'base64'))
      return outputPath
    } catch(e) {
      if (attempt === retries) throw e
      await sleep(attempt * 1500)
    }
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

module.exports = { generateCharacter, generateEnvironment, generateImage }
