'use strict'
const fs   = require('fs')
const path = require('path')

// 태그 → 용도 매핑
const TAG_TO_USAGE = {
  product_front:     'cutout',
  product_side:      'cutout',
  product_detail:    'reference',
  installation:      'reference',
  usage:             'reference',
  before_after:      'direct',
  comparison_table:  'direct',
  certification:     'direct',
  logo:              'direct',
  lifestyle:         'reference',
  video:             'video'
}

// 용도별 한국어 레이블
const USAGE_LABEL = {
  cutout:    '누끼용',
  direct:    '직접사용',
  reference: '참고',
  video:     '영상'
}

async function match(topic, indexPath) {
  if (!indexPath || !fs.existsSync(indexPath)) {
    return { matched: [], warnings: ['인덱스 파일을 찾을 수 없습니다.'] }
  }

  const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
  const assets = Object.values(index.assets || {})
  const keywords = extractKeywords(topic)

  const scored = assets.map(asset => {
    let score = 0
    const lower = (asset.file + ' ' + (asset.description || '')).toLowerCase()

    for (const kw of keywords) {
      if (lower.includes(kw)) score += 2
    }
    for (const tag of (asset.tags || [])) {
      if (TAG_TO_USAGE[tag]) score += 1
    }

    const primaryTag = (asset.tags || [])[0] || (asset.type === 'video' ? 'video' : 'product_front')
    const usage = TAG_TO_USAGE[primaryTag] || 'reference'

    return { ...asset, score, usage, usageLabel: USAGE_LABEL[usage] }
  })

  scored.sort((a, b) => b.score - a.score)

  // 용도별 한 개씩 보장 + 나머지 상위 점수 순으로 추가
  const matched = []
  const usageSeen = {}

  // 1. 용도별 최고점 먼저
  for (const usage of ['cutout', 'direct', 'reference', 'video']) {
    const best = scored.find(a => a.usage === usage)
    if (best && !usageSeen[best.file]) {
      matched.push(best)
      usageSeen[best.file] = true
    }
  }

  // 2. 나머지 상위 점수 (최대 12개)
  for (const a of scored) {
    if (matched.length >= 12) break
    if (!usageSeen[a.file]) {
      matched.push(a)
      usageSeen[a.file] = true
    }
  }

  // 경고 생성
  const warnings = []
  const hasCutout = matched.some(a => a.usage === 'cutout')
  if (!hasCutout) warnings.push('제품 정면/측면 이미지가 없습니다. 누끼 추출이 어려울 수 있습니다.')

  return { matched, warnings }
}

function extractKeywords(topic) {
  // 공백/특수문자로 분리, 2글자 이상만 사용
  return topic
    .replace(/[^\w가-힣\s]/g, ' ')
    .split(/\s+/)
    .map(w => w.toLowerCase().trim())
    .filter(w => w.length >= 2)
}

module.exports = { match }
