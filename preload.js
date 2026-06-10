'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The only surface the renderer can touch. Mirrors the mock API in app.js.
contextBridge.exposeInMainWorld('claudeAPI', {
  getSnapshot: () => ipcRenderer.invoke('get-snapshot'),
  onSnapshot: (cb) => ipcRenderer.on('snapshot', (_e, data) => cb(data)),
  getState: () => ipcRenderer.invoke('get-state'),
  saveState: (state) => ipcRenderer.invoke('save-state', state),
  setHeight: (px) => ipcRenderer.send('set-height', px),
  // preferences (settings UI)
  getPrefs: () => ipcRenderer.invoke('get-prefs'),
  setPref: (key, value) => ipcRenderer.invoke('set-pref', key, value),
  onPrefs: (cb) => ipcRenderer.on('prefs', (_e, prefs) => cb(prefs)),
  onOpenSettings: (cb) => ipcRenderer.on('open-settings', () => cb()),
  onLaunchPeek: (cb) => ipcRenderer.on('launch-peek', () => cb()),
  // focus the Claude app for a session; usage/activity stats
  focusSession: (sessionId) => ipcRenderer.send('focus-session', sessionId),
  getUsage: (days) => ipcRenderer.invoke('get-usage', days),
});
