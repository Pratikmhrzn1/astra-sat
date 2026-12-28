import katex from 'katex';

const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Question text to HTML. Everything is escaped except what we make ourselves: formulas between $…$ or $$…$$
 * (drawn by KaTeX) and <u>underline</u>, the only formatting SAT questions use. A dollar amount stays text:
 * a closing $ may not follow a space or be followed by a digit, and \$ is always a plain dollar.
 */
export function richHtml(text: string): string {
  return text
    .split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s)\$(?!\d))/g)
    .map((part, i) => {
      if (i % 2 === 1) {
        // $…$ and \(…\) are inline; $$…$$ and \[…\] are display. The AI tutor tends to use the backslash forms.
        const display = part.startsWith('$$') || part.startsWith('\\[');
        const wide = part.startsWith('$$') || part.startsWith('\\[') || part.startsWith('\\(');
        const latex = part.slice(wide ? 2 : 1, wide ? -2 : -1);
        return katex.renderToString(latex, { displayMode: display, throwOnError: false });
      }
      return escape(part).replace(/\\\$/g, '$$').replace(/&lt;(\/?)u&gt;/g, '<$1u>').replace(/\n/g, '<br>');
    })
    .join('');
}

/** Shows text the way a student should see it: safe, with maths drawn. */
export function Rich({ text, className = '' }: { text: string; className?: string }) {
  return <span className={className} dangerouslySetInnerHTML={{ __html: richHtml(text) }} />;
}
