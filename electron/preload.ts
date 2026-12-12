import { contextBridge, ipcRenderer } from 'electron'
import { operations } from '../shared/api'
const api = Object.fromEntries(
  Object.keys(operations).map((op) => [
    op,
    (...args: unknown[]) => ipcRenderer.invoke('studio:' + op, ...args),
  ]),
)
contextBridge.exposeInMainWorld('studioApi', {
  ...api,
  onOpenFile(callback: (path: string) => void) {
    const receive = (_event: unknown, path: string) => callback(path)
    ipcRenderer.on('studio:openFile', receive)
    return () => ipcRenderer.off('studio:openFile', receive)
  },
  ready: () => ipcRenderer.send('studio:ready'),
})
