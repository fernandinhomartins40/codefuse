// Sem build e em CommonJS: preload com sandbox não carrega ESM, e o build:electron do package.json só empacota main e servidor.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("painelApp", {
  escolherPasta: () => ipcRenderer.invoke("escolher-pasta"),
});
