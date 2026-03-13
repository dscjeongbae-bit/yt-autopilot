'use strict'
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('ytAutopilot', {
  // 설정
  getConfig:   () => ipcRenderer.invoke('config:get'),
  setConfig:   (key, value) => ipcRenderer.invoke('config:set', key, value),
  resetConfig: () => ipcRenderer.invoke('config:reset'),

  // 자료 관리
  selectAssetFolder: () => ipcRenderer.invoke('asset:selectFolder'),
  analyzeAssets:     (folderPath) => ipcRenderer.invoke('asset:analyze', folderPath),
  matchAssets:       (topic, indexPath) => ipcRenderer.invoke('asset:match', topic, indexPath),

  // 스크립트 생성
  generateScript: (params) => ipcRenderer.invoke('script:generate', params),

  // 제작 파이프라인
  startProduction:  (script, assets, options) => ipcRenderer.invoke('production:start', script, assets, options),
  cancelProduction: () => ipcRenderer.invoke('production:cancel'),

  // 파일 다이얼로그
  selectFile: (filters) => ipcRenderer.invoke('dialog:selectFile', filters),

  // YouTube
  authYoutube:     (channel) => ipcRenderer.invoke('youtube:auth', channel),
  uploadToYoutube: (videoPath, metadata, channel) => ipcRenderer.invoke('youtube:upload', videoPath, metadata, channel),

  // Shell
  openPath:     (filePath) => ipcRenderer.invoke('shell:openPath', filePath),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showItemInFolder', filePath),

  // 이벤트 리스너
  onProgress: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('progress:update', handler)
    return () => ipcRenderer.removeListener('progress:update', handler)
  },
  onLog: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('log:message', handler)
    return () => ipcRenderer.removeListener('log:message', handler)
  },
  onError: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('error:occurred', handler)
    return () => ipcRenderer.removeListener('error:occurred', handler)
  }
})
