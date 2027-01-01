/**
 * The visual vocabulary as data: names, props and descriptions. React-free, so
 * the server can write the model's instructions (see lib/ui/catalog.ts on the
 * react-server build). lib/genui/library.tsx draws exactly these. Separate from
 * `workspaceCatalog`, so a chat visual can never name an ApprovalCard.
 */
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";

const unit = z.enum(["count", "percent", "usd", "minutes", "days", "position"]);
const chart = z.object({ title: z.string(), labels: z.array(z.string()), values: z.array(z.number()), unit });

export const COMPONENT_SPECS = {
  Stack: { props: z.object({}), slots: ["default"], description: "Vertical layout. Always the root." },
  Section: { props: z.object({ title: z.string() }), slots: ["default"], description: "A titled group." },
  Text: { props: z.object({ text: z.string() }), description: "A short note inside a visual." },
  Stat: { props: z.object({ label: z.string(), value: z.number(), unit, change: z.number().optional() }), description: "One number. change is the difference from the previous period, same unit." },
  StatRow: { props: z.object({}), slots: ["default"], description: "Up to six Stat children side by side." },
  BarChart: { props: chart, description: "Compare up to 12 values." },
  LineChart: { props: chart, description: "A value over time, oldest first." },
  ShareBar: { props: chart, description: "Parts of one whole, up to six." },
  Table: { props: z.object({ title: z.string(), columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number()]))) }), description: "Up to 20 rows and 6 columns." },
  SourceList: { props: z.object({ sources: z.array(z.object({ domain: z.string(), count: z.number(), control: z.enum(["ours", "influence", "none"]) })) }), description: "Sites cited by AI answers and whether the founder can affect them." },
  CompareCards: { props: z.object({ title: z.string(), cards: z.array(z.object({ title: z.string(), value: z.string().optional(), points: z.array(z.string()) })) }), description: "Two to four options side by side." },
  Steps: { props: z.object({ title: z.string(), steps: z.array(z.string()) }), description: "An ordered action plan." },
  Callout: { props: z.object({ tone: z.enum(["info", "warning", "success"]), title: z.string(), text: z.string() }), description: "One thing to notice." },
  DataGap: {
    props: z.object({ missing: z.string(), fix: z.string(), action: z.enum(["connect_search_console", "run_ai_check", "run_scan", "add_proof", "edit_profile", "record_outcomes", "none"]) }),
    description: "Data that does not exist yet and the one step that would get it.",
  },
} satisfies Record<string, { props: z.ZodType; slots?: string[]; description: string }>;

export type ComponentName = keyof typeof COMPONENT_SPECS;
export type PropsOf<N extends ComponentName> = z.infer<(typeof COMPONENT_SPECS)[N]["props"]>;

export const visualCatalog = defineCatalog(schema, { components: COMPONENT_SPECS, actions: {} });

const PREAMBLE = `## Visual answers

You answer in plain text. When a chart, figure or table helps, add one block fenced with \`\`\`spec after your first sentences. Plain questions need no block. Text outside the fence is shown as chat. Inside the fence write one JSON object per line and nothing else: first the root key, then one line per element, parents before their children. An element has only type, props and children. children is a list of element keys.

\`\`\`spec
{"op":"add","path":"/root","value":"page"}
{"op":"add","path":"/elements/page","value":{"type":"Stack","props":{},"children":["figures","plan"]}}
{"op":"add","path":"/elements/figures","value":{"type":"StatRow","props":{},"children":["first"]}}
{"op":"add","path":"/elements/first","value":{"type":"Stat","props":{"label":"Label from the tool","value":1,"unit":"count"}}}
{"op":"add","path":"/elements/plan","value":{"type":"Steps","props":{"title":"Next steps","steps":["First step","Second step"]}}}
\`\`\`

Components and their props. Only Stack, Section and StatRow take children.`;

const RULES = `Rules:
- Every number in a block must come from a tool result in this answer. Never estimate, extrapolate or fill in a number.
- percent values run from 0 to 100.
- When a tool result lists a gap, show DataGap with its missing, fix and action instead of an empty chart.
- No links, buttons, forms or variables inside a block. Put source links in the text.`;

let prompt: string | undefined;

/**
 * json-render's own prompt also teaches state, actions and made-up sample data,
 * none of which are allowed here, so only its component list is used.
 */
export function visualSystemPrompt(): string {
  prompt ??= [PREAMBLE, visualCatalog.prompt().split("\n").filter((line) => /^- (\w+): \{/.test(line) && line.slice(2).split(":")[0] in COMPONENT_SPECS).join("\n"), RULES].join("\n\n");
  return prompt;
}
