/**
 * The visual vocabulary as data: names, props and descriptions. React-free, so
 * the server can write the model's instructions (see lib/ui/catalog.ts on the
 * react-server build). lib/genui/library.tsx draws exactly these.
 */
import { createLibrary, defineComponent, generateSystemPrompt } from "@openuidev/lang-core";
import { z } from "zod";

const UNITS = ["count", "percent", "usd", "minutes", "days", "position"] as const;
const unit = z.enum(UNITS);
// One schema object per component: the library registers each by identity.
const chart = () => z.object({ title: z.string(), labels: z.array(z.string()), values: z.array(z.number()), unit });
const children = z.array(z.any());

export const COMPONENT_SPECS = {
  Stack: { props: z.object({ children }), description: "Vertical layout. Always the root." },
  Section: { props: z.object({ title: z.string(), children }), description: "A titled group." },
  Text: { props: z.object({ text: z.string() }), description: "A short note inside a visual." },
  Stat: { props: z.object({ label: z.string(), value: z.number(), unit, change: z.number().optional() }), description: "One number. change is the difference from the previous period, same unit." },
  StatRow: { props: z.object({ stats: children }), description: "Up to six Stat items side by side." },
  BarChart: { props: chart(), description: "Compare up to 12 values." },
  LineChart: { props: chart(), description: "A value over time, oldest first." },
  ShareBar: { props: chart(), description: "Parts of one whole, up to six." },
  Table: { props: z.object({ title: z.string(), columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number()]))) }), description: "Up to 20 rows and 6 columns." },
  SourceList: { props: z.object({ sources: z.array(z.object({ domain: z.string(), count: z.number(), control: z.enum(["ours", "influence", "none"]) })) }), description: "Sites cited by AI answers and whether the founder can affect them." },
  CompareCards: { props: z.object({ title: z.string(), cards: z.array(z.object({ title: z.string(), value: z.string().optional(), points: z.array(z.string()) })) }), description: "Two to four options side by side." },
  Steps: { props: z.object({ title: z.string(), steps: z.array(z.string()) }), description: "An ordered action plan." },
  Callout: { props: z.object({ tone: z.enum(["info", "warning", "success"]), title: z.string(), text: z.string() }), description: "One thing to notice." },
  DataGap: {
    props: z.object({ missing: z.string(), fix: z.string(), action: z.enum(["connect_search_console", "run_ai_check", "run_scan", "add_proof", "edit_profile", "record_outcomes", "none"]) }),
    description: "Data that does not exist yet and the one step that would get it.",
  },
} as const;

export type ComponentName = keyof typeof COMPONENT_SPECS;
export type PropsOf<N extends ComponentName> = z.infer<(typeof COMPONENT_SPECS)[N]["props"]>;

export const visualSpec = createLibrary({
  components: Object.entries(COMPONENT_SPECS).map(([name, spec]) =>
    defineComponent({ name, props: spec.props, description: spec.description, component: null })),
  root: "Stack",
});

const PREAMBLE = `## Visual answers

You answer in plain text. When a chart, figure or table helps, add one block fenced with \`\`\`openui-lang after your first sentences. Plain questions need no block. Text outside the fence is shown as chat. Inside the fence write only OpenUI Lang, using the components listed below.

\`\`\`openui-lang
root = Stack([figures, plan])
figures = StatRow([Stat("Label from the tool", 1, "count")])
plan = Steps("Next steps", ["First step", "Second step"])
\`\`\``;

const RULES = [
  "Every number in a block must come from a tool result in this answer. Never estimate, extrapolate or fill in a number.",
  "percent values run from 0 to 100.",
  "When a tool result lists a gap, show DataGap with its missing, fix and action instead of an empty chart.",
  "No links, buttons, forms, queries or variables inside a block. Put source links in the text.",
];

export function visualSystemPrompt(): string {
  return generateSystemPrompt({
    library: visualSpec.toSpec(),
    promptOptions: { inlineMode: false, toolCalls: false, bindings: false, preamble: PREAMBLE, additionalRules: RULES },
  });
}
