import type { Metadata } from "next";
import Link from "next/link";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { formatDate, getAllPosts, getAllTags, tagLabel } from "@/lib/blog";

const TITLE = "Blog: finding customers in public conversations";
const DESCRIPTION =
  "Notes from building ContextForDev in public: where developers ask for help, how to read buying intent, and what we learn from our own first campaign.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/blog" },
  openGraph: { type: "website", url: "/blog", title: TITLE, description: DESCRIPTION },
};

export default function BlogIndex() {
  const posts = getAllPosts();
  const tags = getAllTags();

  return (
    <div className="min-h-screen bg-[#08090b] text-neutral-100">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-10 px-5 py-14 sm:px-8 sm:py-20">
        <header className="flex flex-col gap-3">
          <p className="text-sm font-semibold uppercase tracking-[0.18em] text-orange-400">
            Notes from the field
          </p>
          <h1 className="text-4xl font-semibold leading-tight tracking-[-0.03em] text-white sm:text-5xl">
            Finding customers in public conversations
          </h1>
          <p className="max-w-2xl text-lg leading-8 text-neutral-400">{DESCRIPTION}</p>
        </header>

        {tags.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Tags">
            {tags.map(({ tag, count }) => (
              <li
                key={tag}
                className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-sm text-neutral-300"
              >
                {tagLabel(tag)} ({count})
              </li>
            ))}
          </ul>
        )}

        {posts.length === 0 ? (
          <p className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 text-neutral-400">
            No posts yet. The first story is being drafted — check back soon.
          </p>
        ) : (
          <ol className="flex flex-col gap-4">
            {posts.map((post) => (
              <li
                key={post.slug}
                className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 transition-colors hover:border-white/20 hover:bg-white/[0.05]"
              >
                <div className="flex gap-3 text-sm text-neutral-500">
                  <time dateTime={post.date}>{formatDate(post.date)}</time>
                  <span aria-hidden="true">·</span>
                  <span>{post.readingMinutes} min read</span>
                </div>
                <article className="mt-3 flex flex-col gap-2">
                  <h2 className="text-2xl font-semibold leading-snug tracking-[-0.02em] text-white">
                    <Link
                      className="transition-colors hover:text-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
                      href={`/blog/${post.slug}`}
                    >
                      {post.title}
                      <span aria-hidden="true"> ↗</span>
                    </Link>
                  </h2>
                  <p className="leading-7 text-neutral-400">{post.description}</p>
                  {post.tags.length > 0 && (
                    <ul className="mt-1 flex flex-wrap gap-2" aria-label="Post tags">
                      {post.tags.map((tag) => (
                        <li
                          key={tag}
                          className="rounded-full bg-white/5 px-3 py-1 text-sm text-neutral-400"
                        >
                          {tagLabel(tag)}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              </li>
            ))}
          </ol>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
