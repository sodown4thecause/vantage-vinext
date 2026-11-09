import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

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
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <article className="mx-auto flex max-w-3xl flex-col gap-6">
        <SiteHeader />
        <Link className="text-sm font-medium text-orange-700 hover:underline" href="/blog">
          ← All posts
        </Link>
        <header className="flex flex-col gap-3">
          <h1 className="text-4xl font-semibold leading-tight">{post.title}</h1>
          <div className="flex flex-wrap gap-3 text-sm text-slate-600">
            <span>{post.author}</span>
            <time dateTime={post.date}>{formatDate(post.date)}</time>
            <span>{post.readingMinutes} min read</span>
          </div>
          {post.tags.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Post tags">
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
        </header>
        <div
          className="flex flex-col gap-4 leading-8 text-slate-800 [&_a]:text-orange-700 [&_h2]:mt-4 [&_h2]:text-2xl [&_h2]:font-semibold [&_li]:ml-6 [&_li]:list-disc [&_p]:leading-8"
          dangerouslySetInnerHTML={{ __html: post.html }}
        />
      </article>
    </main>
  );
}
