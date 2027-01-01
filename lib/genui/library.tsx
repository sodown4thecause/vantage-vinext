"use client";

/** Our components only. No approval card and no actions. */
import { defineRegistry } from "@json-render/react";

import * as blocks from "@/components/genui/blocks";
import { BarChart, LineChart, ShareBar } from "@/components/genui/charts";
import { visualCatalog } from "./spec";

export const { registry: visualRegistry } = defineRegistry(visualCatalog, {
  components: {
    Stack: ({ children }) => <div className="flex min-w-0 flex-col gap-3">{children}</div>,
    Section: ({ props, children }) => <blocks.Section title={props.title}>{children}</blocks.Section>,
    StatRow: ({ children }) => <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{children}</div>,
    Text: ({ props }) => <blocks.Text {...props} />,
    Stat: ({ props }) => <blocks.Stat {...props} />,
    BarChart: ({ props }) => <BarChart {...props} />,
    LineChart: ({ props }) => <LineChart {...props} />,
    ShareBar: ({ props }) => <ShareBar {...props} />,
    Table: ({ props }) => <blocks.Table {...props} />,
    SourceList: ({ props }) => <blocks.SourceList {...props} />,
    CompareCards: ({ props }) => <blocks.CompareCards {...props} />,
    Steps: ({ props }) => <blocks.Steps {...props} />,
    Callout: ({ props }) => <blocks.Callout {...props} />,
    DataGap: ({ props }) => <blocks.DataGap {...props} />,
  },
});
