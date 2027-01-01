"use client";

import { JSONUIProvider, Renderer, type Spec } from "@json-render/react";
import { useMemo } from "react";

import { analyzeVisual } from "@/lib/genui/analyze";
import { visualRegistry } from "@/lib/genui/library";

const notice = (text: string) => <p className="text-xs text-neutral-500">{text}</p>;

/** One json-render block, rebuilt from checked parts and given no action handlers, so it can only draw. */
export function VisualBlock({ code, streaming }: { code: string; streaming: boolean }) {
  const { verdict, spec } = useMemo(() => analyzeVisual(code), [code]);
  if (!spec) return streaming ? null : notice("This chart couldn't be drawn");
  return (
    <div className="min-w-0">
      <JSONUIProvider registry={visualRegistry}>
        <Renderer registry={visualRegistry} spec={spec as Spec} loading={streaming} />
      </JSONUIProvider>
      {verdict === "partial" && !streaming ? notice("Part of this chart couldn't be drawn") : null}
    </div>
  );
}
