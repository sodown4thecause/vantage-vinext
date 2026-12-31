import { defineCatalog } from "@json-render/core";
// The /schema subpath is React-free (same reason as lib/ui/catalog.ts).
import { schema } from "@json-render/react/schema";
import { z } from "zod";

/**
 * Server-only post cards for the inbox. These stand for other people's posts, so
 * they stay out of `workspaceCatalog` (which the chat model can emit): a model
 * spec naming one is refused there. Every props object is strict, so a spec
 * cannot carry likes, votes, ticks or anything else we do not hold.
 */
const post = {
  url: z.string().regex(/^https?:\/\//).nullable(),
  title: z.string(),
  body: z.string().nullable(),
  postedAt: z.string().nullable(),
  excerpt: z.boolean(),
  sample: z.boolean(),
};

const card = <T extends z.ZodRawShape>(description: string, extra: T) => ({
  props: z.strictObject({ ...post, ...extra }),
  description,
});

export const postCatalog = defineCatalog(schema, {
  components: {
    XPost: card("A stored X post.", { handle: z.string().nullable() }),
    RedditPost: card("A stored Reddit post.", { subreddit: z.string().nullable() }),
    HnItem: card("A stored Hacker News item.", { domain: z.string().nullable() }),
    LinkedInPost: card("A LinkedIn post found in search results.", { authorSlug: z.string().nullable() }),
    GitHubThread: card("A GitHub issue, discussion or pull request.", {
      repo: z.string().nullable(),
      kind: z.enum(["issue", "discussion", "pull request"]).nullable(),
      number: z.string().nullable(),
    }),
    DevtoArticle: card("A dev.to article.", { user: z.string().nullable() }),
    ForumPost: card("A post on Stack Overflow or another forum.", {
      site: z.string().nullable(),
      host: z.string().nullable(),
    }),
  },
  actions: {},
});

type PostSpec = { root: string; elements: Record<string, { type: string; props: unknown; children: string[] }> };

/**
 * json-render's `validate` checks component names but, with more than one
 * component, not their props. So each element's props are parsed here too.
 */
export function parsePostSpec(spec: unknown): PostSpec | null {
  const parsed = postCatalog.validate(spec);
  if (!parsed.success) return null;
  const data = parsed.data as PostSpec;
  const components: Record<string, { props: z.ZodType }> = postCatalog.data.components;
  const elements = Object.values(data.elements);
  return elements.length && elements.every((element) => components[element.type]?.props.safeParse(element.props).success)
    ? data
    : null;
}
