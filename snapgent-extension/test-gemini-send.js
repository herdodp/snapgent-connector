const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const readSource = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8").replace(/\r\n/g, "\n");

function loadGeminiProvider(rel, acceptInput, options = {}) {
  let inputArea = null;
  let hiddenInputArea = null;
  const makeEditor = (visible) => {
    const candidate = {
      text: options.initialText || "",
      closest: (selector) => selector === "input-area-v2"
        ? (visible ? inputArea : hiddenInputArea || inputArea)
        : null,
      focus() {},
      setAttribute() {},
      dispatchEvent() {},
      getClientRects: () => visible ? [{}] : [],
    };
    Object.defineProperty(candidate, "textContent", {
      get() { return this.text; },
    });
    return candidate;
  };
  const editor = makeEditor(true);
  const hiddenEditor = makeEditor(false);
  const editors = options.hiddenFirst ? [hiddenEditor, editor] : [editor];
  editor.dispatchEvent = (event) => {
    if (options.acceptPaste && event.type === "paste") {
      editor.text = event.clipboardData.getData("text/plain");
    }
  };
  let currentIcon = options.icon === undefined ? "arrow_upward" : options.icon;
  const icon = {
    getAttribute: (name) => name === "fonticon" ? currentIcon : null,
    textContent: "",
  };
  let clicked = 0;
  let stopClicks = 0;
  const clickEvents = [];
  let selectionActive = false;
  const sendButton = {
    offsetParent: options.fixedButton ? null : {},
    getClientRects: () => options.hiddenButton ? [] : [{}],
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 40, height: 20 }),
    querySelector: () => icon,
    getAttribute: (name) => name === "aria-label" ? options.label || null : null,
    disabled: false,
    dispatchEvent: (event) => {
      clickEvents.push(event.type);
      return true;
    },
    click: () => {
      clickEvents.push("click");
      if (currentIcon === "stop") {
        stopClicks++;
        currentIcon = "arrow_upward";
      } else {
        clicked++;
      }
    },
  };
  inputArea = {
    querySelectorAll: (selector) => selector === "button" ? [sendButton] : [],
    querySelector: () => null,
  };
  hiddenInputArea = {
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const document = {
    hidden: false,
    querySelectorAll: (selector) => selector === ".ql-editor[contenteditable='true']" || selector === ".ql-editor"
      ? editors
      : [],
    querySelector: (selector) => selector === "input-area-v2"
      ? (options.hiddenAreaFirst ? hiddenInputArea : inputArea)
      : null,
    createRange: () => ({ selectNodeContents() {} }),
    execCommand(command, _showUI, value) {
      if (!acceptInput) return false;
      if (command === "selectAll") {
        selectionActive = true;
        return true;
      }
      if (command === "insertText") {
        if (selectionActive) editor.text = "";
        selectionActive = false;
        editor.text += value;
      }
      if (command === "insertLineBreak") {
        if (selectionActive) editor.text = "";
        selectionActive = false;
        editor.text += "\n";
      }
      if (command === "delete") {
        if (selectionActive) editor.text = "";
        selectionActive = false;
      }
      return true;
    },
  };
  const window = {
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
  };
  let now = options.now === undefined ? 1000 : options.now;
  const testSetTimeout = (callback, ms) => setTimeout(() => {
    now += ms || 0;
    callback();
  }, 0);
  class TestDataTransfer {
    constructor() { this.data = {}; }
    setData(type, value) { this.data[type] = value; }
    getData(type) { return this.data[type] || ""; }
  }
  class TestClipboardEvent {
    constructor(type, init) {
      this.type = type;
      this.clipboardData = init.clipboardData;
    }
  }
  class TestDate extends Date {
    static now() { return now; }
  }
  const TestEvent = function (type, init) {
    this.type = type;
    Object.assign(this, init || {});
  };
  const ctx = vm.createContext({
    console, window, document, navigator: {}, setTimeout: testSetTimeout, clearTimeout,
    Date: TestDate,
    MouseEvent: TestEvent, PointerEvent: TestEvent, KeyboardEvent: TestEvent,
    InputEvent: function () {}, Event: function () {},
    DataTransfer: TestDataTransfer, ClipboardEvent: TestClipboardEvent,
  });
  const provider = vm.runInContext(readSource(rel) + "\n;ZSProvider;", ctx);
  return {
    provider, editor, hiddenEditor,
    clicks: () => clicked,
    clickEvents: () => clickEvents,
    stopClicks: () => stopClicks,
    advance: (ms) => { now += ms; },
  };
}

async function main() {
  const sources = [
    "providers/gemini.js",
    "../snapgent-app/extension/providers/gemini.js",
  ];
  for (const source of sources) {
    const failed = loadGeminiProvider(source, false);
    assert.strictEqual(await failed.provider.typeAndSend("startup prompt"), false,
      `${source}: rejected composer input reports failure`);
    assert.strictEqual(failed.clicks(), 0, `${source}: does not click send with an empty composer`);

    const pasteFallback = loadGeminiProvider(source, false, { acceptPaste: true });
    assert.strictEqual(await pasteFallback.provider.typeAndSend("startup prompt"), true,
      `${source}: falls back to paste when execCommand is rejected`);
    assert.strictEqual(pasteFallback.editor.text, "startup prompt",
      `${source}: paste fallback delivers the complete prompt`);
    assert.strictEqual(pasteFallback.clicks(), 1, `${source}: sends after paste fallback succeeds`);

    const accepted = loadGeminiProvider(source, true);
    assert.strictEqual(await accepted.provider.typeAndSend("startup prompt"), true,
      `${source}: accepted composer input reports send attempt`);
    assert.strictEqual(accepted.editor.text, "startup prompt", `${source}: prompt reaches composer`);
    assert.strictEqual(accepted.clicks(), 1, `${source}: clicks the send button once`);
    assert.deepStrictEqual(accepted.clickEvents(),
      ["pointerdown", "mousedown", "pointerup", "mouseup", "click"],
      `${source}: sends a pointer sequence before clicking the send button`);

    const prefilled = loadGeminiProvider(source, true, { initialText: "old startup prompt" });
    assert.strictEqual(await prefilled.provider.typeAndSend("startup prompt"), true,
      `${source}: replaces existing composer text before sending`);
    assert.strictEqual(prefilled.editor.text, "startup prompt",
      `${source}: does not append the new prompt to stale composer text`);
    assert.strictEqual(prefilled.clicks(), 1,
      `${source}: clicks send after replacing prefilled composer text`);

    const draft = loadGeminiProvider(source, true, { initialText: "unsent startup prompt" });
    assert.strictEqual(await draft.provider.clearComposer(), true,
      `${source}: clearComposer reports success when the draft is removed`);
    assert.strictEqual(draft.editor.text, "",
      `${source}: clearComposer empties a leftover unsent draft`);
    assert.strictEqual(draft.clicks(), 0,
      `${source}: clearComposer never clicks send`);

    const visibleComposer = loadGeminiProvider(source, true, { hiddenFirst: true });
    assert.strictEqual(await visibleComposer.provider.typeAndSend("startup prompt"), true,
      `${source}: selects the visible composer when a hidden editor comes first`);
    assert.strictEqual(visibleComposer.hiddenEditor.text, "",
      `${source}: does not type into the hidden editor`);
    assert.strictEqual(visibleComposer.editor.text, "startup prompt",
      `${source}: delivers the prompt to the visible composer`);

    const visibleComposerArea = loadGeminiProvider(source, true, {
      hiddenFirst: true,
      hiddenAreaFirst: true,
    });
    assert.strictEqual(await visibleComposerArea.provider.typeAndSend("startup prompt"), true,
      `${source}: sends through the input area belonging to the visible composer`);
    assert.strictEqual(visibleComposerArea.clicks(), 1,
      `${source}: does not fall back to Enter when a hidden input area comes first`);

    const localized = loadGeminiProvider(source, true, { icon: null, label: "Kirim pesan" });
    assert.strictEqual(await localized.provider.typeAndSend("startup prompt"), true,
      `${source}: finds Gemini's localized accessible send button`);
    assert.strictEqual(localized.clicks(), 1, `${source}: clicks the labeled send button once`);

    const fixedButton = loadGeminiProvider(source, true, {
      icon: null,
      label: "Kirim pesan",
      fixedButton: true,
    });
    assert.strictEqual(await fixedButton.provider.typeAndSend("startup prompt"), true,
      `${source}: sends through a visible fixed-position button`);
    assert.strictEqual(fixedButton.clicks(), 1,
      `${source}: finds the send button when offsetParent is null`);

    const hiddenButton = loadGeminiProvider(source, true, { hiddenButton: true });
    assert.strictEqual(await hiddenButton.provider.typeAndSend("startup prompt"), true,
      `${source}: uses the Enter fallback when the send button is hidden`);
    assert.strictEqual(hiddenButton.clicks(), 0,
      `${source}: does not click a button with no client rects`);

    const wedged = loadGeminiProvider(source, true, { icon: "stop" });
    assert.strictEqual(wedged.provider.isGenerating(), true,
      `${source}: allows the startup grace period for a stop control`);
    wedged.advance(2100);
    assert.strictEqual(wedged.provider.isGenerating(), false,
      `${source}: an empty chat does not look live based on an empty stream timestamp`);
  }
  const cores = [
    "core/main.js",
    "../snapgent-app/extension/core/main.js",
  ];
  for (const source of cores) {
    const core = readSource(source);
    assert.match(core, /const DEFAULT_TARGET_ID = "vscode";/);
    assert.match(core, /let selectedTargetId = DEFAULT_TARGET_ID;/);
    assert.match(core, /normalizeTargetId = \(id\) =>[\s\S]{0,100}id !== "none" \? id : DEFAULT_TARGET_ID/);
    assert.match(core, /selectedTargetId = normalizeTargetId\(saved\);/);
    assert.match(core, /chrome\.storage\.local\.set\(\{ \[TARGET_STORAGE_KEY\]: selectedTargetId \}/);
    assert.doesNotMatch(core, /<option value="none">None<\/option>/,
      `${source}: the target selector has no None option`);
    assert.match(core, /<span id="zs-target-name">VS Code<\/span>/,
      `${source}: the initial target label defaults to VS Code`);
    assert.match(core, /landed\(\) \|\| \(abortOnSendFailure && P\.reliableCounts && P\.isGenerating\(\)\)/,
      `${source}: bootstrap accepts a new turn or a live generation as send confirmation`);
    assert.match(core, /sendUnconfirmed = true;[\s\S]{0,180}ui\.banner\("warn", "Start message not confirmed"/,
      `${source}: a cleared composer without a new turn fails fast instead of waiting for a reply`);
    const targetChange = core.match(/targetSelect\.addEventListener\("change", \(\) => \{([\s\S]*?)\n\s*\}\);/);
    assert.ok(targetChange, `${source}: MCP target changes have a handler`);
    assert.match(targetChange[1], /selectedTargetId = nextTargetId;\s*setTarget\(nextTargetId\);\s*renderBar\(\);/,
      `${source}: selected MCP target is reflected in the bar immediately`);
    assert.ok(targetChange[1].indexOf("selectedTargetId = nextTargetId;") <
      targetChange[1].indexOf("chrome.storage.local.set("),
    `${source}: target UI updates before the asynchronous storage write`);
    const renderBar = core.match(/function renderBar\(\) \{([\s\S]*?)\n\s*\}\n\s*let lastBarSig\s*=\s*"";/);
    assert.ok(renderBar, `${source}: the status bar has a render function`);
    assert.ok(renderBar[1].indexOf('actionBtn.title = "";') <
      renderBar[1].indexOf('actionBtn.title = "Select an MCP target first";'),
    `${source}: the no-target tooltip is cleared when rendering another target`);
    const setTarget = core.match(/function setTarget\(id = selectedTargetId\) \{([\s\S]*?)\n\s*\}\n\s*function renderTargetMenu/);
    assert.ok(setTarget, `${source}: target selection has a display synchronizer`);
    assert.doesNotMatch(setTarget[1], /id:\s*"none"/,
      `${source}: the MCP target menu does not offer a None option`);
    assert.doesNotMatch(setTarget[1], /if \(!targetSelect\) return;/,
      `${source}: the visible target label does not depend on the hidden selector`);
    assert.match(setTarget[1], /if \(nameEl\) nameEl\.textContent = targetName;/,
      `${source}: the visible target label always reflects the selected target`);
    assert.ok(core.includes('setTarget: (id) => { setTarget(id); renderBar(); }'),
      `${source}: restoring the selected target refreshes the status bar`);
  }
  console.log("Gemini send tests passed for both extension copies");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
