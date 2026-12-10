const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('board', {
  // Send a command to the Go backend; rejects with the backend's error message.
  backend: (cmd, args) => ipcRenderer.invoke('backend', cmd, args),
  onEvent: (handler) => ipcRenderer.on('backend-event', (_e, event, data) => handler(event, data)),
  // A command from the application menu.
  onMenu: (handler) => ipcRenderer.on('menu', (_e, cmd, arg) => handler(cmd, arg)),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  engines: {
    list: () => ipcRenderer.invoke('engines:list'),
    add: () => ipcRenderer.invoke('engines:add'),
    remove: (id) => ipcRenderer.invoke('engines:remove', id),
    clone: (id, name) => ipcRenderer.invoke('engines:clone', id, name),
    addPath: (file) => ipcRenderer.invoke('engines:addPath', file),
    pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
    fileInfo: (id) => ipcRenderer.invoke('engines:fileInfo', id),
    reveal: (id) => ipcRenderer.invoke('engines:reveal', id),
    bench: (id, opts) => ipcRenderer.invoke('engines:bench', id, opts),
    restore: (engine, index) => ipcRenderer.invoke('engines:restore', engine, index),
    update: (id, patch) => ipcRenderer.invoke('engines:update', id, patch),
    probe: (id) => ipcRenderer.invoke('engines:probe', id),
    choosePath: (kind, title) => ipcRenderer.invoke('engines:choosePath', kind, title),
  },
  cpuLoad: () => ipcRenderer.invoke('system:cpu'),
  // Keep the screen on: no screensaver, no display sleep.
  keepAwake: (on) => ipcRenderer.invoke('power:keepAwake', Boolean(on)),
  ai: {
    settings: () => ipcRenderer.invoke('ai:settings'),
    save: (patch) => ipcRenderer.invoke('ai:save', patch),
    models: () => ipcRenderer.invoke('ai:models'),
    annotate: (game) => ipcRenderer.invoke('ai:annotate', game),
    cancel: () => ipcRenderer.invoke('ai:cancel'),
    contextWindow: (model) => ipcRenderer.invoke('ai:contextWindow', model),
    chat: (id, messages, channel, options) => ipcRenderer.invoke('ai:chat', id, messages, channel, options),
    chatCancel: (channel) => ipcRenderer.invoke('ai:chatCancel', channel),
  },
  // Text to speech for the live commentary: OpenAI, Google AI or a server of your own.
  tts: {
    settings: () => ipcRenderer.invoke('tts:settings'),
    save: (patch) => ipcRenderer.invoke('tts:save', patch),
    speak: (text, opts) => ipcRenderer.invoke('tts:speak', text, opts),
    models: () => ipcRenderer.invoke('tts:models'),
    voices: (model) => ipcRenderer.invoke('tts:voices', model),
  },
  // Voice commands: the speech model (downloaded once) and the microphone.
  voice: {
    status: () => ipcRenderer.invoke('voice:status'),
    install: () => ipcRenderer.invoke('voice:install'),
    model: () => ipcRenderer.invoke('voice:model'),
    micAccess: () => ipcRenderer.invoke('voice:micAccess'),
    onProgress: (handler) => {
      const f = (_e, p) => handler(p);
      ipcRenderer.on('voice:progress', f);
      return () => ipcRenderer.removeListener('voice:progress', f);
    },
  },
  loadThemes: () => ipcRenderer.invoke('themes:load'),
  music: {
    chooseFolder: () => ipcRenderer.invoke('music:chooseFolder'),
    list: (folder) => ipcRenderer.invoke('music:list', folder),
    resolve: (url) => ipcRenderer.invoke('music:resolve', url),
  },
  openPgn: () => ipcRenderer.invoke('pgn:open'),
  openEpd: () => ipcRenderer.invoke('epd:open'),
  savePgn: (pgn) => ipcRenderer.invoke('pgn:save', pgn),
  exportPgnPath: (name) => ipcRenderer.invoke('pgn:exportPath', name),
  binpackPath: (from) => ipcRenderer.invoke('binpack:savePath', from),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  tournament: {
    defaultPgn: (a, b) => ipcRenderer.invoke('tournament:defaultPgn', a, b),
    choosePgn: (current) => ipcRenderer.invoke('tournament:choosePgn', current),
    chooseOpenings: () => ipcRenderer.invoke('tournament:chooseOpenings'),
    report: (theme) => ipcRenderer.invoke('tournament:report', theme),
    openReport: (file) => ipcRenderer.invoke('tournament:openReport', file),
    showFile: (file) => ipcRenderer.invoke('tournament:showFile', file),
    saveReport: (file) => ipcRenderer.invoke('tournament:saveReport', file),
  },
  database: {
    settings: () => ipcRenderer.invoke('database:settings'),
    save: (patch) => ipcRenderer.invoke('database:save', patch),
    choose: () => ipcRenderer.invoke('database:choose'),
  },
  // Ponder in a browser over Tailscale: on or off, the port, who may sign in.
  web: {
    settings: () => ipcRenderer.invoke('web:settings'),
    save: (patch) => ipcRenderer.invoke('web:save', patch),
  },
  lichess: {
    explorer: (db, fen, opts) => ipcRenderer.invoke('lichess:explorer', db, fen, opts),
    gamePgn: (db, id) => ipcRenderer.invoke('lichess:gamePgn', db, id),
    players: (users, perf) => ipcRenderer.invoke('lichess:players', users, perf),
    puzzle: (kind, opts) => ipcRenderer.invoke('lichess:puzzle', kind, opts),
    choosePuzzleFile: () => ipcRenderer.invoke('puzzles:chooseFile'),
    settings: () => ipcRenderer.invoke('lichess:settings'),
    save: (patch) => ipcRenderer.invoke('lichess:save', patch),
    connect: () => ipcRenderer.invoke('lichess:connect'),
    reloadEngine: (id) => ipcRenderer.invoke('lichess:reloadEngine', id),
    configure: () => ipcRenderer.invoke('lichess:configure'),
    signIn: () => ipcRenderer.invoke('lichess:signIn'),
    signInCancel: () => ipcRenderer.invoke('lichess:signInCancel'),
    signOut: () => ipcRenderer.invoke('lichess:signOut'),
    accountConnect: () => ipcRenderer.invoke('lichess:accountConnect'),
  },
});
