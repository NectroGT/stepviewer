// Runs before the viewer page loads. Gives the page two things only: a way to receive files the
// desktop app opened for it (double-clicked in Windows, or chosen with File > Open), and a way to
// have a Siemens NX .prt converted to STEP (main.js runs cadmpeg on it).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  // ArrayBuffer of the .prt (and its file name, used as the part name) in;
  // { data: STEP bytes, incomplete } or { error } out
  convertPrt: (data, name) => ipcRenderer.invoke("convert-prt", data, String(name || "")),
  onOpenFiles: (callback) => {
    ipcRenderer.on("open-files", (_event, files) => callback(files));
    ipcRenderer.send("viewer-ready"); // now listening: the app can send files waiting to be opened
  },
});
