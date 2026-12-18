import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { formatDate, getAllPosts, getPost, tagLabel } from "@/lib/blog";

type Params = { params: Promise<{ slug: string }> };

/** Empty content directory -> empty list, which is a valid build. */
export function generateStaticParams() {
  return getAllPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) return { title: "Post not found" };
  return {
    title: post.title,
    description: post.description,
    alternates: { canonical: `/blog/${post.slug}` },
    openGraph: { type: "article", url: `/blog/${post.slug}`, title: post.title },
  };
}

export default async function BlogPostPage({ params }: Params) {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();

  return (
    <div className="min-h-screen bg-[#08090b] text-neutral-100">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl px-5 py-14 sm:px-8 sm:py-20">
        <article className="flex flex-col gap-6">
          <Link
            className="w-fit text-sm font-medium text-orange-300 transition-colors hover:text-orange-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
            href="/blog"
          >
            ← All posts
          </Link>
          <header className="flex flex-col gap-3">
            <h1 className="text-4xl font-semibold leading-tight tracking-[-0.03em] text-white">
              {post.title}
            </h1>
            <div className="flex flex-wrap gap-3 text-sm text-neutral-500">
              <span>{post.author}</span>
              <time dateTime={post.date}>{formatDate(post.date)}</time>
              <span>{post.readingMinutes} min read</span>
            </div>
            {post.tags.length > 0 && (
              <ul className="flex flex-wrap gap-2" aria-label="Post tags">
                {post.tags.map((tag) => (
                  <li
                    key={tag}
                    className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-sm text-neutral-300"
                  >
                    {tagLabel(tag)}
                  </li>
                ))}
              </ul>
            )}
          </header>
          <div
            className="flex flex-col gap-4 leading-8 text-neutral-300 [&_a]:text-orange-300 [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mt-4 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:text-white [&_li]:ml-6 [&_li]:list-disc [&_p]:leading-8 [&_strong]:text-white"
            dangerouslySetInnerHTML={{ __html: post.html }}
          />
        </article>
      </main>
      <SiteFooter />
    </div>
  );
}
