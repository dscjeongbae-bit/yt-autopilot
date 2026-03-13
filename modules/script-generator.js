'use strict'
const https = require('https')
const configManager = require('./config-manager')

const STYLE_MAP = { tutorial: '튜토리얼', review: '리뷰', comparison: '비교', promotion: '홍보' }
const TONE_MAP  = { friendly: '친근하고 따뜻한', professional: '전문적이고 신뢰감 있는', energetic: '활기차고 에너지 넘치는' }

async function generate(params, onLog) {
  const { topic, videoType, duration, channel, style, tone, assets = [] } = params
  const apiKey = configManager.get('claude.apiKey')
  if (!apiKey) throw new Error('Claude API 키가 설정되지 않았습니다.')

  const segCount = videoType === 'shorts' ? Math.max(3, Math.round(duration / 8)) : Math.max(5, Math.round(duration / 15))

  const assetList = assets.length > 0
    ? assets.map(a => `- ${a.file} (${a.usageLabel || a.usage}, 태그: ${(a.tags||[]).join(', ')})`).join('\n')
    : '(자료 없음 - 전체 AI 생성)'

  const prompt = `당신은 유튜브 영상 스크립트 작가이자 영상 감독입니다.
다음 조건으로 서로 다른 스크립트 2개를 JSON 형식으로 생성해주세요.

[주제]: ${topic}
[영상 유형]: ${videoType === 'shorts' ? '쇼츠 (세로 9:16)' : '롱폼 (가로 16:9)'}
[영상 길이]: ${duration}초 (총 ${segCount}개 장면)
[채널]: ${channel === 'waterwel' ? 'waterwel (정수기/필터 제품)' : '물박사 닥터제이 (정수기 전문)'}
[스타일]: ${STYLE_MAP[style] || style}
[톤]: ${TONE_MAP[tone] || tone}
[사용 가능한 자료]:
${assetList}

## 출력 형식 (반드시 아래 JSON 배열 2개만 출력, 다른 텍스트 없이)
[
  {
    "title": "영상 제목",
    "description": "영상 설명 (3~5문장)",
    "tags": ["태그1", "태그2", "태그3"],
    "segments": [
      {
        "id": "seg_01",
        "startTime": 0,
        "endTime": 8,
        "narration": "나레이션 텍스트",
        "scene": {
          "description": "장면 설명 (이미지 생성 프롬프트로 사용됨, 영문으로)",
          "camera": "medium_shot",
          "movement": "zoom_in",
          "character": { "present": true, "action": "행동 묘사", "expression": "표정" },
          "product": { "present": true, "source": "파일명 또는 null", "usage": "cutout", "position": "center" },
          "environment": "환경 묘사 (영문)",
          "visualType": "dynamic",
          "mood": "bright"
        }
      }
    ],
    "characterDesign": {
      "description": "캐릭터 외모 설명",
      "consistency_prompt": "Character reference prompt in English for Gemini image generation"
    },
    "environmentDesign": {
      "description": "환경 설명",
      "consistency_prompt": "Environment reference prompt in English for Gemini image generation"
    }
  },
  { ... 두 번째 스크립트 ... }
]

camera 값: close_up | medium_shot | wide_shot | over_shoulder
movement 값: static | zoom_in | zoom_out | pan_left | pan_right | tilt_up
visualType 값: static (자막/정보 위주) | dynamic (움직임 있는 장면)
mood 값: bright | warm | cool | dramatic
product.usage: cutout | direct | none
자료가 있으면 product.source에 실제 파일명 사용, 없으면 null`

  onLog && onLog({ level: 'info', message: '스크립트 생성 요청 중...', timestamp: Date.now() })

  const responseText = await callClaudeAPI(apiKey, prompt)

  onLog && onLog({ level: 'info', message: '스크립트 파싱 중...', timestamp: Date.now() })

  const scripts = parseScripts(responseText)
  if (!scripts || scripts.length < 1) throw new Error('스크립트 파싱 실패: 올바른 JSON을 받지 못했습니다.')

  return { scripts }
}

function parseScripts(text) {
  try {
    const match = text.match(/\[[\s\S]*\]/)
    if (!match) throw new Error('JSON 배열을 찾을 수 없음')
    return JSON.parse(match[0])
  } catch(e) {
    // 단일 객체 시도
    try {
      const match = text.match(/\{[\s\S]*\}/)
      if (match) return [JSON.parse(match[0])]
    } catch(e2) {}
    throw new Error(`JSON 파싱 오류: ${e.message}`)
  }
}

async function callClaudeAPI(apiKey, prompt, retries = 3) {
  const body = JSON.stringify({
    model: 'claude-sonnet-4-6',
    max_tokens: 8000,
    messages: [{ role: 'user', content: prompt }]
  })

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const text = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'Content-Length': Buffer.byteLength(body)
          }
        }, res => {
          let data = ''
          res.on('data', c => data += c)
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data)
              if (parsed.error) reject(new Error(parsed.error.message))
              else resolve(parsed.content?.[0]?.text || '')
            } catch(e) { reject(e) }
          })
        })
        req.on('error', reject)
        req.write(body)
        req.end()
      })
      return text
    } catch(e) {
      if (attempt === retries) throw e
      await sleep(attempt * 1000)
    }
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

module.exports = { generate }
