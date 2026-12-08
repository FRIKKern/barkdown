// XML 1.0 names without a colon. A qualified name has at most one prefix.
const nameStart = String.raw`A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}`;
const name = `[${nameStart}][${nameStart}0-9.\\-\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*`;
const qualified = `${name}(?::${name})?`;
const tagName = new RegExp(`<(/?)(${qualified})`, 'uy');
const attribute = new RegExp(`[ \\t\\r\\n]+(${qualified})[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"([^"<]*)"|'([^'<]*)')`, 'uy');
const tagEnd = /[ \t\r\n]*(\/?)>/y;
const processingInstruction = new RegExp(`<\\?((?:${qualified}))(?:[ \\t\\r\\n]+[\\s\\S]*?)?\\?>`, 'uy');
const declaration = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])1\.0\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(["'])[Uu][Tt][Ff]-8\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(["'])(?:yes|no)\3)?[ \t\r\n]*\?>/;
const invalidChar = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const whitespace = /^[ \t\r\n]*$/;
const svgNamespace = 'http://www.w3.org/2000/svg';
const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';
const xmlnsNamespace = 'http://www.w3.org/2000/xmlns/';
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

function checkSvg(bytes) {
  const invalid = reason => { throw Error(`expected well-formed SVG XML (${reason})`); };
  let xml;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    invalid('invalid UTF-8');
  }
  const checkPersonalPath = value => {
    if (value.includes('/Users/')) throw Error('contains a /Users/ personal path');
  };
  checkPersonalPath(xml);
  if (invalidChar.test(xml)) invalid('invalid XML character');

  const decodeReferences = text => {
    const decoded = text.replace(/&(?:(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)?/g, (_, ref) => {
      if (!ref) invalid('invalid entity or character reference');
      if (entities.has(ref)) return entities.get(ref);
      const codepoint = ref.startsWith('#x') ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      if (codepoint > 0x10FFFF) invalid('invalid character reference');
      const char = String.fromCodePoint(codepoint);
      if (invalidChar.test(char)) invalid('invalid character reference');
      return char;
    });
    checkPersonalPath(decoded);
    return decoded;
  };

  const stack = [];
  const defaultNamespaces = Object.assign(Object.create(null), { xml: xmlNamespace });
  let sawRoot = false;
  let cursor = declaration.exec(xml)?.[0].length ?? 0;
  const atCursor = pattern => {
    pattern.lastIndex = cursor;
    const match = pattern.exec(xml);
    if (match) cursor = pattern.lastIndex;
    return match;
  };

  while (cursor < xml.length) {
    if (xml[cursor] !== '<') {
      const [content] = atCursor(/[^<]+/y);
      if (stack.length === 0 && !whitespace.test(content)) invalid('text outside the SVG root');
      if (content.includes(']]>')) invalid('unexpected CDATA terminator');
      decodeReferences(content);
      continue;
    }
    if (xml.startsWith('<!--', cursor)) {
      if (!atCursor(/<!--(?:[^-]|-(?!-))*-->/y)) invalid('invalid comment');
      continue;
    }
    if (xml.startsWith('<![CDATA[', cursor)) {
      if (stack.length === 0 || !atCursor(/<!\[CDATA\[[\s\S]*?\]\]>/y)) invalid('invalid CDATA section');
      continue;
    }
    if (xml.startsWith('<?', cursor)) {
      const instruction = atCursor(processingInstruction);
      if (!instruction || instruction[1].toLowerCase() === 'xml') invalid('invalid processing instruction or XML declaration');
      continue;
    }

    // Brand art is self-contained and uses no DTD or custom entity definitions.
    const tag = atCursor(tagName);
    if (!tag) invalid('invalid tag or declaration');
    const [, closing, tagLabel] = tag;
    if (closing) {
      if (!atCursor(/[ \t\r\n]*>/y) || stack.pop()?.label !== tagLabel) invalid('mismatched closing tag');
      continue;
    }

    const attributes = new Map();
    for (let attr; (attr = atCursor(attribute));) {
      if (attributes.has(attr[1])) invalid('duplicate attribute');
      attributes.set(attr[1], decodeReferences(attr[2] ?? attr[3]));
    }
    const end = atCursor(tagEnd);
    if (!end) invalid('invalid attribute or tag ending');

    let namespaces = stack.at(-1)?.namespaces ?? defaultNamespaces;
    for (const [key, uri] of attributes) {
      if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
      const prefix = key === 'xmlns' ? '' : key.slice(6);
      if (prefix === 'xmlns' || (prefix && !uri) || uri === xmlnsNamespace ||
          (prefix === 'xml') !== (uri === xmlNamespace)) invalid('invalid namespace declaration');
      namespaces = Object.assign(Object.create(namespaces), { [prefix]: uri });
    }
    const expandedName = (label, useDefault) => {
      const parts = label.split(':');
      if (parts.length === 1) return [useDefault ? namespaces[''] ?? '' : '', parts[0]];
      if (!namespaces[parts[0]]) invalid('undeclared namespace prefix');
      return [namespaces[parts[0]], parts[1]];
    };
    const [namespace, localName] = expandedName(tagLabel, true);
    if (stack.length === 0) {
      if (sawRoot || localName !== 'svg' || (namespace && namespace !== svgNamespace)) invalid('expected a single <svg> root');
      sawRoot = true;
    }
    const expandedAttributes = new Set();
    for (const key of attributes.keys()) {
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      const expanded = JSON.stringify(expandedName(key, false));
      if (expandedAttributes.has(expanded)) invalid('duplicate attribute');
      expandedAttributes.add(expanded);
    }
    if (!end[1]) stack.push({ label: tagLabel, namespaces });
  }
  if (!sawRoot || stack.length) invalid('missing or unclosed SVG root');
}

module.exports = { checkSvg };
