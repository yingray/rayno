import { describe, expect, it } from 'vitest';
import { fromMarkdown } from 'mdast-util-from-markdown';
import remarkGfm from 'remark-gfm';
import { linkBoundary, remarkLinkBoundary } from './linkBoundary';
import { markdownText, remarkPlugins } from './recapQuote';

type Node = { type: string; url?: string; value?: string; children?: Node[] };

function links(markdown: string): Array<[string, string]> {
  const data: { micromarkExtensions?: never[]; fromMarkdownExtensions?: never[] } = {};
  (remarkGfm as unknown as (this: unknown) => void).call({ data: () => data });
  const tree = fromMarkdown(markdown, { extensions: data.micromarkExtensions, mdastExtensions: data.fromMarkdownExtensions }) as Node;
  remarkLinkBoundary()(tree);
  const out: Array<[string, string]> = [];
  const text = (node: Node): string => node.value ?? (node.children || []).map(text).join('');
  const visit = (node: Node) => { if (node.type === 'link') out.push([node.url!, text(node)]); node.children?.forEach(visit); };
  visit(tree);
  return out;
}

describe('linkBoundary', () => {
  it('should end a bare URL before a full-width period', () => {
    const url = 'https://demo-laptop.example.com:8896';
    expect(links(`比較頁做好了：${url}。頁面會並排播放 6 支影片`)).toEqual([[url, url]]);
  });

  it.each([
    ['https://example.com/a，然後', 'https://example.com/a'],
    ['（https://example.com/a?b=1）', 'https://example.com/a?b=1'],
    ['「https://example.com/a」', 'https://example.com/a'],
    ['https://example.com/a.。下一句', 'https://example.com/a'],
    ['https://example.com/a…', 'https://example.com/a'],
    ['https://example.com/a、https://example.com/b。', 'https://example.com/a'],
  ])('should end the URL in %s at the mark', (markdown, url) => {
    expect(links(markdown)[0]).toEqual([url, url]);
  });

  it('should keep both URLs when a full-width mark separates them', () => {
    expect(links('https://example.com/a、https://example.com/b。').map(([url]) => url))
      .toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(links('（https://example.com/a）與（https://example.com/b.）。').map(([url]) => url))
      .toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('should add the scheme to a www URL', () => {
    expect(links('請看 www.example.com/a。謝謝')).toEqual([['http://www.example.com/a', 'www.example.com/a']]);
  });

  it('should keep raw CJK letters in a path', () => {
    const url = 'https://zh.wikipedia.org/wiki/台灣';
    expect(links(`${url}。`)).toEqual([[url, url]]);
    expect(links(url)).toEqual([[url, url]]);
  });

  it.each([
    '[https://example.com/a。b](https://example.com/a。b)',
    '<https://example.com/a。b>',
    '[說明。](https://example.com/a)',
  ])('should keep the explicit link %s', (markdown) => {
    expect(links(markdown)[0][0]).toContain(markdown.includes('說明') ? 'https://example.com/a' : '。');
  });

  it('should keep a URL that has no host before the mark', () => {
    expect(linkBoundary('https://。example.com')).toBe(-1);
  });

  it('should keep the text of the reply for recap targets', () => {
    expect(remarkPlugins).toContain(remarkLinkBoundary);
    expect(markdownText('看 https://example.com/a。頁面會並排播放')).toContain('看 https://example.com/a。頁面會並排播放');
  });
});
