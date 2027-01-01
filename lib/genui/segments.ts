/** Splits an answer into prose and json-render blocks, tolerating a half-streamed fence. */
export type Segment = { type: "prose"; text: string } | { type: "visual"; code: string; open: boolean };

/** The first line of a block the model fenced with another tag. */
const PATCH = /^\s*\{"op":\s*"\w+",\s*"path":\s*"\/(?:root"|elements\/)/;
const FENCE = /^[ \t]*```[ \t]*([\w.+-]*)[ \t]*$/;

export function splitMessage(text: string, streaming: boolean): Segment[] {
  const segments: Segment[] = [];
  let prose: string[] = [];
  const lines = text.split("\n");
  const flush = () => {
    const joined = prose.join("\n").trim();
    if (joined) segments.push({ type: "prose", text: joined });
    prose = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const fence = FENCE.exec(lines[i].replace(/\r$/, ""));
    // The last line of a stream may be a fence that is still arriving.
    if (streaming && i === lines.length - 1 && /^[ \t]*`{1,3}[\w-]*$/.test(lines[i])) break;
    if (!fence) {
      prose.push(lines[i]);
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !/^[ \t]*```[ \t]*\r?$/.test(lines[end])) end += 1;
    const body = lines.slice(i + 1, end).join("\n");
    const tag = fence[1].toLowerCase();
    if (tag === "spec" || (["", "json", "jsonl"].includes(tag) && PATCH.test(body))) {
      flush();
      const open = end >= lines.length;
      segments.push({ type: "visual", code: open ? body.replace(/\n[ \t]*`{1,3}$/, "") : body, open });
    } else {
      prose.push(...lines.slice(i, end + 1));
    }
    i = end;
  }
  flush();
  return segments;
}
