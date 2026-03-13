'use strict'
const { google } = require('googleapis')
const fs   = require('fs')
const path = require('path')
const http = require('http')
const { shell } = require('electron')
const configManager = require('./config-manager')

async function authenticate(channelKey) {
  const config = configManager.getAll()
  // channelA / channelB 직접 접근
  const channel = config[channelKey]
  if (!channel) throw new Error(`채널을 찾을 수 없습니다: ${channelKey}`)

  const clientId     = channel.clientId
  const clientSecret = channel.clientSecret
  if (!clientId || !clientSecret) throw new Error('YouTube OAuth 클라이언트 ID/시크릿이 설정되지 않았습니다. 설정 → 채널 탭에서 입력해주세요.')

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, 'http://localhost:8899/oauth/callback')

  // 저장된 토큰 확인
  if (channel.oauthTokens) {
    oauth2Client.setCredentials(channel.oauthTokens)
    // 토큰 갱신 시 저장
    oauth2Client.on('tokens', tokens => {
      configManager.set(`${channelKey}.oauthTokens`, { ...channel.oauthTokens, ...tokens })
    })
    return oauth2Client
  }

  // 새 인증: 브라우저 열기 + 로컬 서버로 코드 수신
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: ['https://www.googleapis.com/auth/youtube.upload']
  })

  shell.openExternal(authUrl)

  const code = await waitForOAuthCode()
  const { tokens } = await oauth2Client.getToken(code)
  oauth2Client.setCredentials(tokens)

  configManager.set(`${channelKey}.oauthTokens`, tokens)

  return oauth2Client
}

function waitForOAuthCode() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost:8899')
      const code = url.searchParams.get('code')
      if (code) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<h1>인증 완료!</h1><p>이 창을 닫아도 됩니다.</p>')
        server.close()
        resolve(code)
      } else {
        res.writeHead(400)
        res.end('인증 코드 없음')
        server.close()
        reject(new Error('OAuth 코드 없음'))
      }
    })
    server.listen(8899, () => console.log('[youtube] OAuth 서버 시작 (port 8899)'))
    server.on('error', reject)
    setTimeout(() => { server.close(); reject(new Error('OAuth 타임아웃 (5분)')) }, 300000)
  })
}

async function upload(videoPath, metadata, channelKey, onProgress) {
  if (!fs.existsSync(videoPath)) throw new Error(`영상 파일을 찾을 수 없습니다: ${videoPath}`)

  onProgress && onProgress({ step: 'upload', status: 'processing', message: 'YouTube 인증 중...' })

  const auth = await authenticate(channelKey)
  const youtube = google.youtube({ version: 'v3', auth })

  const { title, description, tags = [], privacy = 'private' } = metadata

  onProgress && onProgress({ step: 'upload', status: 'processing', message: '업로드 시작...' })

  const fileSize = fs.statSync(videoPath).size
  let lastPct = 0

  const res = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: { title, description, tags, categoryId: '22', defaultLanguage: 'ko' },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false }
    },
    media: { body: fs.createReadStream(videoPath) }
  }, {
    onUploadProgress: evt => {
      const pct = Math.round((evt.bytesRead / fileSize) * 100)
      if (pct !== lastPct) {
        lastPct = pct
        onProgress && onProgress({ step: 'upload', status: 'processing', message: `업로드 중... ${pct}%`, progress: pct })
      }
    }
  })

  const videoId  = res.data.id
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`

  onProgress && onProgress({ step: 'upload', status: 'done', message: '업로드 완료!', progress: 100 })
  return { videoId, url: videoUrl }
}

module.exports = { authenticate, upload }
