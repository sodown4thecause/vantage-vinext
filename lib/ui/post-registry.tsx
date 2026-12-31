"use client";

import { defineRegistry, JSONUIProvider, Renderer, type Spec } from "@json-render/react";

import {
  DevtoArticleCard, ForumPostCard, GitHubThreadCard, HnItemCard, LinkedInPostCard, RedditPostCard, XPostCard,
} from "@/components/inbox/cards";
import { parsePostSpec, postCatalog } from "@/lib/ui/post-catalog";

const { registry } = defineRegistry(postCatalog, {
  components: {
    XPost: ({ props }) => <XPostCard {...props} />,
    RedditPost: ({ props }) => <RedditPostCard {...props} />,
    HnItem: ({ props }) => <HnItemCard {...props} />,
    LinkedInPost: ({ props }) => <LinkedInPostCard {...props} />,
    GitHubThread: ({ props }) => <GitHubThreadCard {...props} />,
    DevtoArticle: ({ props }) => <DevtoArticleCard {...props} />,
    ForumPost: ({ props }) => <ForumPostCard {...props} />,
  },
});

/** Renders a server-built post spec, and nothing that the post catalog does not allow. */
export function PostCard({ spec }: { spec: unknown }) {
  const parsed = parsePostSpec(spec);
  if (!parsed) {
    return <p role="alert" className="text-sm text-red-400">This post could not be shown.</p>;
  }
  return (
    <JSONUIProvider registry={registry}>
      <Renderer registry={registry} spec={parsed as Spec} />
    </JSONUIProvider>
  );
}
