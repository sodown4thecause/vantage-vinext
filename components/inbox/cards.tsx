import type { ReactNode } from "react";

import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";

/**
 * One card per platform, close to how a post reads there in dark mode. Text is
 * other people's: it is only ever a React text node. Glyphs are our own, and
 * nothing is loaded from the platforms.
 */

export type CardProps = {
  url: string | null;
  title: string;
  body: string | null;
  postedAt: string | null;
  excerpt: boolean;
  sample: boolean;
};

const WRAP = "whitespace-pre-wrap break-words [overflow-wrap:anywhere]";
const FOCUS = "rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function postedDate(value: string | null): string | null {
  const date = new Date(value ?? "");
  return Number.isNaN(date.getTime()) ? null : `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function Posted({ at }: { at: string | null }) {
  const date = postedDate(at);
  return date ? <time dateTime={at!.slice(0, 10)}>Posted {date}</time> : null;
}

const GLYPHS = {
  x: <path d="M16 12a4 4 0 1 1-1.2-2.8M16 8v5.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1" />,
  reddit: <path d="M4 5h16v11H11l-5 4v-4H4zM8 10h.01M12 10h.01M16 10h.01" />,
  hn: <path d="M5 6h14M5 12h14M5 18h9" />,
  linkedin: <path d="M4 8h16v11H4zM9 8V5h6v3M4 13h16" />,
  github: <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 7.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z" />,
  devto: <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />,
  forum: <path d="M3 4h12v9H8l-3 3v-3H3zM17 9h4v9h-2v3l-3-3h-6v-2" />,
};

export function PlatformGlyph({ name, className = "h-4 w-4" }: { name: keyof typeof GLYPHS; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`${className} shrink-0`}>
      {GLYPHS[name]}
    </svg>
  );
}

/** We do not store authors, so every avatar is the same blank one. */
function Avatar({ size = "h-10 w-10" }: { size?: string }) {
  return (
    <span data-avatar="placeholder" aria-hidden="true" className={`${size} flex shrink-0 items-center justify-center rounded-full bg-neutral-700 text-neutral-400`}>
      <svg viewBox="0 0 24 24" fill="currentColor" className="h-3/5 w-3/5">
        <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 8c0-3.3 3.6-6 8-6s8 2.7 8 6z" />
      </svg>
    </span>
  );
}

const Sample = () => (
  <span className="rounded-full border border-amber-400/50 px-2 text-[11px] font-medium text-amber-300">Sample</span>
);

function Footer({ post, label, color }: { post: CardProps; label: string; color: string }) {
  const link = parseSafeHttpUrl(post.url);
  return (
    <footer className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
      <span className="text-neutral-400">{post.excerpt ? "Excerpt. Open the original for the full post." : null}</span>
      {link ? (
        <a href={link.href} target="_blank" rel="noreferrer noopener" className={`${FOCUS} font-medium hover:underline ${color}`}>
          {label}
        </a>
      ) : <span className="text-neutral-400">No safe link saved</span>}
    </footer>
  );
}

function Body({ children, className }: { children: ReactNode; className: string }) {
  return <p dir="auto" className={`${WRAP} ${className}`}>{children}</p>;
}

export function XPostCard({ handle, ...post }: CardProps & { handle: string | null }) {
  return (
    <article aria-label="X post" className="rounded-2xl border border-[#2f3336] bg-black p-4 text-[#e7e9ea]">
      <header className="flex items-center gap-3">
        <Avatar />
        <div className="min-w-0 flex-1 text-[15px] leading-5">
          <p className="font-bold [overflow-wrap:anywhere]">{handle ? <bdi>@{handle}</bdi> : "Author not stored"}</p>
          <p className="flex items-center gap-1 text-[#71767b]"><PlatformGlyph name="x" />X</p>
        </div>
        {post.sample ? <Sample /> : null}
      </header>
      <Body className="mt-3 text-[17px] leading-6">{post.body ?? post.title}</Body>
      <p className="mt-3 border-b border-[#2f3336] pb-3 text-[15px] text-[#71767b]"><Posted at={post.postedAt} /></p>
      <Footer post={post} label="View on X" color="text-[#1d9bf0]" />
    </article>
  );
}

export function RedditPostCard({ subreddit, ...post }: CardProps & { subreddit: string | null }) {
  return (
    <article aria-label="Reddit post" className="rounded-2xl border border-white/10 bg-[#0b1416] p-4 text-[#d7dadc]">
      <header className="flex items-center gap-2 text-xs text-[#8ba2ad]">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#ff4500] text-white"><PlatformGlyph name="reddit" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-bold text-[#eef1f3]">{subreddit ? `r/${subreddit}` : "Reddit"}</p>
          <p><Posted at={post.postedAt} /></p>
        </div>
        {post.sample ? <Sample /> : null}
      </header>
      <h3 dir="auto" className={`${WRAP} mt-3 text-lg font-semibold leading-6 text-[#eef1f3]`}>{post.title}</h3>
      {post.body ? <Body className="mt-2 text-sm leading-6">{post.body}</Body> : null}
      <Footer post={post} label="View on Reddit" color="text-[#ff8b60]" />
    </article>
  );
}

export function HnItemCard({ domain, ...post }: CardProps & { domain: string | null }) {
  return (
    <article aria-label="Hacker News item" className="overflow-hidden border border-[#3a3a32] bg-[#1b1b18] text-[#e6e6df]" style={{ fontFamily: "Verdana, Geneva, sans-serif" }}>
      <header className="flex items-center gap-2 bg-[#ff6600] px-2 py-1 text-[13px] font-bold text-black">
        <span className="border border-black p-0.5"><PlatformGlyph name="hn" className="h-3 w-3" /></span>
        <span className="flex-1">Hacker News</span>
        {post.sample ? <span className="rounded bg-black px-1.5 text-[11px] text-amber-300">Sample</span> : null}
      </header>
      <div className="p-3">
        <h3 dir="auto" className={`${WRAP} text-[13px] leading-5`}>
          {post.title}{domain ? <span className="text-[11px] text-[#9a9a92]"> ({domain})</span> : null}
        </h3>
        <p className="text-[11px] text-[#9a9a92]"><Posted at={post.postedAt} /></p>
        {post.body ? <Body className="mt-2 text-xs leading-5 text-[#cfcfc6]">{post.body}</Body> : null}
        <Footer post={post} label="View on Hacker News" color="text-[#ff8533]" />
      </div>
    </article>
  );
}

export function LinkedInPostCard({ authorSlug, ...post }: CardProps & { authorSlug: string | null }) {
  return (
    <article aria-label="LinkedIn post" className="rounded-lg border border-[#38434f] bg-[#1b1f23] p-4 text-white/90">
      <header className="flex items-center gap-2">
        <Avatar size="h-12 w-12" />
        <div className="min-w-0 flex-1 text-xs text-white/60">
          <p className="text-sm font-semibold text-white/90 [overflow-wrap:anywhere]">{authorSlug ? <bdi>{authorSlug}</bdi> : "Author not stored"}</p>
          <p className="flex items-center gap-1"><PlatformGlyph name="linkedin" className="h-3 w-3" />LinkedIn</p>
          <p><Posted at={post.postedAt} /></p>
        </div>
        {post.sample ? <Sample /> : null}
      </header>
      <Body className="mt-3 text-sm leading-5">{post.body ?? post.title}</Body>
      <Footer post={post} label="View on LinkedIn" color="text-[#71b7fb]" />
    </article>
  );
}

const GITHUB_KIND_LABELS = { issue: "Issue", discussion: "Discussion", "pull request": "Pull request" } as const;

export function GitHubThreadCard({ repo, kind, number, ...post }: CardProps & {
  repo: string | null; kind: keyof typeof GITHUB_KIND_LABELS | null; number: string | null;
}) {
  return (
    <article aria-label="GitHub thread" className="rounded-md border border-[#30363d] bg-[#0d1117] text-[#e6edf3]">
      <header className="border-b border-[#30363d] p-4">
        <p className="flex items-center gap-2 text-sm text-[#4493f8]">
          <PlatformGlyph name="github" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{repo ?? "GitHub"}</span>
          {post.sample ? <Sample /> : null}
        </p>
        <h3 dir="auto" className={`${WRAP} mt-2 text-xl font-semibold leading-7`}>
          {post.title}{number ? <span className="font-normal text-[#8d96a0]"> #{number}</span> : null}
        </h3>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#8d96a0]">
          {kind ? <span className="rounded-full border border-[#30363d] px-2 py-0.5 text-[#e6edf3]">{GITHUB_KIND_LABELS[kind]}</span> : null}
          <Posted at={post.postedAt} />
        </p>
      </header>
      <div className="p-4">
        {post.body ? <Body className="text-sm leading-6">{post.body}</Body> : null}
        <Footer post={post} label="View on GitHub" color="text-[#4493f8]" />
      </div>
    </article>
  );
}

export function DevtoArticleCard({ user, ...post }: CardProps & { user: string | null }) {
  return (
    <article aria-label="dev.to article" className="rounded-md border border-[#404040] bg-[#171717] p-5 text-[#f5f5f5]">
      <header className="flex items-center gap-2 text-sm">
        <Avatar size="h-8 w-8" />
        <div className="min-w-0 flex-1">
          <p className="font-medium [overflow-wrap:anywhere]">{user ? <bdi>{user}</bdi> : "Author not stored"}</p>
          <p className="text-xs text-[#a3a3a3]"><Posted at={post.postedAt} /></p>
        </div>
        <span className="flex items-center gap-1 text-xs font-bold text-[#a3a3a3]"><PlatformGlyph name="devto" />dev.to</span>
        {post.sample ? <Sample /> : null}
      </header>
      <h3 dir="auto" className={`${WRAP} mt-3 text-2xl font-extrabold leading-8`}>{post.title}</h3>
      {post.body ? <Body className="mt-3 text-base leading-7 text-[#d4d4d4]">{post.body}</Body> : null}
      <Footer post={post} label="View on dev.to" color="text-[#8b93ff]" />
    </article>
  );
}

export function ForumPostCard({ site, host, ...post }: CardProps & { site: string | null; host: string | null }) {
  return (
    <article aria-label={`${site ?? "Forum"} post`} className="rounded-lg border border-white/10 bg-[#141518] p-4 text-neutral-200">
      <header className="flex items-center gap-2 text-xs text-neutral-400">
        <PlatformGlyph name="forum" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{site ?? host ?? "Forum"}</span>
        {post.sample ? <Sample /> : null}
      </header>
      <h3 dir="auto" className={`${WRAP} mt-2 text-lg font-semibold leading-6 text-white`}>{post.title}</h3>
      <p className="mt-1 text-xs text-neutral-400"><Posted at={post.postedAt} /></p>
      {post.body ? <Body className="mt-2 text-sm leading-6">{post.body}</Body> : null}
      <Footer post={post} label={site ? `View on ${site}` : "View original"} color="text-orange-300" />
    </article>
  );
}
