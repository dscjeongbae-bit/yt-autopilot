const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('api', {
  store: {
    get:    k     => ipcRenderer.invoke('store:get', k),
    set:    (k,v) => ipcRenderer.invoke('store:set', k, v),
    delete: k     => ipcRenderer.invoke('store:delete', k)
  },
  youtube: {
    getChannel: t => ipcRenderer.invoke('youtube:getChannel', t),
    getVideos:  t => ipcRenderer.invoke('youtube:getVideos', t),
    upload:     p => ipcRenderer.invoke('youtube:upload', p)
  },
  claude: {
    analyze:        p => ipcRenderer.invoke('claude:analyze', p),
    planContent:    p => ipcRenderer.invoke('claude:planContent', p),
    generateScript: p => ipcRenderer.invoke('claude:generateScript', p)
  },
  elevenlabs: {
    getVoices: k => ipcRenderer.invoke('elevenlabs:getVoices', k)
  },
  video: {
    produce:     p  => ipcRenderer.invoke('video:produce', p),
    onProgress:  cb => ipcRenderer.on('video:progress', (_, d) => cb(d)),
    offProgress: ()  => ipcRenderer.removeAllListeners('video:progress')
  },
  oauth: {
    open:     p => ipcRenderer.invoke('oauth:open', p),
    exchange: p => ipcRenderer.invoke('oauth:exchange', p)
  },
  dialog: {
    selectFolder:    () => ipcRenderer.invoke('dialog:selectFolder'),
    selectOutputDir: () => ipcRenderer.invoke('dialog:selectOutputDir'),
    selectAudioFile: () => ipcRenderer.invoke('dialog:selectAudioFile'),
    selectImageFile: () => ipcRenderer.invoke('dialog:selectImageFile')
  },
  files: {
    scan: p => ipcRenderer.invoke('files:scan', p)
  },
  assets: {
    analyzeFolder:  p  => ipcRenderer.invoke('assets:analyzeFolder', p),
    loadIndex:      p  => ipcRenderer.invoke('assets:loadIndex', p),
    cropPreview:    p  => ipcRenderer.invoke('assets:cropPreview', p),
    getCropSummary: p  => ipcRenderer.invoke('assets:getCropSummary', p),
    onProgress:     cb => ipcRenderer.on('analyze:progress', (_, d) => cb(d)),
    offProgress:    ()  => ipcRenderer.removeAllListeners('analyze:progress')
  },
  shell: {
    showFile: p => ipcRenderer.invoke('shell:showFile', p)
  },
  websearch: {
    searchImage: p => ipcRenderer.invoke('websearch:image', p)
  },
  analysis: {
    save:          p       => ipcRenderer.invoke('analysis:save', p),
    load:          s       => ipcRenderer.invoke('analysis:load', s),
    history:       s       => ipcRenderer.invoke('analysis:history', s),
    deleteHistory: (s, id) => ipcRenderer.invoke('analysis:deleteHistory', { suffix:s, id })
  },
  projects: {
    save:   p       => ipcRenderer.invoke('projects:save', p),
    list:   ()      => ipcRenderer.invoke('projects:list'),
    update: (id, f) => ipcRenderer.invoke('projects:update', { id, fields:f }),
    delete: id      => ipcRenderer.invoke('projects:delete', id)
  }
})
