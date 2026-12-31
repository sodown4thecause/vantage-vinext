"use client";

import type { SuggestedPrompt } from "@/lib/prompts/types";

/** The row of chips directly above the composer. A click sends the prompt. */
export function SuggestedPrompts({
  prompts,
  disabled,
  onSelect,
}: {
  prompts: SuggestedPrompt[];
  disabled: boolean;
  onSelect: (prompt: string) => void;
}) {
  return (
    <div role="group" aria-label="Suggested prompts" className="flex min-w-0 gap-2 overflow-x-auto pb-1">
      {prompts.slice(0, 4).map((item) => (
        <button
          key={item.id}
          type="button"
          data-prompt-id={item.id}
          title={`${item.prompt} (${item.why})`}
          disabled={disabled}
          onClick={() => onSelect(item.prompt)}
          className="shrink-0 whitespace-nowrap rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-neutral-300 transition-colors hover:border-orange-400/50 hover:text-neutral-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 disabled:opacity-50"
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
