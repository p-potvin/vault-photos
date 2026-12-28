'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    getSettings: () => ipcRenderer.invoke('settings:get'),
    saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
    photosGet: (route, params) => ipcRenderer.invoke('gateway:get', route, params),
    photosRequest: (gallery, id, body) => ipcRenderer.invoke('gateway:request', gallery, id, body),
    recognize: (gallery, pixels) => ipcRenderer.invoke('gateway:recognize', gallery, pixels),
    convertedPhoto: file => ipcRenderer.invoke('gateway:image', file),
    photoViewed: photo => ipcRenderer.invoke('photo:viewed', photo),
    allowedPhotos: files => ipcRenderer.invoke('photos:allowed', files),
    photosFolders: roots => ipcRenderer.invoke('folder:list', roots),
    scanPhotos: (roots, showAll) => ipcRenderer.invoke('folder:scan', roots, showAll),
    chooseFolder: () => ipcRenderer.invoke('folder:choose'),
    choosePhoto: () => ipcRenderer.invoke('photo:choose'),
    showInFolder: file => ipcRenderer.invoke('file:show', file),
    deleteItem: file => ipcRenderer.invoke('file:delete', file),
    deleteItems: files => ipcRenderer.invoke('file:delete-many', files),
    saveEditedImage: data => ipcRenderer.invoke('file:save', data),
    enhanceImageRealESRGAN: file => ipcRenderer.invoke('image:enhance', file, 'upscale'),
    enhanceImageMagick: (file, operation) => ipcRenderer.invoke('image:enhance', file, operation),
    listFonts: () => ipcRenderer.invoke('fonts:list'),
    editorFormats: () => ipcRenderer.invoke('editor:formats'),
    editorOpenDialog: opts => ipcRenderer.invoke('editor:open-dialog', opts),
    editorReadFile: (filePath, opts) => ipcRenderer.invoke('editor:read-file', filePath, opts),
    editorExportDialog: payload => ipcRenderer.invoke('editor:export-dialog', payload),
    editorExportFile: payload => ipcRenderer.invoke('editor:export-file', payload),
    editorLoadLutDialog: () => ipcRenderer.invoke('editor:load-lut-dialog'),
    editorColorProfile: (action, payload) => ipcRenderer.invoke('editor:color-profile', action, payload),
    editorClipboardWrite: png => ipcRenderer.invoke('editor:clipboard-write', png),
    editorClipboardRead: () => ipcRenderer.invoke('editor:clipboard-read'),
    aiStatus: () => ipcRenderer.invoke('ai:status'),
    aiModels: () => ipcRenderer.invoke('ai:models'),
    aiRun: payload => ipcRenderer.invoke('ai:run', payload),
    aiCancel: jobId => ipcRenderer.invoke('ai:cancel', jobId),
    aiUnload: () => ipcRenderer.invoke('ai:unload'),
    onAiProgress: callback => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on('ai:progress', listener);
        return () => ipcRenderer.removeListener('ai:progress', listener);
    },
    onCloseRequested: callback => { ipcRenderer.on('app:close-requested', () => callback()); },
    closeWindow: () => ipcRenderer.send('app:close'),
    setOverlay: surface => ipcRenderer.send('window:overlay', surface),
    raggaeUrl: process.env.RAGGAE_URL || 'http://127.0.0.1:8750',
});
