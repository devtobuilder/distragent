// electron/preload.cjs — Safe bridge exposing desktop metadata to Distragent UI
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('distragentDesktop', {
  isDesktopApp: true,
  platform: process.platform,
});
