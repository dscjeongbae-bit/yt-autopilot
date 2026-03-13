'use strict'
const Store = require('electron-store')

// renderer.js가 사용하는 dot-notation 키 구조와 일치
const store = new Store({
  name: 'yt-autopilot-config',
  schema: {
    claude:    { type: 'object', default: { apiKey: '' } },
    gemini:    { type: 'object', default: { apiKey: '' } },
    openai:    { type: 'object', default: { apiKey: '' } },
    googleTts: { type: 'object', default: { apiKey: '' } },
    pexels:    { type: 'object', default: { apiKey: '' } },
    channelA:  { type: 'object', default: { id: '', name: 'waterwel',    oauthTokens: null, clientId: '', clientSecret: '' } },
    channelB:  { type: 'object', default: { id: '', name: '물박사 닥터제이', oauthTokens: null, clientId: '', clientSecret: '' } },
    outputDir:    { type: 'string', default: '' },
    ttsVoice:     { type: 'string', default: 'ko-KR-Wavenet-A' },
    videoQuality: { type: 'string', default: 'medium' },
    veo3Tier:     { type: 'string', default: 'fast' },
    rembgPath:    { type: 'string', default: 'rembg' },
    autoCleanTemp:{ type: 'boolean', default: true },
    costAlerts:   { type: 'boolean', default: true }
  }
})

// electron-store는 dot-notation을 네이티브로 지원
function getAll() { return store.store }
function get(key) { return store.get(key) }
function set(key, value) { store.set(key, value) }
function reset() { store.clear() }

module.exports = { getAll, get, set, reset }
