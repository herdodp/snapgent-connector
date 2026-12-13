// SPDX-License-Identifier: GPL-3.0-or-later
// Snapgent standalone app - main process.
// The bridge is built in: BridgeCore talks MCP over stdio to the app's own child
// process (vscode_mcp.exe). No port, no WebSocket, nothing outside the app can connect.
const { app, BrowserWindow, BrowserView, ipcMain, dialog, session, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");
const { BridgeCore, VERSION } = require("./bridge-core");

const START_URL = "https://claude.ai/";
const TOP_BAR_H = 44;

// Never let the renderer be throttled when the window is minimised or covered.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-background-timer-throttling");

let win = null;
let view = null; // the AI site
const previewViews = new Map(); // tabId -> BrowserView
let settingsOpen = false;
let sidebarOpen = false;
let activeSidebarTabId = null;
let activeSidebarTabType = null; // "files" | "terminal" | "browser"
let sidebarWidth = 380;
const termProcs = new Map(); // tabId -> ChildProcess
let termCwd = "";

// ---------------------------------------------------------------- data dir
const DATA_DIR = path.join(app.getPath("userData"), "snapgent-data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const STORE_FILE = path.join(DATA_DIR, "storage.json");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch { return fallback; }
}
function writeJson(file, value) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf-8");
  fs.renameSync(tmp, tmp.slice(0, -4));
}

let store = readJson(STORE_FILE, {});
let history = readJson(HISTORY_FILE, []);
let workspace = store.__workspace || "";
if (!Array.isArray(store.__profiles) || !store.__profiles.length) {
  store.__profiles = [{ id: "default", name: "Default", url: START_URL }];
}
let profiles = store.__profiles;
let activeProfileId = profiles.some((p) => p.id === store.__activeProfileId) ? store.__activeProfileId : profiles[0].id;

// ---------------------------------------------------------------- built-in bridge
function binPath(name) {
  const packaged = path.join(process.resourcesPath || "", "bin", name);
  const dev = path.join(__dirname, "..", "bin", name);
  return fs.existsSync(packaged) ? packaged : dev;
}

function pythonCommand() {
  if (process.env.PYTHON) return process.env.PYTHON;
  for (const p of ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]) {
    if (fs.existsSync(p)) return p;
  }
  return "python3";
}

function mcpConfig() {
  const exe = binPath("vscode_mcp.exe");
  if (process.platform === "win32" && fs.existsSync(exe)) {
    return {
      vscode: { command: exe, args: [], env: { ZS_WORKSPACE: workspace }, cwd: workspace || DATA_DIR },
    };
  }
  const pyScript = path.join(__dirname, "..", "mcp", "vscode_mcp.py");
  return {
    vscode: { command: pythonCommand(), args: [pyScript], env: { ZS_WORKSPACE: workspace }, cwd: workspace || DATA_DIR },
  };
}

function logLine(m) {
  try { fs.appendFileSync(path.join(DATA_DIR, "app.log"), new Date().toISOString() + " " + m + "\n"); } catch {}
}

// Crash diagnostics: everything below is written to snapgent-data/app.log
process.on("uncaughtException", (e) => logLine("uncaughtException: " + ((e && e.stack) || e)));
process.on("unhandledRejection", (e) => logLine("unhandledRejection: " + ((e && e.stack) || e)));
app.on("render-process-gone", (_e, wc, d) => logLine("render-process-gone: " + JSON.stringify(d) + " url=" + (wc && !wc.isDestroyed() ? wc.getURL() : "?")));
app.on("child-process-gone", (_e, d) => logLine("child-process-gone: " + JSON.stringify(d)));

const core = new BridgeCore({ log: logLine, onChange: () => broadcastStatus() });

function statusObj() {
  return {
    type: "zs-status", connected: true, mcpAlive: core.mcpAlive(), bridgeVersion: VERSION,
    studio: null, studioApp: null, studioProc: null,
    tools: core.catalog.length, servers: core.serverStatus(),
  };
}
function broadcastStatus() {
  if (view && !view.webContents.isDestroyed()) view.webContents.send("zs:push", statusObj());
}

// Same message contract as extension background.js
async function handleRuntimeMessage(msg) {
  switch (msg.type) {
    case "status": return statusObj();
    case "list_tools": return { ok: true, tools: core.catalog };
    case "call_tool": return core.callTool(msg);
    case "restart_mcp": {
      const r = await core.restart(mcpConfig());
      return { ...r, tools: core.catalog, servers: core.serverStatus() };
    }
    case "reconnect": return { ok: true };
    default: return { ok: false, error: "unknown message" };
  }
}

// Only the main frame of an allow-listed provider host may talk to the bridge.
const PROVIDER_HOSTS = new Set([
  "chat.deepseek.com", "chatgpt.com", "chat.openai.com", "claude.ai", "gemini.google.com",
  "www.kimi.ai", "kimi.ai", "chat.z.ai", "chat.qwen.ai", "coder.qwen.ai", "arena.ai", "www.meta.ai",
  "meta.ai", "ptero.pro", "grok.com", "chat.mistral.ai",
]);
function trustedSender(e) {
  try {
    if (!view || e.sender !== view.webContents) return false;
    if (e.senderFrame && e.senderFrame !== view.webContents.mainFrame) return false;
    const u = new URL(e.senderFrame ? e.senderFrame.url : view.webContents.getURL());
    return u.protocol === "https:" && PROVIDER_HOSTS.has(u.hostname);
  } catch { return false; }
}
// add_server/remove_server do not exist in the built-in bridge: pages can never
// make the app launch arbitrary programs.
const ALLOWED_RUNTIME = new Set(["status", "list_tools", "call_tool", "restart_mcp", "reconnect"]);

ipcMain.handle("zs:runtime", (e, msg) => {
  if (!trustedSender(e)) return { ok: false, error: "untrusted sender" };
  if (!msg || typeof msg !== "object" || !ALLOWED_RUNTIME.has(msg.type)) return { ok: false, error: "message not allowed" };
  if (msg.type === "call_tool") {
    if (typeof msg.name !== "string" || (msg.server && msg.server !== "vscode")) return { ok: false, error: "tool not allowed" };
    msg = { ...msg, server: "vscode" };
  }
  return handleRuntimeMessage(msg);
});
ipcMain.handle("zs:storage-get", (e, keys) => {
  if (!trustedSender(e)) return {};
  if (keys == null) return Object.fromEntries(Object.entries(store).filter(([k]) => !k.startsWith("__")));
  const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
  const out = {};
  for (const k of list) if (!String(k).startsWith("__") && k in store) out[k] = store[k];
  return out;
});
ipcMain.handle("zs:storage-set", (e, items) => {
  if (!trustedSender(e)) return false;
  if (!items || typeof items !== "object") return false;
  // Keys starting with "__" are app-internal (workspace, last URL); pages may not write them.
  for (const [k, v] of Object.entries(items)) {
    if (k.startsWith("__")) continue;
    store[k] = v;
  }
  writeJson(STORE_FILE, store);
  return true;
});

// Real (trusted) Enter keypress for Gemini, whose composer ignores synthetic
// key/click events. Restricted to the trusted sender on gemini.google.com and
// it can only press Enter: no arbitrary key or text is accepted from the page.
ipcMain.handle("zs:native-enter", (e) => {
  if (!trustedSender(e)) return false;
  try {
    const wc = view.webContents;
    if (new URL(wc.getURL()).hostname !== "gemini.google.com") return false;
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    wc.sendInputEvent({ type: "char", keyCode: "Enter" });
    wc.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    return true;
  } catch { return false; }
});

// ---------------------------------------------------------------- history / toolbar
function addHistory(url, title) {
  if (!/^https?:/.test(url)) return;
  history = history.filter((h) => h.url !== url);
  history.unshift({ url, title: title || url, at: Date.now() });
  history = history.slice(0, 500);
  writeJson(HISTORY_FILE, history);
  if (win && !win.isDestroyed()) win.webContents.send("app:history", history);
}
ipcMain.handle("app:get-history", () => history);
ipcMain.handle("app:clear-history", () => { history = []; writeJson(HISTORY_FILE, history); return true; });
ipcMain.handle("app:navigate", (_e, url) => { if (view && /^https?:\/\//i.test(String(url))) view.webContents.loadURL(url); });
ipcMain.handle("app:back", () => { if (view && view.webContents.canGoBack()) view.webContents.goBack(); });
ipcMain.handle("app:forward", () => { if (view && view.webContents.canGoForward()) view.webContents.goForward(); });
ipcMain.handle("app:reload", () => { if (view) view.webContents.reload(); });
ipcMain.handle("app:get-workspace", () => workspace);
ipcMain.handle("app:pick-workspace", async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory"], title: "Choose the project folder" });
  if (r.canceled || !r.filePaths[0]) return workspace;
  workspace = r.filePaths[0];
  termCwd = workspace;
  sidebarOpen = true;
  store.__workspace = workspace; writeJson(STORE_FILE, store);
  core.restart(mcpConfig());
  layout();
  win.webContents.send("app:workspace", workspace);
  win.webContents.send("term:cwd", termCwd);
  return workspace;
});

const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "__pycache__", ".venv", "venv"]);

function collectFiles(base, root, out, depth) {
  if (depth > 4 || out.length >= 500) return;
  let entries;
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const ent of entries) {
    if (IGNORED_DIRS.has(ent.name)) continue;
    const full = path.join(base, ent.name);
    const rel = path.relative(root, full).replace(/\\/g, "/");
    const isDir = ent.isDirectory();
    out.push({ path: rel, name: ent.name, depth, isDir });
    if (isDir) collectFiles(full, root, out, depth + 1);
  }
}

ipcMain.handle("app:list-files", () => {
  if (!workspace || !fs.existsSync(workspace)) return [];
  const out = [];
  collectFiles(workspace, workspace, out, 0);
  return out;
});

ipcMain.handle("app:toggle-sidebar", () => {
  sidebarOpen = !sidebarOpen;
  layout();
  return sidebarOpen;
});

ipcMain.handle("app:set-sidebar-width", (_e, width) => {
  const [w] = win ? win.getContentSize() : [1280];
  const maxW = Math.max(260, Math.floor(w * 0.75));
  sidebarWidth = Math.max(240, Math.min(maxW, Math.round(Number(width) || 380)));
  layout();
  return sidebarWidth;
});

ipcMain.handle("app:set-active-sidebar-tab", (_e, tabId, type) => {
  sidebarOpen = true;
  activeSidebarTabId = tabId || null;
  activeSidebarTabType = type || null;
  if (type === "terminal" && tabId && !termProcs.has(tabId)) startPty(tabId);
  if (type === "browser" && tabId && !previewViews.has(tabId)) ensurePreviewView(tabId, "http://localhost:3000");
  layout();
  return { open: sidebarOpen, tabId: activeSidebarTabId, type: activeSidebarTabType };
});

function ensurePreviewView(tabId, initialUrl) {
  if (!win || previewViews.has(tabId)) return;
  const pv = new BrowserView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  previewViews.set(tabId, pv);
  win.addBrowserView(pv);
  pv.webContents.on("did-navigate", (_e, url) => {
    if (win && !url.startsWith("data:")) win.webContents.send("app:preview-url", { tabId, url });
  });
  pv.webContents.on("did-fail-load", (_e, errorCode, errorDesc, validatedURL) => {
    if (errorCode === -3) return;
    const html = `<!doctype html><html><body style="margin:0;padding:20px;background:#09090b;color:#e4e4e7;font:13px system-ui,sans-serif;">
      <h3 style="margin:0 0 8px;color:#facc15;">Cannot load page</h3>
      <div style="opacity:.8;word-break:break-all;">${String(validatedURL || "").replace(/</g, "&lt;")}</div>
      <div style="margin-top:8px;opacity:.6;font-size:12px;">${String(errorDesc || "")} (${errorCode})</div>
    </body></html>`;
    pv.webContents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  });
  pv.webContents.loadURL(initialUrl || "http://localhost:3000");
}

ipcMain.handle("app:preview-navigate", (_e, tabId, url) => {
  const raw = String(url || "").trim();
  if (!raw || !tabId) return "";
  const target = /^https?:\/\//i.test(raw)
    ? raw
    : /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(raw)
      ? `http://${raw}`
      : `https://${raw}`;
  if (!previewViews.has(tabId)) ensurePreviewView(tabId, target);
  else previewViews.get(tabId).webContents.loadURL(target);
  layout();
  return target;
});

ipcMain.handle("app:preview-reload", (_e, tabId) => {
  const pv = previewViews.get(tabId);
  if (pv) pv.webContents.reload();
});

ipcMain.handle("app:preview-close", (_e, tabId) => {
  const pv = previewViews.get(tabId);
  if (pv) {
    try { if (win) win.removeBrowserView(pv); } catch {}
    try { pv.webContents.destroy(); } catch {}
    previewViews.delete(tabId);
  }
  return true;
});

// ---------------------------------------------------------------- in-app terminal
function getTermCwd() {
  if (termCwd && fs.existsSync(termCwd)) return termCwd;
  if (workspace && fs.existsSync(workspace)) { termCwd = workspace; return termCwd; }
  termCwd = os.homedir();
  return termCwd;
}

function sendTerm(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function startPty(tabId) {
  const old = termProcs.get(tabId);
  if (old && !old.killed) {
    try { old.kill(); } catch {}
  }
  const cwd = getTermCwd();
  sendTerm("term:cwd", cwd);

  if (process.platform === "win32") {
    const child = spawn("cmd.exe", [], { cwd, env: process.env });
    termProcs.set(tabId, child);
    child.stdout.on("data", (d) => sendTerm("term:data", { tabId, data: d.toString("utf-8") }));
    child.stderr.on("data", (d) => sendTerm("term:data", { tabId, data: d.toString("utf-8") }));
    child.on("close", () => { if (termProcs.get(tabId) === child) termProcs.delete(tabId); });
    return;
  }

  const helper = path.join(__dirname, "pty_helper.py");
  const child = spawn(pythonCommand(), ["-u", helper], { cwd, env: process.env });
  termProcs.set(tabId, child);
  child.stdout.on("data", (d) => sendTerm("term:data", { tabId, data: d.toString("utf-8") }));
  child.stderr.on("data", (d) => sendTerm("term:data", { tabId, data: d.toString("utf-8") }));
  child.on("close", () => { if (termProcs.get(tabId) === child) termProcs.delete(tabId); });
}

ipcMain.handle("app:term-cwd", () => getTermCwd());

ipcMain.handle("app:term-restart", (_e, tabId) => {
  if (tabId) startPty(tabId);
  return true;
});

ipcMain.handle("app:term-close", (_e, tabId) => {
  const proc = termProcs.get(tabId);
  if (proc && !proc.killed) {
    try { proc.kill(); } catch {}
  }
  termProcs.delete(tabId);
  return true;
});

ipcMain.handle("app:term-write", (_e, tabId, data) => {
  if (!tabId) return false;
  if (!termProcs.has(tabId)) startPty(tabId);
  const proc = termProcs.get(tabId);
  if (!proc || !proc.stdin.writable) return false;
  if (process.platform === "win32") {
    proc.stdin.write(String(data || ""));
  } else {
    proc.stdin.write(JSON.stringify({ t: "d", d: String(data || "") }) + "\n");
  }
  return true;
});

ipcMain.handle("app:term-resize", (_e, tabId, cols, rows) => {
  const proc = termProcs.get(tabId);
  if (!proc || proc.killed || process.platform === "win32") return false;
  if (proc.stdin.writable) {
    proc.stdin.write(JSON.stringify({ t: "r", c: cols, r: rows }) + "\n");
  }
  return true;
});

// ---------------------------------------------------------------- profiles
function getActiveProfile() {
  return profiles.find((p) => p.id === activeProfileId) || profiles[0];
}

function saveProfiles() {
  store.__profiles = profiles;
  store.__activeProfileId = activeProfileId;
  writeJson(STORE_FILE, store);
}

ipcMain.handle("app:get-profiles", () => ({ profiles, activeProfileId }));

ipcMain.handle("app:switch-profile", (_e, profileId) => {
  const target = profiles.find((p) => p.id === profileId);
  if (!target) return { profiles, activeProfileId };
  activeProfileId = target.id;
  saveProfiles();
  mountProfileView(target);
  return { profiles, activeProfileId };
});

ipcMain.handle("app:add-profile", (_e, name, url) => {
  const cleanName = String(name || "").trim();
  const cleanUrl = String(url || "").trim() || START_URL;
  if (!cleanName) return { profiles, activeProfileId };
  const base = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "profile";
  let id = base;
  let idx = 2;
  while (profiles.some((p) => p.id === id)) {
    id = `${base}-${idx++}`;
  }
  profiles.push({ id, name: cleanName, url: /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `https://${cleanUrl}` });
  saveProfiles();
  return { profiles, activeProfileId };
});

ipcMain.handle("app:delete-profile", (_e, profileId) => {
  if (profiles.length <= 1) return { profiles, activeProfileId };
  profiles = profiles.filter((p) => p.id !== profileId);
  if (activeProfileId === profileId) {
    activeProfileId = profiles[0].id;
    mountProfileView(profiles[0]);
  }
  saveProfiles();
  return { profiles, activeProfileId };
});

ipcMain.handle("app:set-settings-open", (_e, open) => {
  settingsOpen = Boolean(open);
  layout();
  return settingsOpen;
});

// ---------------------------------------------------------------- window
function layout() {
  if (!win || !view) return;
  if (settingsOpen) {
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    for (const pv of previewViews.values()) pv.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    return;
  }
  const [w, h] = win.getContentSize();
  const right = sidebarOpen ? Math.min(sidebarWidth, Math.floor(w * 0.75)) : 0;
  view.setBounds({ x: 0, y: TOP_BAR_H, width: Math.max(0, w - right), height: Math.max(0, h - TOP_BAR_H) });
  for (const [tabId, pv] of previewViews.entries()) {
    if (sidebarOpen && activeSidebarTabType === "browser" && activeSidebarTabId === tabId) {
      const topOffset = TOP_BAR_H + 72;
      pv.setBounds({ x: Math.max(0, w - right), y: topOffset, width: right, height: Math.max(0, h - topOffset) });
      try { win.setTopBrowserView(pv); } catch {}
    } else {
      pv.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    }
  }
}

function mountProfileView(profile) {
  if (!win) return;
  if (view) {
    try { win.removeBrowserView(view); } catch {}
    try { view.webContents.destroy(); } catch {}
    view = null;
  }

  const partition = `persist:profile-${profile.id}`;
  view = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false, // content scripts must share the page's DOM
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      partition, // isolated session per profile
    },
  });
  win.addBrowserView(view);
  layout();

  view.webContents.on("did-navigate", (_e, url) => {
    addHistory(url, view.webContents.getTitle());
    profile.lastUrl = url;
    saveProfiles();
    if (win) win.webContents.send("app:url", url);
  });
  view.webContents.on("did-navigate-in-page", (_e, url) => { if (win) win.webContents.send("app:url", url); });
  view.webContents.on("page-title-updated", (_e, title) => addHistory(view.webContents.getURL(), title));
  // Login popups (Sign in with Google) need a real child window so window.opener works.
  view.webContents.setWindowOpenHandler(({ url }) => {
    let host = "";
    try { host = new URL(url).hostname; } catch {}
    if (host === "accounts.google.com") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 500, height: 680, parent: win, title: "Sign in",
          webPreferences: { partition, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) view.webContents.loadURL(url);
    return { action: "deny" };
  });

  // Google refuses sign-in from embedded browsers that announce "Electron" in the user agent.
  const ua = view.webContents.getUserAgent().replace(/\sElectron\/\S+/, "").replace(/\ssnapgent-app\/\S+/, "");
  view.webContents.setUserAgent(ua);
  session.fromPartition(partition).setUserAgent(ua);

  let startUrl = profile.url || START_URL;
  try {
    const u = new URL(profile.lastUrl || "");
    if (u.protocol === "https:" && PROVIDER_HOSTS.has(u.hostname)) startUrl = u.href;
  } catch {}
  view.webContents.loadURL(startUrl);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, title: "Snapgent",
    webPreferences: { preload: path.join(__dirname, "toolbar-preload.js"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, "toolbar.html"));
  win.on("resize", layout);
  win.on("closed", () => { win = null; view = null; previewViews.clear(); });

  mountProfileView(getActiveProfile());
}

function buildAppMenu() {
  const navTo = (url) => { if (view) view.webContents.loadURL(url); };
  const send = (ch, arg) => { if (win && !win.isDestroyed()) win.webContents.send(ch, arg); };
  const template = [
    ...(process.platform === "darwin" ? [{
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings...", accelerator: "CmdOrCtrl+,", click: () => send("app:toggle-settings") },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    }] : []),
    {
      label: "File",
      submenu: [
        { label: "Open Project Folder...", accelerator: "CmdOrCtrl+O", click: () => send("app:pick-workspace-ui") },
        ...(process.platform === "darwin" ? [] : [{ type: "separator" }, { role: "quit" }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
      ],
    },
    {
      label: "Navigate",
      submenu: [
        { label: "Back", accelerator: "CmdOrCtrl+[", click: () => { if (view && view.webContents.canGoBack()) view.webContents.goBack(); } },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => { if (view && view.webContents.canGoForward()) view.webContents.goForward(); } },
        { label: "Reload AI Chat", accelerator: "CmdOrCtrl+R", click: () => { if (view) view.webContents.reload(); } },
        { label: "Reload Preview Browser", accelerator: "CmdOrCtrl+Shift+R", click: () => { const pv = previewViews.get(activeSidebarTabId); if (pv) pv.webContents.reload(); } },
        { type: "separator" },
        { label: "Claude", click: () => navTo("https://claude.ai/") },
        { label: "ChatGPT", click: () => navTo("https://chatgpt.com/") },
        { label: "Gemini", click: () => navTo("https://gemini.google.com/") },
        { label: "DeepSeek", click: () => navTo("https://chat.deepseek.com/") },
        { label: "Grok", click: () => navTo("https://grok.com/") },
        { label: "Qwen", click: () => navTo("https://chat.qwen.ai/") },
        { label: "Kimi", click: () => navTo("https://kimi.ai/") },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: () => send("app:toggle-sidebar-ui") },
        { label: "Files Tab", accelerator: "CmdOrCtrl+1", click: () => send("app:open-sidebar-tab", "files") },
        { label: "Terminal Tab", accelerator: "CmdOrCtrl+J", click: () => send("app:open-sidebar-tab", "terminal") },
        { label: "Browser Tab", accelerator: "CmdOrCtrl+3", click: () => send("app:open-sidebar-tab", "browser") },
        { type: "separator" },
        { label: "History", accelerator: "CmdOrCtrl+Y", click: () => send("app:toggle-history") },
        { label: "Settings", accelerator: "CmdOrCtrl+,", click: () => send("app:toggle-settings") },
        { type: "separator" },
        { role: "toggleDevTools" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  buildAppMenu();
  createWindow();
  core.start(mcpConfig()).then(broadcastStatus);
});

app.on("before-quit", () => {
  for (const proc of termProcs.values()) {
    if (proc && !proc.killed) { try { proc.kill("SIGINT"); } catch {} }
  }
  termProcs.clear();
  core.stop();
});
app.on("window-all-closed", () => app.quit());
