"use client";

/** Our components only. No approval card, no tool provider, no actions. */
import { createLibrary, defineComponent, type ComponentRenderer } from "@openuidev/react-lang";

import * as blocks from "@/components/genui/blocks";
import { BarChart, LineChart, ShareBar } from "@/components/genui/charts";
import { COMPONENT_SPECS, type ComponentName, type PropsOf } from "./spec";

type Render<N extends ComponentName> = ComponentRenderer<PropsOf<N>>;

const renderers: { [N in ComponentName]: Render<N> } = {
  Stack: ({ props, renderNode }) => <div className="flex min-w-0 flex-col gap-3">{renderNode(blocks.elements(props.children))}</div>,
  Section: ({ props, renderNode }) => <blocks.Section title={props.title}>{renderNode(blocks.elements(props.children))}</blocks.Section>,
  StatRow: ({ props, renderNode }) => <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{renderNode(blocks.elements(props.stats, "Stat"))}</div>,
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
};

export const genUiLibrary = createLibrary({
  components: (Object.keys(COMPONENT_SPECS) as ComponentName[]).map((name) =>
    defineComponent({
      name,
      props: COMPONENT_SPECS[name].props,
      description: COMPONENT_SPECS[name].description,
      component: renderers[name] as ComponentRenderer<unknown> as never,
    })),
  root: "Stack",
});
