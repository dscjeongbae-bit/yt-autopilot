'use strict'
const fs   = require('fs')
const path = require('path')
const https= require('https')
const configManager = require('./config-manager')

const IMAGE_EXT = new Set(['.jpg','.jpeg','.png','.gif','.webp','.bmp'])
const VIDEO_EXT = new Set(['.mp4','.mov','.avi','.mkv','.webm'])
const INDEX_FILE = '_ytap_index.json'

async function analyze(folderPath, onProgress) {
  onProgress && onProgress({ step: 'analyze', status: 'processing', message: '자료폴더 스캔 중...' })

  const indexPath = path.join(folderPath, INDEX_FILE)
  let index = { version: 1, created: Date.now(), updated: Date.now(), assets: {} }

  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) } catch(e) {}
  }

  const files = fs.readdirSync(folderPath).filter(f => {
    const ext = path.extname(f).toLowerCase()
    return IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext)
  })

  const toAnalyze = []
  for (const file of files) {
    const filePath = path.join(folderPath, file)
    const stat = fs.statSync(filePath)
    const existing = index.assets[file]
    if (!existing || existing.mtime !== stat.mtimeMs) {
      toAnalyze.push({ file, filePath, stat })
    }
  }

  onProgress && onProgress({ step: 'analyze', status: 'processing', message: `${files.length}개 파일 발견, ${toAnalyze.length}개 분석 필요`, progress: 5 })

  const apiKey = configManager.get('claude.apiKey')
  for (let i = 0; i < toAnalyze.length; i++) {
    const { file, filePath, stat } = toAnalyze[i]
    const ext = path.extname(file).toLowerCase()
    const pct = Math.round(10 + (i / Math.max(toAnalyze.length, 1)) * 80)
    onProgress && onProgress({ step: 'analyze', status: 'processing', message: `분석 중: ${file}`, progress: pct })

    let tags = []
    let description = ''

    if (IMAGE_EXT.has(ext) && apiKey) {
      try {
        const result = await analyzeImageWithClaude(filePath, apiKey)
        tags = result.tags || []
        description = result.description || ''
      } catch(e) {
        console.error(`[asset-analyzer] 이미지 분석 실패: ${file}`, e.message)
        tags = guessTagsFromFilename(file)
      }
    } else if (IMAGE_EXT.has(ext)) {
      tags = guessTagsFromFilename(file)
    } else {
      tags = ['video']
    }

    index.assets[file] = {
      file,
      filePath,
      ext,
      type: VIDEO_EXT.has(ext) ? 'video' : 'image',
      size: stat.size,
      mtime: stat.mtimeMs,
      tags,
      description
    }
  }

  index.updated = Date.now()
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf-8')

  const assets = Object.values(index.assets)
  onProgress && onProgress({ step: 'analyze', status: 'done', message: `분석 완료: ${assets.length}개 자료`, progress: 100 })

  return { indexPath, assets, stats: { total: assets.length, images: assets.filter(a=>a.type==='image').length, videos: assets.filter(a=>a.type==='video').length } }
}

async function analyzeImageWithClaude(imagePath, apiKey) {
  const imageData = fs.readFileSync(imagePath)
  const base64 = imageData.toString('base64')
  const ext = path.extname(imagePath).toLowerCase()
  const mimeMap = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }
  const mimeType = mimeMap[ext] || 'image/jpeg'

  const prompt = `이 이미지를 분석해서 다음 태그 중 해당하는 것을 골라주세요:
product_front (제품 정면), product_side (제품 측면), product_detail (제품 상세/부품),
installation (설치 장면), usage (사용 장면), before_after (전후 비교),
comparison_table (비교표/스펙표), certification (인증마크/수상), logo (로고/브랜드),
lifestyle (라이프스타일/인물)

JSON으로만 답하세요: {"tags": ["tag1", "tag2"], "description": "이미지 설명 (한국어, 1문장)"}`

  const body = JSON.stringify({
    model: 'claude-sonnet-4-6',
    max_tokens: 256,
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
      { type: 'text', text: prompt }
    ]}]
  })

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data)
          const text = parsed.content?.[0]?.text || '{}'
          const jsonMatch = text.match(/\{[\s\S]*\}/)
          resolve(jsonMatch ? JSON.parse(jsonMatch[0]) : { tags: [], description: '' })
        } catch(e) { resolve({ tags: [], description: '' }) }
      })
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

function guessTagsFromFilename(filename) {
  const lower = filename.toLowerCase()
  const tags = []
  if (lower.includes('front') || lower.includes('정면')) tags.push('product_front')
  if (lower.includes('side') || lower.includes('측면')) tags.push('product_side')
  if (lower.includes('detail') || lower.includes('상세')) tags.push('product_detail')
  if (lower.includes('install') || lower.includes('설치')) tags.push('installation')
  if (lower.includes('use') || lower.includes('사용')) tags.push('usage')
  if (lower.includes('cert') || lower.includes('인증')) tags.push('certification')
  if (lower.includes('logo') || lower.includes('로고')) tags.push('logo')
  if (lower.includes('compare') || lower.includes('비교')) tags.push('comparison_table')
  if (tags.length === 0) tags.push('product_front')
  return tags
}

module.exports = { analyze }
