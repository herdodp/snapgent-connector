'use strict';
// Rule definitions for the clearslop scanner. Each rule is plain data plus a small matcher.

const CODE_EXT = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.php', '.go', '.rs', '.java', '.cs', '.sh', '.ps1'];
const CONFIG_EXT = ['.json', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.properties'];
const EXT = {
  ui: ['.css', '.scss', '.html', '.htm', '.jsx', '.tsx', '.vue', '.svelte'],
  text: ['.md', '.txt', '.html', '.htm', '.jsx', '.tsx', '.vue', '.svelte'],
  web: ['.css', '.scss', '.html', '.htm', '.jsx', '.tsx', '.vue', '.svelte'],
  code: CODE_EXT
};
const GROUP_EXT = { ui: 'ui', en: 'text', code: 'code', a11y: 'web', resp: 'web', perf: 'web', id: 'text' };
const RULE_DOC = {
  ui: 'rules/ui.md',
  en: 'rules/copy-en.md',
  code: 'rules/code.md',
  a11y: 'rules/a11y.md',
  resp: 'rules/responsive.md',
  perf: 'rules/perf.md',
  id: 'rules/copy-id.md'
};

const WORD_BEFORE = /(?<![\p{L}\p{N}])/u.source;
const WORD_AFTER = /(?![\p{L}\p{N}])/u.source;

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Phrases match case-insensitively on word boundaries.
// A trailing * allows any suffix, so 'leverag*' matches leverage, leveraged and leveraging.
function phraseRegex(list) {
  const parts = list.map(function (p) {
    let s = p.trim();
    const stem = s.charAt(s.length - 1) === '*';
    if (stem) s = s.slice(0, -1);
    let src = escapeRe(s);
    if (/^[\p{L}\p{N}]/u.test(s)) src = WORD_BEFORE + src;
    if (!stem && /[\p{L}\p{N}]$/u.test(s)) src += WORD_AFTER;
    return src;
  });
  return new RegExp(parts.join('|'), 'iu');
}

const RULES = [];
function add(id, group, level, title, kind, extra) {
  RULES.push(Object.assign({ id: id, group: group, level: level, title: title, kind: kind }, extra));
}
function phr(id, group, level, title, list, min) {
  add(id, group, level, title, 'phrases', { re: phraseRegex(list), min: min || 1 });
}
function lineRule(id, group, level, title, test, extra) {
  add(id, group, level, title, 'line', Object.assign({ test: test }, extra));
}
function countRule(id, group, level, title, re, min) {
  add(id, group, level, title, 'count', { re: re, min: min });
}
function fileRule(id, group, level, title, run, extra) {
  add(id, group, level, title, 'file', Object.assign({ run: run }, extra));
}

function lineAt(text, index) { return text.slice(0, index).split('\n').length; }

// Real emoji only. Text-style symbols such as the copyright sign or arrows are not matched.
const EMOJI_TAG_RE = /<(?:li|h[1-4]|button|label)\b[^>]*>\s*(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)/u;
const EMOJI_LIST_RE = /^\s*(?:[-*]|#{1,4})\s*(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)/u;
const EMOJI_LOG_RE = /(?:\/\/|#|console\.log|print\(|logger).*(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)/u;
const COLOR_RE = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g;

function rgbInfo(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return { hue: -1, chroma: 0 };
  let hue;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { hue: hue, chroma: d };
}

// Returns { hue, chroma } for a hex, rgb() or hsl() color, or null when it cannot be read.
function colorInfo(tok) {
  let m;
  tok = String(tok).trim();
  if ((m = /^#([0-9a-f]{3,8})$/i.exec(tok))) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map(function (c) { return c + c; }).join('');
    else if (h.length === 8) h = h.slice(0, 6);
    else if (h.length !== 6) return null;
    return rgbInfo(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
  }
  if ((m = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)/i.exec(tok))) {
    const ch = [m[1], m[2], m[3]].map(function (v) { return v.slice(-1) === '%' ? parseFloat(v) * 2.55 : parseFloat(v); });
    return rgbInfo(ch[0], ch[1], ch[2]);
  }
  if ((m = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(tok))) {
    const s = parseFloat(m[2]) / 100;
    const l = parseFloat(m[3]) / 100;
    return { hue: ((parseFloat(m[1]) % 360) + 360) % 360, chroma: (1 - Math.abs(2 * l - 1)) * s };
  }
  return null;
}

function isComment(l) { return /^\s*(\/\/|#|\/\*|\*|--)/.test(l); }
function commentText(l) { return l.replace(/^\s*(\/\/+|#+|\/\*+|\*+|--)\s*/, '').trim(); }
function isCommentedCode(l) { return isComment(l) && /[;{}=)]\s*$/.test(l.trim()); }

// Test files, scripts and CLI entry points are allowed to print. Matches whole path segments only.
function isToolingPath(rel) {
  const parts = rel.toLowerCase().split('/');
  const file = parts.pop();
  const dirs = ['test', 'tests', '__tests__', 'spec', 'specs', 'cli', 'bin', 'script', 'scripts'];
  if (parts.some(function (p) { return dirs.indexOf(p) !== -1; })) return true;
  return /(^|[._-])(test|tests|spec|cli)([._-]|$)/.test(file);
}

// UI rules
fileRule('CS-UI-001', 'ui', 'warn', 'Purple-to-blue or purple-to-pink gradient', function (text) {
  const hits = [];
  let m;
  const tw = /from-(?:purple|violet|fuchsia)-\d+[^\x22\x27\x60<>]{0,200}?\bto-(?:blue|pink|indigo|cyan|fuchsia|rose)-\d+/g;
  while ((m = tw.exec(text)) !== null) hits.push(lineAt(text, m.index));
  const css = /(?:linear|radial|conic)-gradient\s*\(([^;{}]{0,400})/g;
  while ((m = css.exec(text)) !== null) {
    const colors = m[1].match(COLOR_RE) || [];
    const purple = colors.map(colorInfo).filter(function (c) { return c && c.chroma >= 0.15 && c.hue >= 250 && c.hue <= 320; });
    if (colors.length >= 2 && purple.length >= 1) hits.push(lineAt(text, m.index));
  }
  return hits;
});
lineRule('CS-UI-002', 'ui', 'warn', 'Gradient text (bg-clip-text)', function (l) {
  return (l.indexOf('bg-clip-text') !== -1 && l.indexOf('text-transparent') !== -1) || /background-clip\s*:\s*text/.test(l);
});
fileRule('CS-UI-003', 'ui', 'warn', 'Decorative colored glow', function (text, lines) {
  const hits = [];
  lines.forEach(function (l, i) {
    if (/shadow-(purple|violet|indigo|blue|pink|fuchsia|cyan|rose)-\d+\/\d+/.test(l)) hits.push(i + 1);
  });
  const decl = /(?:box-shadow|drop-shadow)\s*[:(]([^;{}]*)/gi;
  let m;
  while ((m = decl.exec(text)) !== null) {
    const shadow = /-?[\d.]+(?:px)?\s+-?[\d.]+(?:px)?\s+([\d.]+)px(?:\s+-?[\d.]+px)?\s+(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\))/g;
    let s;
    while ((s = shadow.exec(m[1])) !== null) {
      const info = colorInfo(s[2]);
      if (parseFloat(s[1]) >= 24 && info && info.chroma >= 0.25) { hits.push(lineAt(text, m.index)); break; }
    }
  }
  return hits;
});
lineRule('CS-UI-004', 'ui', 'hint', 'Decorative blurred blob', function (l) {
  const m = /filter\s*:\s*blur\((\d+)px\)/.exec(l);
  return l.indexOf('blur-3xl') !== -1 || (!!m && parseInt(m[1], 10) >= 60);
});
lineRule('CS-UI-006', 'ui', 'hint', 'Default dark slate-900 background', function (l) {
  return /bg-(slate|gray)-900/.test(l) || /#0f172a\b|#111827\b/i.test(l);
});
countRule('CS-UI-012', 'ui', 'warn', 'Uppercase wide-tracking labels everywhere', /uppercase[^\n]*tracking-(wide|wider|widest)|tracking-(wide|wider|widest)[^\n]*uppercase/, 4);
lineRule('CS-UI-020', 'ui', 'warn', 'Emoji used as a functional icon', function (l) {
  return EMOJI_TAG_RE.test(l);
});
lineRule('CS-UI-021', 'ui', 'warn', 'New, beta or AI badge pill', function (l) {
  return /rounded-full[^>]*>\s*[^<]{0,6}(new|beta|ai[- ]powered|v?2\.0|baru)\b/i.test(l);
});
lineRule('CS-UI-022', 'ui', 'warn', 'Sparkle icon as an AI marker', function (l) {
  return /<Sparkles\b|data-lucide=.sparkles|sparkles-icon|\u2728/.test(l);
});
countRule('CS-UI-030', 'ui', 'warn', 'Identical large radius on every element', /rounded-(2xl|3xl)/, 6);
countRule('CS-UI-032', 'ui', 'warn', 'Every section centered', /text-center|text-align\s*:\s*center/, 4);
countRule('CS-UI-040', 'ui', 'warn', 'Generic entrance animation on many elements', /fade-in|fade-up|animate-fade/, 6);
lineRule('CS-UI-042', 'ui', 'hint', 'Decorative pulse or bounce animation', function (l) {
  return /animate-(pulse|bounce)/.test(l) && !/skeleton|loading|spinner/i.test(l);
});
lineRule('CS-UI-050', 'ui', 'warn', 'Invented statistics on the page', function (l) {
  return /\b\d{1,3}(,\d{3})+\+?\s*(users|customers|downloads)|99\.9+%\s*uptime|\d+(\.\d+)?\s*ms\s*latency/i.test(l);
});
phr('CS-UI-051', 'ui', 'block', 'Testimonial with an invented name', ['John Doe', 'Jane Smith', 'Sarah Johnson', 'Jane Doe']);
phr('CS-UI-052', 'ui', 'warn', 'Placeholder client logo', ['Acme', 'Globex', 'Initech']);
phr('CS-UI-053', 'ui', 'warn', 'Leftover placeholder text', ['lorem ipsum', 'your text here', 'your title here']);

// English copy
phr('CS-EN-001', 'en', 'warn', 'Generic era or world opener', ['fast-paced digital', 'ever-evolving', 'an era where']);
phr('CS-EN-002', 'en', 'warn', 'Empty summary closer', ['in conclusion,', 'in summary,']);
phr('CS-EN-003', 'en', 'warn', 'Cliche call to action', ['to the next level', 'unlock the power', 'start your journey']);
phr('CS-EN-004', 'en', 'hint', 'Pleasantry opener', ['great question!', 'be happy to help', 'certainly!', 'absolutely!']);
phr('CS-EN-010', 'en', 'warn', 'Superlative without evidence', ['revolutionar*', 'game-changing', 'game changing', 'cutting-edge', 'next-generation', 'world-class', 'best-in-class']);
phr('CS-EN-011', 'en', 'warn', 'Inflated verb', ['leverag*', 'harness the', 'unleash*', 'supercharg*', 'elevate your', 'empower*', 'streamlin*', 'seamless*']);
phr('CS-EN-012', 'en', 'hint', 'Favorite AI word', ['delv*', 'tapestry', 'testament to', 'realm of', 'navigate the complexities', 'multifaceted']);
phr('CS-EN-013', 'en', 'warn', 'Universal claim', ['for everyone', 'all your needs', 'everything you need', 'one-stop']);
lineRule('CS-EN-014', 'en', 'warn', 'Unsourced numeric claim', function (l) {
  return /\b(10x|\d{2,3}%\s+(faster|more accurate|accuracy))|save hours\b/i.test(l);
});
phr('CS-EN-020', 'en', 'warn', 'Repeated not-just contrast', ['not just', 'not only'], 3);
phr('CS-EN-024', 'en', 'hint', 'Chained transition words', ['moreover,', 'furthermore,', 'additionally,'], 4);
phr('CS-EN-025', 'en', 'warn', 'Self-explaining sentence', ['simply put,', 'this means that', 'in other words,'], 3);
lineRule('CS-EN-030', 'en', 'warn', 'All-caps heading or button with exclamation mark', function (l) {
  return /<(h[1-3]|button)[^>]*>\s*[A-Z0-9][A-Z0-9 ]{3,}!/.test(l);
});
lineRule('CS-EN-031', 'en', 'warn', 'Generic CTA button', function (l) {
  return /<button[^>]*>\s*(get started|learn more|click here|submit)\s*</i.test(l);
});
lineRule('CS-EN-032', 'en', 'warn', 'Emoji as list bullet or heading prefix', function (l) {
  return EMOJI_LIST_RE.test(l);
});
phr('CS-EN-033', 'en', 'hint', 'Artificially friendly error message', ['oops!', 'uh-oh!', 'whoops!']);
phr('CS-EN-034', 'en', 'hint', 'Generic placeholder text', ['enter your text here', 'type something...']);

// Detectors below only read source text and never execute it, so they stay safe on untrusted files.
lineRule('CS-CD-001', 'code', 'warn', 'Comment repeats the next line', function (l, lines, i) {
  const m = /^\s*(?:\/\/|#)\s*([A-Za-z ]{6,40})$/.exec(l);
  if (!m || i + 1 >= lines.length) return false;
  const words = m[1].toLowerCase().match(/[a-z]{4,}/g) || [];
  if (words.length < 2 || words.length > 4) return false;
  const next = lines[i + 1].toLowerCase();
  const hit = words.filter(function (w) { return next.indexOf(w.slice(0, 4)) !== -1; }).length;
  return hit >= Math.ceil(words.length / 2);
});
lineRule('CS-CD-002', 'code', 'warn', 'Decorative divider banner', function (l) {
  if (!isComment(l)) return false;
  const raw = l.trim();
  if (raw.length < 10) return false;
  let run = 1;
  let best = 1;
  let bestCh = raw[0];
  for (let k = 1; k < raw.length; k++) {
    if (raw[k] === raw[k - 1]) { run++; if (run > best) { best = run; bestCh = raw[k]; } } else run = 1;
  }
  const box = (raw.match(/[\u2500-\u257f]/g) || []).length;
  return (best >= 10 && '=-*#_~'.indexOf(bestCh) !== -1) || box >= 3;
});
lineRule('CS-CD-003', 'code', 'warn', 'Emoji in a comment or log', function (l) {
  return EMOJI_LOG_RE.test(l);
});
lineRule('CS-CD-004', 'code', 'hint', 'Section marker comment with no meaning', function (l) {
  if (!isComment(l)) return false;
  const t = commentText(l).toLowerCase().replace(/[:.]$/, '');
  return ['imports', 'constants', 'helper functions', 'main function', 'variables', 'main', 'helpers'].indexOf(t) !== -1;
});
lineRule('CS-CD-005', 'code', 'warn', 'AI trace comment', function (l) {
  if (!isComment(l)) return false;
  const t = commentText(l).toLowerCase();
  return ['as an ai', 'let me ', 'this function does the following', 'here is the'].some(function (p) { return t.indexOf(p) !== -1; });
});
lineRule('CS-CD-007', 'code', 'warn', 'TODO or FIXME without context', function (l) {
  return isComment(l) && /\b(TODO|FIXME)\b\s*:?\s*(\*\/)?\s*$/.test(l);
});
lineRule('CS-CD-008', 'code', 'hint', 'Commented-out code left behind', function (l, lines, i) {
  const prev = i > 0 ? lines[i - 1] : '';
  return isCommentedCode(l) && i + 2 < lines.length && isCommentedCode(lines[i + 1]) && isCommentedCode(lines[i + 2]) && !isCommentedCode(prev);
});
fileRule('CS-CD-020', 'code', 'warn', 'Catch or except block that swallows errors', function (text) {
  const hits = [];
  const res = [
    /catch\s*(?:\([^)]*\))?\s*\{\s*(?:console\.log\([^)]*\);?\s*)?\}/g,
    /except[^\n]*:[ \t]*\r?\n[ \t]*(?:pass|print\([^)]*\))[ \t]*(?:\r?\n|$)/g
  ];
  res.forEach(function (re) {
    let m;
    while ((m = re.exec(text)) !== null) hits.push(lineAt(text, m.index));
  });
  return hits;
});

// Comments that carry real information are never flagged: workarounds, security, licensing, API contracts.
const KEEP_COMMENT_RE = /\b(?:workaround|hack|because|security|licen[sc]e|copyright|race condition|idempotent|retry|retries|deprecated|invariant|do not|don't|never|must)\b/i;
lineRule('CS-CD-009', 'code', 'hint', 'End-of-block marker comment', function (l) {
  return /(?:\}|\)|end)\s*(?:\/\/|#)\s*end\s+(?:of\s+)?\w+/i.test(l) || /^\s*(?:\/\/|#)\s*end\s+of\s+\w+/i.test(l);
});
lineRule('CS-CD-010', 'code', 'warn', 'Step-by-step narration comment', function (l) {
  return isComment(l) && /^(?:step\s*\d+\b|first,|next,|then,|finally,)/i.test(commentText(l)) && !KEEP_COMMENT_RE.test(l);
});
lineRule('CS-CD-011', 'code', 'hint', 'Empty label comment', function (l) {
  if (!isComment(l)) return false;
  const t = commentText(l).toLowerCase().replace(/[:.]$/, '');
  return ['main logic', 'core logic', 'business logic', 'helper function', 'entry point', 'error handling', 'note: this is important', 'important: please read'].indexOf(t) !== -1;
});
lineRule('CS-CD-012', 'code', 'warn', 'TODO with no concrete task', function (l) {
  return isComment(l) && /\b(?:TODO|FIXME)\b\s*:?\s*(?:improve|fix|clean up|refactor|optimi[sz]e|update)(?:\s+this|\s+later)?\s*[.!]?\s*(?:\*\/)?\s*$/i.test(l);
});
lineRule('CS-CD-013', 'code', 'hint', 'Vague future-work comment', function (l) {
  if (!isComment(l)) return false;
  const t = commentText(l).toLowerCase();
  return /^(?:future improvements?|additional (?:optimi[sz]ation|validation)s? can be added|add more validation|more features coming)/.test(t);
});
fileRule('CS-CD-014', 'code', 'hint', 'Doc block that only restates the signature', function (text) {
  const hits = [];
  const re = /\/\*\*([\s\S]*?)\*\/\s*(?:export\s+)?(?:async\s+)?function\s+\w+/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const body = m[1].split(/\r?\n/).map(function (x) { return x.replace(/^\s*\*\s?/, '').trim(); }).filter(Boolean);
    if (!body.length || body.length > 6) continue;
    const tagged = body.filter(function (x) { return /^@(?:param|returns?)\b/.test(x); });
    if (tagged.length !== body.length) continue;
    const thin = tagged.every(function (x) { return x.replace(/^@\w+\s*(?:\{[^}]*\})?\s*\w*\s*-?\s*/, '').split(/\s+/).filter(Boolean).length <= 3; });
    if (thin) hits.push(lineAt(text, m.index));
  }
  return hits;
});
lineRule('CS-CD-015', 'code', 'hint', 'Shouting comment in all caps', function (l) {
  if (!isComment(l) || KEEP_COMMENT_RE.test(l)) return false;
  const t = commentText(l);
  return t.length >= 12 && /[A-Z]{3,}/.test(t) && t === t.toUpperCase() && /^[A-Z0-9 :,.!-]+$/.test(t);
});
fileRule('CS-CD-016', 'code', 'hint', 'Comment longer than two lines', function (text, lines) {
  const hits = [];
  let run = 0;
  let start = 0;
  function flush() { if (run >= 4) { const blk = lines.slice(start, start + run).join('\n'); if (!KEEP_COMMENT_RE.test(blk) && !/licen[sc]e|copyright|@\w+/i.test(blk)) hits.push(start + 1); } }
  lines.forEach(function (l, i) {
    if (/^\s*(?:\/\/|#)(?![!\/])/.test(l) && !isCommentedCode(l)) { if (!run) start = i; run++; } else { flush(); run = 0; }
  });
  flush();
  return hits;
});

const SECRET_TOKEN_RE = /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/;
const SECRET_ASSIGN_RE = /(api[_-]?key|password|passwd|secret|token)[\x22\x27]?\s*[:=]\s*[\x22\x27]([^\x22\x27\s]{8,})[\x22\x27]/i;
const PLACEHOLDER_VALUE_RE = /^(?:your|example|changeme|change-me|placeholder|dummy|sample|x{3,}|\*{3,}|<.*>|\$\{.*\}|\{\{.*\}\}|%.*%)/i;
lineRule('CS-CD-026', 'code', 'block', 'Hardcoded secret or key', function (l) {
  if (SECRET_TOKEN_RE.test(l)) return true;
  const m = SECRET_ASSIGN_RE.exec(l);
  if (!m) return false;
  if (m[2].toLowerCase() === m[1].toLowerCase()) return false;
  return !PLACEHOLDER_VALUE_RE.test(m[2]);
}, { exts: CODE_EXT.concat(CONFIG_EXT) });
lineRule('CS-CD-027', 'code', 'hint', 'Leftover debug console.log', function (l, lines, i, ctx) {
  if (isToolingPath(ctx.rel)) return false;
  if (/^#!/.test(lines[0] || '')) return false;
  return /^\s*console\.log\(/.test(l);
});

// English copy: rhetoric and format patterns
lineRule('CS-EN-040', 'en', 'hint', 'Em dash used as a connector', function (l) { return /\u2014/.test(l); });
phr('CS-EN-041', 'en', 'warn', 'Fake-candid opener', ['honestly?', "let's be honest", 'let\u2019s be honest', "here's the thing", 'here\u2019s the thing', 'real talk']);
phr('CS-EN-042', 'en', 'warn', 'Signposting announcement', ["let's dive in", 'let\u2019s dive in', "here's what you need to know", 'without further ado', "in this article we'll"]);
phr('CS-EN-043', 'en', 'warn', 'Chatbot closer pasted into copy', ['i hope this helps', 'let me know if you have any questions', 'would you like me to']);
phr('CS-EN-044', 'en', 'warn', 'Theatrical takeaway', ['read that again', 'let that sink in', 'the message is clear', 'the takeaway is simple', 'here is the bottom line']);
phr('CS-EN-045', 'en', 'warn', 'Generic positive conclusion', ['the future looks bright', 'exciting times lie ahead', 'step in the right direction']);
phr('CS-EN-046', 'en', 'hint', 'Persuasive authority trope', ['at its core', 'the real question is', 'what really matters', 'the heart of the matter'], 2);
phr('CS-EN-047', 'en', 'warn', 'Weasel attribution with no named source', ['experts say', 'industry observers', 'leading analysts', 'studies show']);
phr('CS-EN-048', 'en', 'hint', 'Filler phrase', ['in order to', 'due to the fact that', 'at this point in time', 'it is important to note that'], 2);
lineRule('CS-EN-049', 'en', 'warn', 'Aphorism formula', function (l) {
  return /\b\w+ is the (?:language|currency) of\b/i.test(l) || /\bis not a tool but a\b/i.test(l);
});
lineRule('CS-EN-050', 'en', 'warn', 'False range', function (l) {
  return /\bfrom [\w -]{2,30} to [\w -]{2,30},? and everything in between/i.test(l);
});
lineRule('CS-EN-051', 'en', 'hint', 'Stacked hedging', function (l) {
  return /\b(?:could|may|might)\s+(?:potentially|possibly|perhaps)\b|\bpotentially possibly\b/i.test(l);
});
lineRule('CS-EN-052', 'en', 'hint', 'All-caps emphasis inside prose', function (l) {
  if (/^\s*(?:#|<h[1-6])/i.test(l)) return false;
  return /(?:\b[A-Z]{2,}\b\s+){3,}\b[A-Z]{2,}\b/.test(l);
});
lineRule('CS-EN-053', 'en', 'warn', 'Staccato drama', function (l) {
  return /\bNo \w+\.\s+No \w+\.\s+No \w+\./.test(l);
});
countRule('CS-EN-054', 'en', 'hint', 'Inline-header bullet list', /^\s*[-*]\s+\*\*[^*]+:\*\*/, 3);

// Indonesian copy
phr('CS-ID-001', 'id', 'warn', 'Generic era opener', ['di era digital', 'di era modern', 'di zaman sekarang', 'di dunia yang serba cepat', 'di tengah perkembangan teknologi']);
phr('CS-ID-002', 'id', 'warn', 'Empty summary closer', ['kesimpulannya,', 'dapat disimpulkan bahwa', 'sebagai penutup,']);
phr('CS-ID-003', 'id', 'warn', 'Superlative without evidence', ['revolusioner*', 'terdepan', 'kelas dunia', 'terbaik di kelasnya', 'solusi terbaik', 'inovatif']);
phr('CS-ID-004', 'id', 'warn', 'Inflated buzzword', ['memberdayakan', 'tanpa batas', 'sinergi', 'holistik', 'transformasi digital']);
phr('CS-ID-005', 'id', 'warn', 'Universal claim', ['untuk semua kebutuhan', 'untuk semua orang', 'segala kebutuhan', 'satu atap']);
phr('CS-ID-006', 'id', 'warn', 'Cliche call to action', ['ke level selanjutnya', 'ke level berikutnya', 'mulai perjalanan', 'buka potensi']);
phr('CS-ID-007', 'id', 'warn', 'Chatbot closer pasted into copy', ['semoga membantu', 'jangan ragu untuk bertanya', 'ada yang bisa saya bantu']);
phr('CS-ID-008', 'id', 'warn', 'Signposting announcement', ['mari kita bahas', 'mari kita selami', 'tanpa basa-basi lagi']);
phr('CS-ID-009', 'id', 'warn', 'Repeated not-only contrast', ['tidak hanya', 'bukan hanya'], 3);
phr('CS-ID-010', 'id', 'hint', 'Chained transition words', ['selain itu,', 'lebih lanjut,', 'di samping itu,', 'dengan demikian,'], 4);
phr('CS-ID-011', 'id', 'hint', 'Filler phrase', ['dalam rangka', 'pada dasarnya', 'perlu diketahui bahwa', 'penting untuk dicatat bahwa'], 2);
lineRule('CS-ID-012', 'id', 'warn', 'Generic CTA button', function (l) {
  return /<button[^>]*>\s*(mulai sekarang|selengkapnya|klik di sini|daftar sekarang)\s*</i.test(l);
});
lineRule('CS-ID-013', 'id', 'warn', 'Unsourced numeric claim', function (l) {
  return /\b\d{2,3}%\s+(lebih cepat|lebih akurat)|hemat waktu berjam-jam|\b10x\b/i.test(l);
});
lineRule('CS-ID-014', 'id', 'warn', 'Invented statistics', function (l) {
  return /\b\d{1,3}(?:[.,]\d{3})+\+?\s*(?:pengguna|pelanggan|unduhan)/i.test(l);
});
phr('CS-ID-015', 'id', 'warn', 'Placeholder testimonial name', ['budi santoso', 'siti aminah', 'andi wijaya']);
phr('CS-ID-016', 'id', 'warn', 'Fake-candid opener', ['jujur saja']);
phr('CS-ID-017', 'id', 'hint', 'Artificially friendly error message', ['ups!', 'waduh!', 'aduh!']);
phr('CS-ID-018', 'id', 'hint', 'Generic placeholder text', ['masukkan teks di sini', 'ketik sesuatu...', 'judul di sini']);

// UI rules: dead controls, filler data and default decoration
lineRule('CS-UI-060', 'ui', 'warn', 'Filler contact data in a field or column', function (l) {
  return /\b(?:john|jane|johndoe|janedoe|user|test)@example\.(?:com|org)\b|\(555\)\s*\d{3}-\d{4}|\b555-01\d{2}\b/i.test(l);
});
fileRule('CS-UI-061', 'ui', 'warn', 'Fake terminal window with traffic-light dots', function (text) {
  const seen = {};
  let first = 0;
  const re = /#ff5f5[67]\b|#ffbd2e\b|#27c93f\b|#28c840\b|#ff605c\b|#ffbd44\b|#00ca4e\b/gi;
  let m;
  while ((m = re.exec(text)) !== null) { if (!first) first = lineAt(text, m.index); seen[m[0].toLowerCase()] = true; }
  return Object.keys(seen).length >= 2 ? [first] : [];
});
lineRule('CS-UI-062', 'ui', 'hint', 'Most popular badge on a pricing tier', function (l) {
  return />\s*(?:most popular|paling populer|best value)\s*</i.test(l);
});
countRule('CS-UI-063', 'ui', 'hint', 'Colored left stripe on many cards', /border-l-[2-8]\b|border-left\s*:\s*[3-6]px\s+solid/, 3);
countRule('CS-UI-064', 'ui', 'warn', 'Glass blur on too many elements', /backdrop-blur|backdrop-filter\s*:/, 3);
countRule('CS-UI-065', 'ui', 'hint', 'Decorative arrow on many buttons or links', /<(?:button|a)\b[^>]*>[^<]*(?:\u2192|\u2197|&rarr;)/, 3);
lineRule('CS-UI-066', 'ui', 'hint', 'Stock illustration set', function (l) {
  return /undraw|storyset/i.test(l);
});
lineRule('CS-UI-067', 'ui', 'warn', 'Pulsing status dot that marks no state', function (l) {
  return /rounded-full/.test(l) && /animate-(?:ping|pulse)/.test(l) && /(?:^|[\s'"])(?:w|h|size)-[1-3](?:\.5)?(?![\w-])/.test(l);
});
phr('CS-UI-068', 'ui', 'hint', 'Empty state that says nothing useful', ['no data available', 'no data found', 'nothing to show here']);
lineRule('CS-UI-069', 'ui', 'warn', 'Button or link with an empty handler', function (l) {
  return /\bonclick\s*=\s*['"]\s*['"]/i.test(l) || /\bonClick\s*=\s*\{\s*\(\s*\)\s*=>\s*\{\s*\}\s*\}/.test(l);
});
fileRule('CS-UI-070', 'ui', 'hint', 'Keyframe animation with no reduced-motion override', function (text) {
  if (/prefers-reduced-motion/.test(text)) return [];
  const m = /@keyframes\s+\w+/.exec(text);
  return m ? [lineAt(text, m.index)] : [];
}, { exts: ['.css', '.scss', '.html', '.htm', '.vue', '.svelte'] });

// Accessibility rules
function blockAround(text, idx) {
  const s = text.lastIndexOf('{', idx);
  const e = text.indexOf('}', idx);
  return { start: s, body: text.slice(s === -1 ? 0 : s, e === -1 ? text.length : e) };
}
const FOCUS_STYLE_RE = /:focus-visible[^{}]*\{[^}]*(?:outline|box-shadow)\s*:\s*(?!none|0\b)/;
fileRule('CS-A11-001', 'a11y', 'warn', 'Focus outline removed without a replacement', function (text, lines) {
  const hits = [];
  const hasRing = FOCUS_STYLE_RE.test(text);
  const re = /outline\s*:\s*(?:none|0)\b/g;
  let m;
  while (!hasRing && (m = re.exec(text)) !== null) {
    const b = blockAround(text, m.index);
    const selector = text.slice(text.lastIndexOf('}', b.start) + 1, Math.max(b.start, 0));
    if (/:not\(\s*:focus-visible/.test(selector)) continue;
    if (/box-shadow\s*:|border-color\s*:|outline-(?:color|width|style)/.test(b.body)) continue;
    hits.push(lineAt(text, m.index));
  }
  lines.forEach(function (l, i) {
    if (/(?:^|[\s'"`:])outline-none\b/.test(l) && !/(?:focus|focus-visible|focus-within):(?:ring|border-|shadow|outline-(?!none))/.test(l)) hits.push(i + 1);
  });
  return hits;
});
lineRule('CS-A11-002', 'a11y', 'warn', 'Clickable div or span instead of a button', function (l) {
  return /<(?:div|span)\b[^>]*\s(?:onClick|onclick|@click|v-on:click)\s*=/.test(l) && !/\brole\s*=/.test(l);
});
lineRule('CS-A11-003', 'a11y', 'warn', 'Link that goes nowhere', function (l) {
  return /<a\b[^>]*\shref\s*=\s*['"](?:#|javascript:[^'"]*)['"]/i.test(l);
});
fileRule('CS-A11-004', 'a11y', 'warn', 'Icon-only button with no accessible name', function (text) {
  const hits = [];
  const re = /<button\b([^>]*)>([\s\S]{0,400}?)<\/button>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (/aria-label|aria-labelledby|\btitle\s*=/i.test(m[1])) continue;
    if (!/<svg|<i\b|<img|<[A-Z]\w*Icon|<Icon/.test(m[2])) continue;
    if (/<img\b[^>]*\balt\s*=\s*['"][^'"]+['"]/i.test(m[2])) continue;
    const body = m[2].replace(/<svg[\s\S]*?<\/svg>/gi, '').replace(/<[^>]+>/g, '');
    if (!body.trim()) hits.push(lineAt(text, m.index));
  }
  return hits;
});
fileRule('CS-A11-005', 'a11y', 'warn', 'Image without an alt attribute', function (text) {
  const hits = [];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (/\balt\b/i.test(m[0]) || /\{\s*\.\.\./.test(m[0])) continue;
    hits.push(lineAt(text, m.index));
  }
  return hits;
});
fileRule('CS-A11-006', 'a11y', 'warn', 'Form field labelled only by its placeholder', function (text) {
  const hits = [];
  const re = /<(?:input|textarea)\b[^>]*>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const t = m[0];
    if (!/\bplaceholder\s*=/i.test(t)) continue;
    if (/type\s*=\s*['"](?:hidden|submit|button|checkbox|radio)['"]/i.test(t)) continue;
    if (/aria-label|aria-labelledby|\bid\s*=|\btitle\s*=|\{\s*\.\.\./i.test(t)) continue;
    hits.push(lineAt(text, m.index));
  }
  return hits;
});
lineRule('CS-A11-007', 'a11y', 'warn', 'Positive tabindex breaks the tab order', function (l) {
  return /tabindex\s*=\s*\{?['"]?[1-9]/i.test(l);
});
lineRule('CS-A11-008', 'a11y', 'warn', 'Viewport setting blocks zoom', function (l) {
  return /user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0)?(?![\d.])/i.test(l);
});
fileRule('CS-A11-009', 'a11y', 'warn', 'Document without a lang attribute', function (text) {
  const m = /<html\b([^>]*)>/i.exec(text);
  if (!m || /\blang\s*=/i.test(m[1])) return [];
  return [lineAt(text, m.index)];
}, { exts: ['.html', '.htm'] });
fileRule('CS-A11-010', 'a11y', 'warn', 'Document without a useful title', function (text) {
  const h = /<html\b/i.exec(text);
  if (!h) return [];
  const generic = /<title>\s*(?:document|untitled|home|index|react app|vite app)?\s*<\/title>/i.exec(text);
  if (generic) return [lineAt(text, generic.index)];
  return /<title[\s>]/i.test(text) ? [] : [lineAt(text, h.index)];
}, { exts: ['.html', '.htm'] });
fileRule('CS-A11-011', 'a11y', 'hint', 'Document without a main landmark', function (text) {
  const b = /<body\b/i.exec(text);
  if (!b || /<main\b|role\s*=\s*['"]main['"]/i.test(text)) return [];
  return [lineAt(text, b.index)];
}, { exts: ['.html', '.htm'] });

// Viewport and layout checks below read source text only. Measured overflow needs a rendered page.
fileRule('CS-RS-001', 'resp', 'warn', 'Document without a viewport meta tag', function (text) {
  const h = /<html\b/i.exec(text);
  if (!h || /<meta\b[^>]*name\s*=\s*['"]viewport['"]/i.test(text)) return [];
  return [lineAt(text, h.index)];
}, { exts: ['.html', '.htm'] });
lineRule('CS-RS-002', 'resp', 'hint', 'Section height set to 100vh', function (l) {
  return /(?:^|[\s;{])(?:min-)?height\s*:\s*100vh\b/.test(l) || /(?:^|[\s'"`])(?:min-)?h-screen\b/.test(l);
});
lineRule('CS-RS-003', 'resp', 'hint', 'Grid with fixed pixel tracks', function (l) {
  const m = /grid-template-columns\s*:([^;}]*)/i.exec(l);
  if (!m) return false;
  return /\b\d{3,4}px/.test(m[1].replace(/minmax\([^)]*\)/gi, ''));
});
lineRule('CS-RS-004', 'resp', 'hint', 'Breakpoint copied from a device width', function (l) {
  return /@media[^{]*\(\s*(?:max|min)-width\s*:\s*(?:360|375|390|412|414|428)px\s*\)/i.test(l);
});
fileRule('CS-RS-005', 'resp', 'warn', 'Tailwind grid columns with no responsive variant', function (text) {
  if (/(?:sm|md|lg|xl|2xl):grid-cols-/.test(text)) return [];
  const m = /(?<![:\w-])grid-cols-(?:[2-9]|1[0-2])(?![\w-])/.exec(text);
  return m ? [lineAt(text, m.index)] : [];
});
fileRule('CS-RS-006', 'resp', 'hint', 'Desktop-sized section padding with no mobile step', function (text) {
  if (/(?:sm|md|lg|xl|2xl):py-/.test(text)) return [];
  const m = /(?<![:\w-])py-(?:24|28|32|36|40)(?![\w-])/.exec(text);
  return m ? [lineAt(text, m.index)] : [];
});
fileRule('CS-RS-007', 'resp', 'warn', 'Large fixed font size with no responsive scaling', function (text) {
  if (/@media|@container|clamp\(/.test(text)) return [];
  const hits = [];
  const re = /font-size\s*:\s*(\d{2,3})px/g;
  let m;
  while ((m = re.exec(text)) !== null) if (parseInt(m[1], 10) >= 48) hits.push(lineAt(text, m.index));
  return hits;
}, { exts: ['.css', '.scss', '.html', '.htm', '.vue', '.svelte'] });
fileRule('CS-RS-008', 'resp', 'hint', 'Long stylesheet with no media or container query', function (text, lines) {
  if (lines.length < 80 || /@media|@container|clamp\(/.test(text)) return [];
  return [1];
}, { exts: ['.css', '.scss'] });
fileRule('CS-RS-009', 'resp', 'hint', 'Fixed bottom bar with no safe-area padding', function (text, lines) {
  if (/safe-area/.test(text)) return [];
  const hits = [];
  const re = /\{[^{}]*position\s*:\s*fixed[^{}]*\}/g;
  let m;
  while ((m = re.exec(text)) !== null) if (/(?<![-\w])bottom\s*:\s*0/.test(m[0])) hits.push(lineAt(text, m.index));
  lines.forEach(function (l, i) {
    if (/(?:^|[\s'"`])fixed\b/.test(l) && /(?:^|[\s'"`])bottom-0\b/.test(l)) hits.push(i + 1);
  });
  return hits;
});
lineRule('CS-RS-010', 'resp', 'hint', 'Wide fixed minimum width', function (l) {
  const m = /(?:^|[{;])\s*min-width\s*:\s*(\d{3,4})px/.exec(l);
  return !!m && parseInt(m[1], 10) >= 500;
});

// Page-load checks below read source text only. They never report a measured web vitals number.
fileRule('CS-PF-001', 'perf', 'warn', 'Media element without dimensions', function (text) {
  const hits = [];
  const re = /<(?:img|video|iframe)\b(?:=>|[^>])*>/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const t = m[0];
    if (/\{\s*\.\.\./.test(t) || /aspect-/i.test(t)) continue;
    if (/\bwidth\s*=/i.test(t) && /\bheight\s*=/i.test(t)) continue;
    if (/(?:^|[\s'"])(?:w|size)-\S+/.test(t) && /(?:^|[\s'"])h-\S+/.test(t)) continue;
    hits.push(lineAt(text, m.index));
  }
  return hits;
});
fileRule('CS-PF-002', 'perf', 'warn', 'Hero image loaded lazily', function (text) {
  const hits = [];
  const doc = /<html\b/i.test(text);
  const re = /<img\b(?:=>|[^>])*>/gi;
  let first = true;
  let m;
  while ((m = re.exec(text)) !== null) {
    const lazy = /loading\s*=\s*\{?['"]lazy['"]/i.test(m[0]);
    if (lazy && (/hero/i.test(m[0]) || (doc && first))) hits.push(lineAt(text, m.index));
    first = false;
  }
  return hits;
});
fileRule('CS-PF-003', 'perf', 'warn', 'Render-blocking third-party script in head', function (text) {
  const h = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(text);
  if (!h || !h[1]) return [];
  const hits = [];
  const base = h.index + h[0].indexOf(h[1]);
  const re = /<script\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(h[1])) !== null) {
    if (!/\bsrc\s*=\s*['"](?:https?:)?\/\//i.test(m[1])) continue;
    if (/\b(?:async|defer)\b|type\s*=\s*['"]module['"]/i.test(m[1])) continue;
    hits.push(lineAt(text, base + m.index));
  }
  return hits;
}, { exts: ['.html', '.htm'] });
fileRule('CS-PF-004', 'perf', 'hint', 'Document without a doctype', function (text) {
  const h = /<html\b/i.exec(text);
  if (!h || /<!doctype\s+html/i.test(text)) return [];
  return [lineAt(text, h.index)];
}, { exts: ['.html', '.htm'] });
lineRule('CS-PF-005', 'perf', 'warn', 'Insecure http:// resource on the page', function (l) {
  const host = 'http:\\/\\/(?!localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0)';
  return new RegExp('\\bsrc\\s*=\\s*[\'"]' + host + '|<link\\b[^>]*\\bhref\\s*=\\s*[\'"]' + host + '|url\\(\\s*[\'"]?' + host, 'i').test(l);
});
lineRule('CS-PF-006', 'perf', 'warn', 'Third-party script with no pinned version', function (l) {
  if (!/<script\b[^>]*\bsrc\s*=/i.test(l)) return false;
  if (/@latest\b|\/latest\//i.test(l)) return /https?:\/\/|\/\//.test(l);
  const m = /(?:unpkg\.com|cdn\.jsdelivr\.net\/npm)\/(@[^\/@'"]+\/[^\/@'"]+|[^\/@'"]+)(@[^\/'"]*)?/i.exec(l);
  return !!m && !m[2];
});

module.exports = {
  RULES: RULES,
  EXT: EXT,
  GROUP_EXT: GROUP_EXT,
  RULE_DOC: RULE_DOC,
  colorInfo: colorInfo,
  isToolingPath: isToolingPath,
  phraseRegex: phraseRegex
};
