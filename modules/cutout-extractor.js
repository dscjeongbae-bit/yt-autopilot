'use strict'
const path = require('path')
const fs   = require('fs')
const { exec, execFile } = require('child_process')
const configManager = require('./config-manager')

const TEMP_DIR = path.join(__dirname, '../temp/cutouts')

async function extract(imagePaths, onProgress) {
  fs.mkdirSync(TEMP_DIR, { recursive: true })
  const results = []

  for (let i = 0; i < imagePaths.length; i++) {
    const inputPath = imagePaths[i]
    const baseName = path.basename(inputPath, path.extname(inputPath))
    const outputPath = path.join(TEMP_DIR, `${baseName}_cutout.png`)

    const pct = Math.round((i / imagePaths.length) * 100)
    onProgress && onProgress({ step: 'cutout', status: 'processing', message: `누끼 추출: ${path.basename(inputPath)}`, progress: pct })

    try {
      await runRembg(inputPath, outputPath)
      results.push({ input: inputPath, output: outputPath, success: true })
      onProgress && onProgress({ step: 'cutout', status: 'processing', message: `완료: ${path.basename(inputPath)}`, progress: pct + Math.round(100 / imagePaths.length) })
    } catch(e) {
      console.warn(`[cutout] 누끼 실패, 원본 사용: ${path.basename(inputPath)} — ${e.message}`)
      results.push({ input: inputPath, output: inputPath, success: false, error: e.message })
    }
  }

  onProgress && onProgress({ step: 'cutout', status: 'done', message: `누끼 추출 완료 (${results.filter(r=>r.success).length}/${results.length})`, progress: 100 })
  return { results }
}

async function runRembg(inputPath, outputPath) {
  const rembgPath = configManager.get('rembgPath') || configManager.get('rembg') || 'rembg'
  return new Promise((resolve, reject) => {
    const cmd = `"${rembgPath}" i "${inputPath}" "${outputPath}"`
    exec(cmd, { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        // rembg 커맨드 실패 시 python -m rembg 시도
        const cmd2 = `python -m rembg i "${inputPath}" "${outputPath}"`
        exec(cmd2, { timeout: 60000 }, (err2) => {
          if (err2) reject(new Error(`rembg 실행 실패: ${err2.message}`))
          else resolve()
        })
      } else {
        resolve()
      }
    })
  })
}

async function checkRembgInstalled() {
  return new Promise(resolve => {
    exec('rembg --version', (err, stdout) => {
      if (!err) { resolve({ installed: true, version: stdout.trim() }); return }
      exec('python -m rembg --version', (err2, stdout2) => {
        resolve({ installed: !err2, version: err2 ? '' : stdout2.trim() })
      })
    })
  })
}

module.exports = { extract, checkRembgInstalled }
