// Behavior tests for the manual Remind button (PR #26).
//
// The other HUD checks are regexes over the source, which cannot tell a button
// that works from one that is never rendered or never clickable - exactly the
// bug in the first version of this PR (the action lived inside the Start switch,
// whose click is swallowed by a guard once a session is live). So here the
// extracted functions are EXECUTED against a stub of the real globals and the
// observable effects (submit called or not, tally reset or not, which toast) are
// asserted.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const dir = __dirname;
const src = fs.readFileSync(path.join(dir, "core", "main.js"), "utf8").replace(/\r\n?/g, "\n");
const css = fs.readFileSync(path.join(dir, "overlay.css"), "utf8").replace(/\r\n?/g, "\n");

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ""}`); }
}

// Pull one top-level function out of the IIFE by brace matching.
function extract(name, text) {
  const start = text.indexOf(`function ${name}(`);
  if (start < 0) return null;
  // Keep a leading `async` (sendManualReminder is async; dropping it makes the
  // extracted body a syntax error instead of a test).
  const async = text.slice(Math.max(0, start - 6), start) === "async " ? start - 6 : start;
  const open = text.indexOf("{", start);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(async, i + 1);
    }
  }
  return null;
}

// ── 1. The wiring: its own button, outside the click-guarded switch ─────────
ok("the bar has a dedicated #zs-remind button",
  /<button id="zs-remind"[^>]*>/.test(src));

ok("the button is NOT parked inside the Start switch container",
  (() => {
    const swStart = src.indexOf('<div class="zs-sw-container">');
    const swEnd = src.indexOf("</div>", src.indexOf("</label>", swStart));
    const btn = src.indexOf('<button id="zs-remind"');
    return swStart > -1 && btn > swEnd;
  })());

ok("its click listener is attached to remindBtn, not to the switch",
  /remindBtn\.addEventListener\("click", \(e\) => \{ e\.stopPropagation\(\); sendManualReminder\(\); \}\)/.test(src));

ok("renderBar drives the button's visibility and busy state",
  /const canRemind = remindAvailable\(\);/.test(src) &&
  /remindBtn\.hidden = !canRemind;/.test(src) &&
  /remindBtn\.disabled = !!A\.reminding;/.test(src));

ok("overlay.css styles the pill in both themes",
  /#zs-remind \{/.test(css) && /html\.zs-light #zs-remind \{/.test(css));

// ── 2. Execution harness ────────────────────────────────────────────────────
// Pull a `const NAME = ...;` declaration (the note texts) out of the IIFE.
function extractConst(name, text) {
  const start = text.indexOf(`const ${name} =`);
  if (start < 0) return null;
  const end = text.indexOf(";\n", start);
  return end < 0 ? null : text.slice(start, end + 1);
}

const pieces = [
  extractConst("MANUAL_RESEND_NOTE", src),
  extract("remindAvailable", src),
  extract("sysNoteRider", src),
  extract("sendManualReminder", src),
];
ok("every piece under test could be extracted",
  pieces.every(Boolean), pieces.map((p, i) => `piece ${i}: ${p ? "ok" : "MISSING"}`).join(", "));

function harness(state) {
  const s = Object.assign({
    bridgeOk: true,
    submits: [],
    toasts: [],
    resets: 0,
    diags: [],
    tools: ["list_dir", "read_file"],
    sendResult: 7,
    cap: Infinity,
    prompt: "OPERATING RULES",
    generating: false,
    draft: "",
  }, state);
  const A = {
    started: true, starting: false, running: false, staleExtension: false,
    reminding: false, bridge: { connected: true }, userStopped: true, stop: true,
    sysResendAt: 0,
  };
  const ctx = {
    A,
    ZS: { RESEND_MARKER: "[snapgent:resend]" },
    selectedTargetId: "vscode",
    systemPrompt: () => s.prompt,
    ensureTools: async () => {},
    activeTools: () => s.tools,
    submitAndGetBase: async (text) => { s.submits.push(text); return s.sendResult; },
    resetSysCount: () => { s.resets++; },
    diag: (...args) => s.diags.push(args),
    decorate: { sweep() {} },
    ui: {
      toast: (m) => s.toasts.push(m),
      updateStartGate() {},
      inputCover() {},
      getTargetName: () => "VS Code",
      isBridgeOk: () => s.bridgeOk,
    },
    P: {
      setInputLock() {},
      displayName: "ChatGPT",
      ensureComposerReady: async () => ({ ready: true }),
      get sendCharBudget() { return s.cap; },
      isGenerating: () => s.generating,
      editorText: () => s.draft,
    },
  };
  vm.createContext(ctx);
  vm.runInContext(pieces.filter(Boolean).join("\n\n"), ctx);
  return { ctx, A, s };
}

async function main() {
  // ── 3. remindAvailable gates ─────────────────────────────────────────────
  {
    const { ctx, A, s } = harness({});
    ok("available on a live, connected session", ctx.remindAvailable() === true);
    A.running = true;
    ok("not available while the loop is running", ctx.remindAvailable() === false);
    A.running = false;
    s.generating = true;
    ok("not available while the model is generating", ctx.remindAvailable() === false);
    s.generating = false;
    s.bridgeOk = false;
    ok("not available while the bridge probe is failing", ctx.remindAvailable() === false);
    s.bridgeOk = true;
    A.bridge.connected = false;
    ok("not available with the bridge disconnected", ctx.remindAvailable() === false);
    A.bridge.connected = true;
    A.started = false;
    ok("not available before a session starts", ctx.remindAvailable() === false);
  }

  // ── 4. A failed send must not reset the tally or claim success ──────────
  {
    const { ctx, A, s } = harness({ sendResult: null });
    await ctx.sendManualReminder();
    ok("a failed send is not reported as sent",
      !s.toasts.includes("Reminder sent."), `toasts: ${JSON.stringify(s.toasts)}`);
    ok("a failed send says so", s.toasts.some((t) => /not sent/i.test(t)),
      `toasts: ${JSON.stringify(s.toasts)}`);
    ok("a failed send does NOT reset the re-send tally", s.resets === 0);
    ok("a failed send does NOT move sysResendAt", A.sysResendAt === 0);
    ok("the send was attempted once", s.submits.length === 1);
    ok("the busy flag is cleared afterwards", A.reminding === false);
  }

  // ── 5. A confirmed send resets the tally and says so ────────────────────
  {
    const { ctx, A, s } = harness({});
    await ctx.sendManualReminder();
    ok("a confirmed send resets the tally", s.resets === 1);
    ok("a confirmed send moves sysResendAt", A.sysResendAt > 0);
    ok("a confirmed send toasts success", s.toasts.includes("Reminder sent."),
      `toasts: ${JSON.stringify(s.toasts)}`);
    ok("the note carries the resend marker and the operating rules",
      s.submits[0] && s.submits[0].includes("[snapgent:resend]") && s.submits[0].includes("OPERATING RULES"));
    ok("the note tells the model a command reply is executed",
      /command block in your reply IS executed automatically/.test(s.submits[0] || ""));
    ok("userStopped / stop are cleared so the reply can be resumed",
      A.userStopped === false && A.stop === false);
  }

  // ── 6. Budget: same cap as the automatic rider ──────────────────────────
  {
    const { ctx, s } = harness({ cap: 20 });
    await ctx.sendManualReminder();
    ok("an oversized reminder is never sent", s.submits.length === 0);
    ok("an oversized reminder explains the limit",
      s.toasts.some((t) => /does not fit/i.test(t) && /20/.test(t)),
      `toasts: ${JSON.stringify(s.toasts)}`);
    ok("an oversized reminder does not reset the tally", s.resets === 0);
  }

  // ── 7. Guards: nothing to remind about before a session is live ─────────
  {
    const { ctx, A, s } = harness({ bridgeOk: false });
    await ctx.sendManualReminder();
    ok("no send when the bridge is not usable", s.submits.length === 0 && s.resets === 0);
  }

  // ── 8. Guards: generating and non-empty composer ─────────────────────────
  {
    const { ctx, A, s } = harness({ generating: true });
    await ctx.sendManualReminder();
    ok("no send while the model is generating",
      s.submits.length === 0 && A.userStopped === true && A.stop === true);
  }
  {
    const { ctx, A, s } = harness({ draft: "my unsent message" });
    await ctx.sendManualReminder();
    ok("a non-empty composer blocks the reminder",
      s.submits.length === 0 && s.resets === 0 && A.userStopped === true && A.stop === true);
    ok("a non-empty composer explains why",
      s.toasts.some((t) => /composer is not empty/i.test(t)),
      `toasts: ${JSON.stringify(s.toasts)}`);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
