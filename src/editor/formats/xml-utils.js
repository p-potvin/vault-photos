'use strict';

function escapeXml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function unescapeXml(str) {
    if (!str) return '';
    return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, entity) => {
        if (entity === 'amp') return '&';
        if (entity === 'lt') return '<';
        if (entity === 'gt') return '>';
        if (entity === 'quot') return '"';
        if (entity === 'apos') return "'";
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const cp = parseInt(entity.slice(2), 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        }
        if (entity.startsWith('#')) {
            const cp = parseInt(entity.slice(1), 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        }
        return '';
    });
}

function parseAttributes(attrText) {
    const attrs = {};
    if (!attrText) return attrs;
    const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = attrRe.exec(attrText)) !== null) {
        attrs[m[1]] = unescapeXml(m[2] !== undefined ? m[2] : m[3]);
    }
    return attrs;
}

/**
 * Lightweight recursive XML parser for Krita `maindoc.xml` and OpenRaster `stack.xml`.
 * Returns the root element `{ tag, attrs, children, text }`.
 */
function parseXmlDocument(xmlString) {
    if (typeof xmlString !== 'string') {
        throw new Error('XML input must be a string');
    }
    // Strip UTF-8 BOM
    const xml = xmlString.charCodeAt(0) === 0xfeff ? xmlString.slice(1) : xmlString;
    const rootHolder = { tag: '#document', attrs: {}, children: [], text: '' };
    const stack = [rootHolder];

    let i = 0;
    const len = xml.length;

    while (i < len) {
        const lt = xml.indexOf('<', i);
        if (lt === -1) {
            const tail = xml.slice(i).trim();
            if (tail && stack.length > 0) stack[stack.length - 1].text += unescapeXml(tail);
            break;
        }
        if (lt > i) {
            const textChunk = xml.slice(i, lt);
            if (textChunk.trim() && stack.length > 0) {
                stack[stack.length - 1].text += unescapeXml(textChunk);
            }
        }

        if (xml.startsWith('<!--', lt)) {
            const endComment = xml.indexOf('-->', lt + 4);
            i = endComment === -1 ? len : endComment + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', lt)) {
            const endCdata = xml.indexOf(']]>', lt + 9);
            const content = endCdata === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, endCdata);
            if (stack.length > 0) stack[stack.length - 1].text += content;
            i = endCdata === -1 ? len : endCdata + 3;
            continue;
        }
        if (xml.startsWith('<?', lt)) {
            const endPi = xml.indexOf('?>', lt + 2);
            i = endPi === -1 ? len : endPi + 2;
            continue;
        }
        if (xml.startsWith('<!', lt)) {
            // DOCTYPE or declaration (may contain internal subset [...])
            let pos = lt + 2;
            let bracketDepth = 0;
            while (pos < len) {
                const ch = xml[pos];
                if (ch === '[') bracketDepth++;
                else if (ch === ']' && bracketDepth > 0) bracketDepth--;
                else if (ch === '>' && bracketDepth === 0) {
                    pos++;
                    break;
                }
                pos++;
            }
            i = pos;
            continue;
        }

        // Find matching '>' respecting quoted attribute values
        let gt = lt + 1;
        let quote = null;
        while (gt < len) {
            const ch = xml[gt];
            if (quote) {
                if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
            gt++;
        }
        if (gt >= len) break;

        const inner = xml.slice(lt + 1, gt).trim();
        i = gt + 1;
        if (!inner) continue;

        if (inner.startsWith('/')) {
            const closeTag = inner.slice(1).trim();
            while (stack.length > 1) {
                const popped = stack.pop();
                if (popped.tag === closeTag || popped.tag.toLowerCase() === closeTag.toLowerCase()) break;
            }
            continue;
        }

        const selfClosing = inner.endsWith('/');
        const tagBody = selfClosing ? inner.slice(0, -1).trim() : inner;
        const spaceIdx = tagBody.search(/\s/);
        const tag = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
        const attrPart = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);
        const node = {
            tag,
            attrs: parseAttributes(attrPart),
            children: [],
            text: '',
        };
        stack[stack.length - 1].children.push(node);
        if (!selfClosing) {
            stack.push(node);
        }
    }

    if (rootHolder.children.length === 0) {
        throw new Error('XML document contains no root element');
    }
    return rootHolder.children[0];
}

function findChild(node, tagName) {
    if (!node || !Array.isArray(node.children)) return null;
    const lower = tagName.toLowerCase();
    return node.children.find(c => c.tag === tagName || c.tag.toLowerCase() === lower) || null;
}

function findChildren(node, tagName) {
    if (!node || !Array.isArray(node.children)) return [];
    const lower = tagName.toLowerCase();
    return node.children.filter(c => c.tag === tagName || c.tag.toLowerCase() === lower);
}

module.exports = {
    escapeXml,
    unescapeXml,
    parseXmlDocument,
    findChild,
    findChildren,
};
