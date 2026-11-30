// Finds user-visible text written straight into the Wallet's code instead of the string table
// (src/strings/en.ts). Used by test/strings.test.ts (fails when any is found) and by the one-time
// conversion script that moved the 0.12 strings into the table. Adapted from the Shop's scanner
// (shop-mode/test/scan-strings.mjs) for the wallet's helpers: h(), append(), button(), note(), field() ...
//
// "Visible text" means a string or template literal with letters in it, in one of these positions:
//   - a child of el(tag, props, ...children), put(node, ...children), node.append/prepend/replaceChildren;
//   - the value of a text attribute in el()'s props: aria-label, placeholder, title, alt, aria-description;
//   - assigned to .textContent / .innerText / .title / .placeholder, or setAttribute('aria-label'|'title'|'placeholder', ...);
//   - an argument of announce(), flashState(), setState(), guard(), askPin(), makeModal(), flashButton(), toast();
// and, anywhere else (returned, in arrays and objects, pushed to lists), any literal that reads like prose:
// starts with a capital letter followed by a lower-case one, or has two words, or ends in . : ? ! …
// Code-like strings are never counted: CSS classes, ids, event names, storage keys, selectors, URLs, tickers
// (DOGE, USD), comparisons, switch cases, types, imports, thrown developer errors.
import ts from 'typescript';
import { readFileSync } from 'node:fs';

/** The wallet's CSS class names: a literal made only of these is a class list, not text. */
const CSS_CLASSES = new Set([...readFileSync(new URL('../src/static/app.css', import.meta.url), 'utf8').matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
const classList = (s) => {
  const toks = s.replace(/\{\}/g, ' ').trim().split(/\s+/).filter(Boolean);
  return toks.length > 0 && toks.every((w) => CSS_CLASSES.has(w) || /^[a-z]+-[a-z-]*$/.test(w));
};

const TEXT_ATTRS = new Set(['text', 'aria-label', 'placeholder', 'title', 'alt', 'aria-description', 'aria-roledescription', 'aria-valuetext']);
const TEXT_PROPS = new Set(['textContent', 'innerText', 'title', 'placeholder']);
const TEXT_CALLS = new Map([
  ['announce', 0], ['toast', 0], ['button', 0], ['chip', 0], ['listRow', 0], ['listGroup', 0], ['screenHeader', 0],
  ['setFieldError', 1], ['fail', 0], ['say', 0], ['report', 0], ['fatal', 0], ['stateBox', 1], ['stateCard', 1],
]);
const CHILD_CALLS = new Set(['h', 'append', 'note', 'stateBox', 'stateCard']);
const APPEND_METHODS = new Set(['append', 'prepend', 'replaceChildren', 'createTextNode']);
const CODE_CALLS = new Set([
  'querySelector', 'querySelectorAll', 'getElementById', 'closest', 'matches', 'addEventListener', 'removeEventListener',
  'matchMedia', 'getItem', 'setItem', 'removeItem', 'createElement', 'toggleAttribute', 'getAttribute', 'removeAttribute',
  'hasAttribute', 'setProperty', 'getPropertyValue', 'includes', 'startsWith', 'endsWith', 'split', 'replace', 'replaceAll',
  'indexOf', 'test', 'exec', 'match', 'fetch', 'postMessage', 'BroadcastChannel', 'open', 'transaction', 'objectStore',
  'createObjectStore', 'createIndex', 'index', 'deleteObjectStore', 'padStart', 'padEnd', 'join', 'toggle', 'add', 'remove', 'contains',
  'pushState', 'request', 'getDirectoryHandle', 'getFileHandle', 'queryPermission', 'requestPermission', 'Error', 'RangeError', 'TypeError',
  'Event', 'CustomEvent', 'DOMException', 'MigrationError', 'Blob', 'File', 'URL', 'RegExp', 'NumberFormat', 'DateTimeFormat', 'PluralRules', 'toLocaleString',
  'toLocaleDateString', 'toLocaleTimeString', 'dispatchEvent', 'execCommand', 'emit', 'record', 'mark', 'scrollIntoView', 'warn', 'log', 'error',
]);
const NON_TEXT_KEYS = /^(class|id|type|role|for|href|src|rel|target|name|value|accept|autocomplete|inputmode|enterkeyhint|autocapitalize|autocorrect|spellcheck|maxlength|minlength|tabindex|width|height|loading|decoding|lang|dir|pattern|min|max|step|form|method|action|draggable|hidden|disabled|selected|checked|download|kind|kindOf|state|status|key|unit|currency|colour|color|cls|tag|code|format|media|sizes|style|data-[\w-]+|aria-(hidden|live|controls|labelledby|describedby|checked|selected|pressed|expanded|current|modal|invalid|haspopup|orientation|atomic|busy|level|posinset|setsize|valuemax|valuemin|valuenow|owns|activedescendant|disabled|readonly|required|sort))$/;

/** The static text of a literal ({} for template holes). */
export function staticText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((s) => '{}' + s.literal.text).join('');
  return null;
}

const hasWords = (s) => /[A-Za-z]{2,}/.test(s.replace(/\{\}/g, ' '));
/** Letters only in upper case and digits: tickers and codes (DOGE, USD, PIN, 80mm stays code by other rules). */
const tickerOnly = (s) => !/[a-z]/.test(s) && !/[A-Z]{5,}/.test(s);
const codeLike = (s) => {
  const t = s.trim();
  if (!t) return true;
  if (/^[A-Z][A-Z0-9_]*$/.test(t) || /^[A-Z][A-Za-z0-9]*(Error|Wait)$/.test(t)) return true; // codes, error names
  if (classList(t)) return true;
  if (/^(https?:|mailto:|data:|\/|\.\/|#|\.\.)/.test(t)) return true;
  if (/[<>{};=]/.test(t.replace(/\{\}/g, '')) && !/[A-Za-z]{2,} [a-z]{2,} [a-z]{2,}/.test(t)) return true;
  if (/^[\w$.-]+\/[\w$./-]+$/.test(t)) return true; // paths, mime types
  const toks = t.split(/\s+/);
  if (toks.every((w) => /^[a-z][a-z0-9-]*$/.test(w)) && toks.some((w) => w.includes('-'))) return true; // CSS classes
  if (toks.length === 1 && /^[a-z][a-zA-Z0-9_.]*$/.test(t) && /[A-Z_.]/.test(t)) return true; // identifiers, keys
  if (/^[a-z]+(\.[a-z]+)+$/.test(t)) return true; // dotted keys
  if (/^[a-z]+:$/.test(t)) return true; // URI schemes
  return false;
};
const proseLike = (s) => {
  const t = s.replace(/\{\}/g, ' xx ').trim();
  return /^[A-Z][a-z]/.test(t) || /^\d+ [a-z]{3,}/.test(t) || /[A-Z]{5,}/.test(t) || /[A-Za-z]{2,}[,']?\s+[A-Za-z]{2,}/.test(t) || /[A-Za-z]{2,}\s+[A-Za-z]\s+[A-Za-z]{2,}/.test(t) || /[a-z][.:?!…]$/.test(t);
};

function calleeName(call) {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return '';
}

/**
 * Where a literal ends up: climbs through parentheses, ?:, ||, ??, &&, + and template holes to the position
 * that uses the value. Returns 'text', 'code' or 'other'.
 */
export function positionOf(node) {
  let cur = node;
  for (;;) {
    const p = cur.parent;
    if (!p) return 'other';
    if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression?.(p)) { cur = p; continue; }
    if (ts.isConditionalExpression(p)) { if (p.condition === cur) return 'code'; cur = p; continue; }
    if (ts.isBinaryExpression(p)) {
      const k = p.operatorToken.kind;
      if (k === ts.SyntaxKind.EqualsEqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsEqualsToken || k === ts.SyntaxKind.EqualsEqualsToken || k === ts.SyntaxKind.ExclamationEqualsToken || k === ts.SyntaxKind.InKeyword || k === ts.SyntaxKind.InstanceOfKeyword) return 'code';
      if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken || k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.PlusToken) { cur = p; continue; }
      if (k === ts.SyntaxKind.EqualsToken && p.right === cur) {
        const l = p.left;
        if (ts.isPropertyAccessExpression(l) && TEXT_PROPS.has(l.name.text)) return 'text';
        if (ts.isPropertyAccessExpression(l) && (l.name.text === 'className' || l.name.text === 'id')) return 'code';
        return 'other';
      }
      return 'other';
    }
    if (ts.isTemplateSpan(p)) { cur = p.parent; continue; }
    if (ts.isCaseClause(p) || ts.isLiteralTypeNode(p) || ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isElementAccessExpression(p) || ts.isExternalModuleReference(p)) return 'code';
    if (ts.isPropertyAssignment(p)) {
      if (p.name === cur) return 'code';
      const k = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : '';
      if (TEXT_ATTRS.has(k)) return 'text';
      const obj = p.parent;
      const call = obj && obj.parent;
      const inProps = call && ts.isCallExpression(call) && calleeName(call) === 'h' && call.arguments[1] === obj;
      if (inProps ? NON_TEXT_KEYS.test(k) : /^(class|id|type|role|key|kind|status|state|currency|unit|tag|code|colour|color|ev|format|mode|name|href|src|accept)$/.test(k) && !/[A-Z][a-z]+ [a-z]/.test(staticText(node) ?? '')) return 'code';
      return 'other';
    }
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
      const name = calleeName(p);
      const i = (p.arguments ?? []).indexOf(cur);
      if (i < 0) return 'code';
      if (CODE_CALLS.has(name)) return 'code';
      if (CHILD_CALLS.has(name)) return i >= 1 ? 'text' : 'code';
      if (name === 'field') return i === 0 || i === 2 ? 'text' : 'code';
      if (APPEND_METHODS.has(name)) return 'text';
      if (name === 'setAttribute') {
        if (i === 0) return 'code';
        const a0 = p.arguments[0];
        return a0 && ts.isStringLiteral(a0) && TEXT_ATTRS.has(a0.text) ? 'text' : 'code';
      }
      if (name === 'button' && i >= 2) return 'code';
      if (name === 'icon') return 'code';
      if (TEXT_CALLS.has(name)) return TEXT_CALLS.get(name) === i ? 'text' : 'other';
      if (name === 't' || name === 'tp' || name === 'tEn') return 'code';
      return 'other';
    }
    if (ts.isThrowStatement(p)) return 'code';
    return 'other';
  }
}

/** True when the literal is inside a template hole (its template is the candidate). */
function insideTemplate(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isTemplateSpan(cur)) return true;
    if (ts.isStatement(cur) || ts.isPropertyAssignment(cur) || ts.isCallExpression(cur) || ts.isArrowFunction(cur)) return false;
    cur = cur.parent;
  }
  return false;
}

/** A template hole holds a literal with words ("item" in `${n} ${n === 1 ? 'item' : 'items'}`). */
function holeWords(tpl) {
  let found = false;
  const look = (n) => {
    if (found) return;
    if (ts.isTemplateExpression(n) || ts.isCallExpression(n) || ts.isArrowFunction(n)) return;
    const t = staticText(n);
    if (t !== null && hasWords(t) && !codeLike(t) && positionOf(n) !== 'code') found = true;
    ts.forEachChild(n, look);
  };
  for (const s of tpl.templateSpans) look(s.expression);
  return found;
}

/** Every visible-text literal of one source file: [{ node, text, pos: 'text'|'other', line }]. */
export function scanSource(fileName, source) {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const out = [];
  const visit = (node) => {
    const text = staticText(node);
    if (text !== null && !ts.isImportDeclaration(node.parent) && !ts.isExportDeclaration(node.parent)) {
      const words = hasWords(text) || (ts.isTemplateExpression(node) && holeWords(node));
      if (words && !tickerOnly(text + (ts.isTemplateExpression(node) && holeWords(node) ? ' x' : '')) && !codeLike(text) && !(insideTemplate(node) && !proseLike(text))) {
        const pos = positionOf(node);
        if (pos === 'text' || (pos === 'other' && (proseLike(text) || (ts.isTemplateExpression(node) && holeWords(node) && /[A-Za-z]{2,}|:/.test(text))))) {
          out.push({ node, text, pos, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
        }
      }
      if (ts.isTemplateExpression(node)) {
        // Literals inside the holes are scanned too (they may be text the template shows).
        for (const s of node.templateSpans) ts.forEachChild(s.expression, visit), visitSelf(s.expression);
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  const visitSelf = (n) => {
    const text = staticText(n);
    if (text !== null && hasWords(text) && !tickerOnly(text) && !codeLike(text) && proseLike(text)) out.push({ node: n, text, pos: 'hole', line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 });
  };
  visit(sf);
  return { sf, found: out };
}

export function scanFile(path) {
  return scanSource(path, readFileSync(path, 'utf8')).found.map(({ text, pos, line }) => ({ file: path, line, pos, text }));
}
