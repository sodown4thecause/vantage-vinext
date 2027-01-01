/** A small, safe markdown subset rendered as React elements. No raw HTML. */
import type { ReactNode } from "react";

import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]{1,300})\]\(([^()\s]{1,2000})\)|(https?:\/\/[^\s<>()[\]"'`]{1,2000})/g;

function link(href: string, label: string, key: number): ReactNode {
  const url = parseSafeHttpUrl(href);
  if (!url) return label;
  return (
    <a key={key} href={url.href} title={url.href} target="_blank" rel="noopener noreferrer nofollow" className="break-words text-orange-300 underline">
      {label}
    </a>
  );
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, bold, code, label, target, bare] = match;
    out.push(text.slice(last, match.index));
    const key = match.index;
    if (bold) out.push(<strong key={key} className="font-semibold text-neutral-100">{bold}</strong>);
    else if (code) out.push(<code key={key} className="rounded bg-white/10 px-1 py-0.5 text-[0.85em]">{code}</code>);
    else if (label) out.push(link(target, label, key));
    else {
      const trimmed = bare.replace(/[.,;:!?]+$/, "");
      out.push(link(trimmed, trimmed, key), bare.slice(trimmed.length));
    }
    last = match.index + whole.length;
  }
  out.push(text.slice(last));
  return out;
}

const ITEM = /^\s*(?:([-*])|\d{1,3}[.)])\s+(.*)$/;

export function Prose({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const lines = text.split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) out.push(<p key={out.length} className="whitespace-pre-wrap break-words">{inline(paragraph.join("\n"))}</p>);
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const item = ITEM.exec(line);
    if (line.trimStart().startsWith("```")) {
      flush();
      const body: string[] = [];
      for (i += 1; i < lines.length && !lines[i].trimStart().startsWith("```"); i += 1) body.push(lines[i]);
      out.push(<pre key={out.length} className="overflow-x-auto rounded-lg bg-white/5 p-3 text-xs"><code>{body.join("\n")}</code></pre>);
    } else if (heading) {
      flush();
      out.push(<p key={out.length} className="font-semibold text-neutral-100">{inline(heading[1])}</p>);
    } else if (item) {
      flush();
      const bullet = Boolean(item[1]);
      const items = [item[2]];
      while (i + 1 < lines.length && ITEM.test(lines[i + 1]) && Boolean(ITEM.exec(lines[i + 1])![1]) === bullet) items.push(ITEM.exec(lines[++i])![2]);
      const List = bullet ? "ul" : "ol";
      out.push(
        <List key={out.length} className={`space-y-1 pl-5 ${bullet ? "list-disc" : "list-decimal"}`}>
          {items.map((entry, j) => <li key={j} className="break-words">{inline(entry)}</li>)}
        </List>,
      );
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  return <div className="flex min-w-0 flex-col gap-2">{out}</div>;
}
