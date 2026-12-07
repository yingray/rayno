// GFM ends a bare URL only at whitespace or `<`. Chinese and Japanese text has no space after a URL,
// so the link takes the full-width punctuation and the sentence that follows it.
// This plugin ends a bare URL at the first full-width or CJK punctuation mark.

type Node = {
  type: string; url?: string; value?: string; children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

// CJK symbols and punctuation, full-width and half-width punctuation forms, and the dashes, quotes, and ellipsis of CJK text.
const BOUNDARY = /[　-〿！-／：-＠［-｀｛-･—‘’“”…]/;
// GFM removes these marks from the end of a bare URL.
const TRAILING = /[.,:;!?*_~'"]+$/;

/**
 * The index where a bare URL must end, or -1 when the URL is correct.
 * A raw CJK letter stays in the URL, because a path can contain it.
 */
export function linkBoundary(text: string): number {
  const mark = BOUNDARY.exec(text);
  if (!mark) return -1;
  const end = text.slice(0, mark.index).replace(TRAILING, '').length;
  // Keep the node unchanged when no host stays before the mark.
  return /^(?:https?:\/\/|www\.)[^/?#]/i.test(text.slice(0, end)) ? end : -1;
}

// True for a URL that the author typed as plain text. `[text](url)` and `<url>` have a longer source than their text.
function isBareLink(node: Node, text: string): boolean {
  const start = node.position?.start.offset, end = node.position?.end.offset;
  if (start !== undefined && end !== undefined && end - start !== text.length) return false;
  return node.url === text || node.url === 'http://' + text;
}

// A bare URL in the text after a boundary. GFM put that text in the first link, so it found no other URL there.
const NEXT_URL = /https?:\/\/[^\s<]+/i;

// The nodes for the text after a boundary: plain text, and a link for each URL that follows.
function restNodes(text: string): Node[] {
  const out: Node[] = [];
  for (let match = NEXT_URL.exec(text); match; match = NEXT_URL.exec(text)) {
    const boundary = linkBoundary(match[0]);
    const url = boundary < 0 ? match[0].replace(TRAILING, '') : match[0].slice(0, boundary);
    if (!/^https?:\/\/[^/?#]/i.test(url)) break;
    out.push({ type: 'text', value: text.slice(0, match.index) }, { type: 'link', url, children: [{ type: 'text', value: url }] });
    text = text.slice(match.index + url.length);
  }
  if (text) out.push({ type: 'text', value: text });
  return out.filter(node => node.type !== 'text' || node.value);
}

function split(parent: Node) {
  const children = parent.children;
  if (!children) return;
  for (let index = 0; index < children.length; index++) {
    const node = children[index], label = node.children?.[0];
    if (node.type !== 'link' || node.children?.length !== 1 || label?.type !== 'text' || typeof label.value !== 'string') {
      split(node);
      continue;
    }
    const text = label.value, end = isBareLink(node, text) ? linkBoundary(text) : -1;
    if (end < 0) continue;
    const rest = restNodes(text.slice(end));
    children.splice(index, 1, {
      type: 'link', url: node.url!.slice(0, node.url!.length - (text.length - end)),
      children: [{ type: 'text', value: text.slice(0, end) }],
    }, ...rest);
    index += rest.length;
  }
}

/** A remark plugin that ends each bare URL before full-width punctuation. */
export function remarkLinkBoundary() {
  return (tree: Node) => split(tree);
}
