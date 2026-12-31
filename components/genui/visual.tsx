"use client";

import { Renderer } from "@openuidev/react-lang";
import { useMemo } from "react";

import { analyzeVisual, isForbiddenProgram } from "@/lib/genui/analyze";
import { genUiLibrary } from "@/lib/genui/library";

const notice = (text: string) => <p className="text-xs text-neutral-500">{text}</p>;
const ignore = () => undefined;

/** One OpenUI block. No toolProvider and no onAction, so it can only draw. */
export function VisualBlock({ code, streaming }: { code: string; streaming: boolean }) {
  const verdict = useMemo(() => {
    if (isForbiddenProgram(code)) return "failed";
    return streaming ? "ok" : analyzeVisual(code);
  }, [code, streaming]);
  if (verdict === "failed") return streaming ? null : notice("This chart couldn't be drawn");
  return (
    <div className="min-w-0">
      <Renderer library={genUiLibrary} response={code} isStreaming={streaming} onError={ignore} publishObservability={false} />
      {verdict === "partial" ? notice("Part of this chart couldn't be drawn") : null}
    </div>
  );
}
