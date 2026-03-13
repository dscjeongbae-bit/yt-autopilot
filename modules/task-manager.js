'use strict'

class TaskManager {
  constructor() {
    this.currentTask = null
    this.cancelled = false
    this.abortController = null
  }

  start(label = 'task') {
    this.cancelled = false
    this.abortController = new AbortController()
    console.log(`[TaskManager] 작업 시작: ${label}`)
  }

  cancel() {
    this.cancelled = true
    if (this.abortController) this.abortController.abort()
    console.log('[TaskManager] 작업 취소 요청됨')
  }

  isCancelled() { return this.cancelled }

  get signal() {
    return this.abortController ? this.abortController.signal : null
  }

  reset() {
    this.cancelled = false
    this.abortController = null
    this.currentTask = null
  }
}

module.exports = new TaskManager()
