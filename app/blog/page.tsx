import type { Metadata } from "next";
import Link from "next/link";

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
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <section className="mx-auto flex max-w-3xl flex-col gap-8">
        <SiteHeader />
        <header className="flex flex-col gap-3">
          <p className="text-sm font-semibold uppercase tracking-wide text-orange-700">
            Notes from the field
          </p>
          <h1 className="text-4xl font-semibold leading-tight">
            Finding customers in public conversations
          </h1>
          <p className="text-lg leading-8 text-slate-700">{DESCRIPTION}</p>
        </header>

        {tags.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Tags">
            {tags.map(({ tag, count }) => (
              <li
                key={tag}
                className="rounded-full border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700"
              >
                {tagLabel(tag)} ({count})
              </li>
            ))}
          </ul>
        )}

        {posts.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white p-5 text-slate-700">
            No posts yet. The first story is being drafted — check back soon.
          </p>
        ) : (
          <ol className="flex flex-col gap-6">
            {posts.map((post) => (
              <li
                key={post.slug}
                className="rounded-lg border border-slate-200 bg-white p-5"
              >
                <div className="flex gap-3 text-sm text-slate-600">
                  <time dateTime={post.date}>{formatDate(post.date)}</time>
                  <span aria-hidden="true">·</span>
                  <span>{post.readingMinutes} min read</span>
                </div>
                <article className="mt-2 flex flex-col gap-2">
                  <h2 className="text-2xl font-semibold leading-snug">
                    <Link className="hover:text-orange-600" href={`/blog/${post.slug}`}>
                      {post.title}
                      <span aria-hidden="true"> ↗</span>
                    </Link>
                  </h2>
                  <p className="leading-7 text-slate-700">{post.description}</p>
                  {post.tags.length > 0 && (
                    <ul className="mt-1 flex flex-wrap gap-2" aria-label="Post tags">
                      {post.tags.map((tag) => (
                        <li
                          key={tag}
                          className="rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-700"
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
      </section>
    </main>
  );
}
