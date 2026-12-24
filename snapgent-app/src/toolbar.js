// SPDX-License-Identifier: GPL-3.0-or-later
// Toolbar logic. No inline script (strict CSP). All history text is rendered via textContent.
const $ = (id) => document.getElementById(id);
const panel = $("panel");
const list = $("list");

function renderHistory(items) {
  list.textContent = "";
  if (!items || !items.length) {
    const empty = document.createElement("div");
    empty.className = "item";
    empty.textContent = "No history yet.";
    list.appendChild(empty);
    return;
  }
  for (const h of items) {
    const row = document.createElement("div");
    row.className = "item";
    const t = document.createElement("div");
    t.className = "t";
    t.textContent = h.title || h.url;
    const u = document.createElement("div");
    u.className = "u";
    u.textContent = h.url;
    row.append(t, u);
    row.addEventListener("click", () => {
      window.app.navigate(h.url);
      panel.classList.remove("open");
    });
    list.appendChild(row);
  }
}

function setWorkspace(p) {
  const btn = $("ws");
  if (p) {
    const name = p.split(/[\\/]/).filter(Boolean).pop() || p;
    btn.textContent = "Folder: " + name;
    btn.title = p;
  } else {
    btn.textContent = "Folder: none";
    btn.title = "Choose the project folder the agent works in";
  }
}

$("ws").addEventListener("click", async () => {
  const p = await window.app.pickWorkspace();
  setWorkspace(p);
  if (p) {
    const existingFiles = tabs.find((t) => t.type === "files");
    if (existingFiles) await activateTab(existingFiles.id);
    else await createTab("files");
  }
});
$("clear").addEventListener("click", async () => {
  await window.app.clearHistory();
  renderHistory([]);
});

window.app.onHistory((h) => { if (panel.classList.contains("open")) renderHistory(h); });
window.app.onWorkspace((p) => {
  setWorkspace(p);
  if (p && sidebarEl.classList.contains("open")) refreshAllFilesTabs();
});
window.app.getWorkspace().then(setWorkspace);

// ---------------------------------------------------------------- dynamic right sidebar tabs
const sidebarEl = $("sidebar");
const filesBtn = $("files-btn");
const tabStrip = $("tab-strip");
const sidebarPanes = $("sidebar-panes");
const addTabBtn = $("add-tab-btn");
const addTabMenu = $("add-tab-menu");

let tabSeq = 0;
const tabs = []; // { id, type, title, paneEl, term?, fitAddon?, urlInput?, fileListEl?, filesRootEl?, cwdEl? }
let activeTabId = null;
let currentCwd = "~";

function renderTabStrip() {
  tabStrip.textContent = "";
  for (const t of tabs) {
    const el = document.createElement("div");
    el.className = "dyn-tab" + (t.id === activeTabId ? " active" : "");
    const label = document.createElement("span");
    label.textContent = t.title;
    const closeX = document.createElement("span");
    closeX.className = "close-x";
    closeX.textContent = "✕";
    closeX.title = "Close tab";
    closeX.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(t.id);
    });
    el.append(label, closeX);
    el.addEventListener("click", () => activateTab(t.id));
    tabStrip.appendChild(el);
  }
}

async function refreshFilesTab(tab) {
  const ws = await window.app.getWorkspace();
  tab.filesRootEl.textContent = ws || "No folder selected";
  tab.filesRootEl.title = ws || "";
  const files = await window.app.listFiles();
  tab.fileListEl.textContent = "";
  if (!files.length) {
    const empty = document.createElement("div");
    empty.className = "file-row dir";
    empty.textContent = "No folder selected or empty.";
    tab.fileListEl.appendChild(empty);
    return;
  }
  for (const f of files) {
    const row = document.createElement("div");
    row.className = "file-row" + (f.isDir ? " dir" : "");
    row.style.paddingLeft = `${8 + f.depth * 12}px`;
    row.textContent = (f.isDir ? "📁 " : "📄 ") + f.name;
    row.title = f.path;
    tab.fileListEl.appendChild(row);
  }
}

function refreshAllFilesTabs() {
  for (const t of tabs) {
    if (t.type === "files") refreshFilesTab(t);
  }
}

function fitActiveTerminal() {
  if (!sidebarEl.classList.contains("open")) return;
  const t = tabs.find((x) => x.id === activeTabId);
  if (!t || t.type !== "terminal") return;
  try {
    t.fitAddon.fit();
    window.app.termResize(t.id, t.term.cols, t.term.rows);
  } catch {}
}

async function createTab(type) {
  const id = `${type}-${++tabSeq}`;
  const countOfType = tabs.filter((t) => t.type === type).length + 1;
  const baseTitle = type === "files" ? "Files" : type === "terminal" ? "Terminal" : "Browser";
  const title = countOfType > 1 ? `${baseTitle} ${countOfType}` : baseTitle;

  const paneEl = document.createElement("div");
  paneEl.className = "tab-pane";
  const tab = { id, type, title, paneEl };

  if (type === "files") {
    const bar = document.createElement("div");
    bar.id = "files-bar";
    const rootSpan = document.createElement("span");
    rootSpan.textContent = "No folder";
    const refBtn = document.createElement("button");
    refBtn.textContent = "↻";
    refBtn.title = "Refresh file list";
    refBtn.addEventListener("click", () => refreshFilesTab(tab));
    bar.append(rootSpan, refBtn);
    const listEl = document.createElement("div");
    listEl.className = "file-list";
    paneEl.append(bar, listEl);
    tab.filesRootEl = rootSpan;
    tab.fileListEl = listEl;
  } else if (type === "terminal") {
    const head = document.createElement("div");
    head.className = "term-head";
    const cwdEl = document.createElement("span");
    cwdEl.className = "term-cwd";
    cwdEl.textContent = currentCwd;
    const restartBtn = document.createElement("button");
    restartBtn.textContent = "Restart";
    const clearBtn = document.createElement("button");
    clearBtn.textContent = "Clear";
    head.append(cwdEl, restartBtn, clearBtn);

    const box = document.createElement("div");
    box.className = "xterm-box";
    paneEl.append(head, box);

    const term = new window.Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: { background: "#09090b", foreground: "#e4e4e7", cursor: "#facc15" },
    });
    const fitAddon = new window.FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    term.open(box);
    term.onData((data) => window.app.termWrite(id, data));

    clearBtn.addEventListener("click", () => { term.clear(); term.focus(); });
    restartBtn.addEventListener("click", async () => {
      term.reset();
      await window.app.termRestart(id);
      fitActiveTerminal();
      term.focus();
    });

    tab.term = term;
    tab.fitAddon = fitAddon;
    tab.cwdEl = cwdEl;
  } else if (type === "browser") {
    const bar = document.createElement("div");
    bar.className = "preview-bar";
    const urlIn = document.createElement("input");
    urlIn.className = "preview-url";
    urlIn.type = "text";
    urlIn.spellcheck = false;
    urlIn.value = "http://localhost:3000";
    const goBtn = document.createElement("button");
    goBtn.textContent = "Go";
    const relBtn = document.createElement("button");
    relBtn.textContent = "↻";
    relBtn.title = "Reload";
    bar.append(urlIn, goBtn, relBtn);
    paneEl.append(bar);

    goBtn.addEventListener("click", () => window.app.previewNavigate(id, urlIn.value));
    relBtn.addEventListener("click", () => window.app.previewReload(id));
    urlIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") window.app.previewNavigate(id, urlIn.value);
    });
    tab.urlInput = urlIn;
  }

  sidebarPanes.appendChild(paneEl);
  tabs.push(tab);
  await activateTab(id);
  return tab;
}

async function activateTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  activeTabId = id;
  sidebarEl.classList.add("open");
  filesBtn.classList.add("active");
  for (const t of tabs) {
    t.paneEl.classList.toggle("active", t.id === id);
  }
  renderTabStrip();
  await window.app.setActiveSidebarTab(tab.id, tab.type);
  if (tab.type === "files") await refreshFilesTab(tab);
  if (tab.type === "terminal") {
    setTimeout(() => {
      fitActiveTerminal();
      tab.term.focus();
    }, 30);
  }
}

async function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = tabs.splice(idx, 1);
  tab.paneEl.remove();
  if (tab.type === "terminal") {
    try { tab.term.dispose(); } catch {}
    await window.app.termClose(id);
  } else if (tab.type === "browser") {
    await window.app.previewClose(id);
  }

  if (!tabs.length) {
    activeTabId = null;
    sidebarEl.classList.remove("open");
    filesBtn.classList.remove("active");
    await window.app.setActiveSidebarTab(null, null);
    await window.app.toggleSidebar();
    renderTabStrip();
    return;
  }
  if (activeTabId === id) {
    const next = tabs[Math.min(idx, tabs.length - 1)];
    await activateTab(next.id);
  } else {
    renderTabStrip();
  }
}

async function toggleSidebar() {
  if (!tabs.length) {
    await createTab("files");
    return;
  }
  const open = await window.app.toggleSidebar();
  sidebarEl.classList.toggle("open", open);
  filesBtn.classList.toggle("active", open);
  if (open) fitActiveTerminal();
}

filesBtn.addEventListener("click", toggleSidebar);
$("sidebar-close").addEventListener("click", toggleSidebar);

addTabBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  addTabMenu.classList.toggle("open");
});
document.addEventListener("click", () => addTabMenu.classList.remove("open"));
for (const btn of addTabMenu.querySelectorAll("button[data-new-type]")) {
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    addTabMenu.classList.remove("open");
    await createTab(btn.dataset.newType);
  });
}

window.app.onPreviewUrl(({ tabId, url }) => {
  const tab = tabs.find((t) => t.id === tabId);
  if (tab && tab.urlInput && document.activeElement !== tab.urlInput) {
    tab.urlInput.value = url;
  }
});

// ---------------------------------------------------------------- sidebar resize
const resizer = $("sidebar-resizer");
let resizing = false;

resizer.addEventListener("mousedown", (e) => {
  e.preventDefault();
  resizing = true;
  resizer.classList.add("dragging");
});

window.addEventListener("mousemove", async (e) => {
  if (!resizing) return;
  const desired = window.innerWidth - e.clientX;
  const clamped = await window.app.setSidebarWidth(desired);
  sidebarEl.style.width = `${clamped}px`;
  fitActiveTerminal();
});

function stopResize() {
  if (!resizing) return;
  resizing = false;
  resizer.classList.remove("dragging");
  fitActiveTerminal();
}

window.addEventListener("mouseup", stopResize);
window.addEventListener("blur", stopResize);

window.app.onToggleHistory(async () => {
  if (!panel.classList.contains("open")) renderHistory(await window.app.getHistory());
  panel.classList.toggle("open");
});
window.app.onToggleSettings(() => setSettingsOpen(!settingsOpen));
window.app.onToggleTerminal(() => toggleTerm());
window.app.onToggleSidebar(async () => applySidebarState(await window.app.toggleSidebar()));
window.app.onOpenSidebarTab(async (tab) => applySidebarState(await window.app.setSidebarTab(tab)));
window.app.onPickWorkspace(() => $("ws").click());

// ---------------------------------------------------------------- multi-profile & settings
const profileSelect = $("profile-select");
const settingsPage = $("settings-page");
const settingsBtn = $("settings-btn");
const settingsProfList = $("settings-prof-list");
let settingsOpen = false;

function renderProfiles(data) {
  const { profiles, activeProfileId } = data;
  profileSelect.textContent = "";
  settingsProfList.textContent = "";

  for (const p of profiles) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    profileSelect.appendChild(opt);

    const row = document.createElement("div");
    row.className = "prof-row";
    const info = document.createElement("div");
    info.className = "info";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = p.name + (p.id === activeProfileId ? " (Active)" : "");
    const url = document.createElement("div");
    url.className = "url";
    url.textContent = p.url;
    info.append(name, url);

    const openBtn = document.createElement("button");
    openBtn.textContent = "Open";
    openBtn.addEventListener("click", async () => {
      renderProfiles(await window.app.switchProfile(p.id));
      await setSettingsOpen(false);
    });

    const delBtn = document.createElement("button");
    delBtn.textContent = "Delete";
    delBtn.disabled = profiles.length <= 1;
    delBtn.addEventListener("click", async () => {
      if (profiles.length <= 1) return;
      renderProfiles(await window.app.deleteProfile(p.id));
    });

    row.append(info, openBtn, delBtn);
    settingsProfList.appendChild(row);
  }
  profileSelect.value = activeProfileId;
}

async function setSettingsOpen(open) {
  settingsOpen = open;
  settingsPage.classList.toggle("open", open);
  settingsBtn.classList.toggle("active", open);
  await window.app.setSettingsOpen(open);
}

profileSelect.addEventListener("change", async () => {
  renderProfiles(await window.app.switchProfile(profileSelect.value));
});
settingsBtn.addEventListener("click", () => setSettingsOpen(!settingsOpen));
$("settings-close").addEventListener("click", () => setSettingsOpen(false));
$("add-prof-btn").addEventListener("click", async () => {
  const name = $("new-prof-name").value.trim();
  const url = $("new-prof-url").value.trim();
  if (!name) return;
  renderProfiles(await window.app.addProfile(name, url));
  $("new-prof-name").value = "";
});

window.app.getProfiles().then(renderProfiles);

window.app.onToggleSettings(() => setSettingsOpen(!settingsOpen));
window.app.onToggleTerminal(async () => {
  const existing = tabs.find((t) => t.type === "terminal");
  if (existing && activeTabId === existing.id && sidebarEl.classList.contains("open")) {
    await toggleSidebar();
  } else if (existing) {
    await activateTab(existing.id);
  } else {
    await createTab("terminal");
  }
});
window.app.onToggleSidebar(toggleSidebar);
window.app.onOpenSidebarTab(async (type) => {
  const existing = tabs.find((t) => t.type === type);
  if (existing) await activateTab(existing.id);
  else await createTab(type);
});
window.app.onPickWorkspace(() => $("ws").click());

window.addEventListener("resize", fitActiveTerminal);
window.app.onTermData(({ tabId, data }) => {
  const tab = tabs.find((t) => t.id === tabId);
  if (tab && tab.term) tab.term.write(data);
});
window.app.onTermCwd((cwd) => {
  currentCwd = cwd || "~";
  for (const t of tabs) {
    if (t.cwdEl) {
      t.cwdEl.textContent = currentCwd;
      t.cwdEl.title = currentCwd;
    }
  }
});
window.app.termCwd().then((cwd) => {
  currentCwd = cwd || "~";
});
