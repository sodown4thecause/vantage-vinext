import Link from "next/link";

/**
 * ContextForDev brand mark: an orange conversation tile with a terminal prompt.
 * The mark is decorative; the wordmark or surrounding link supplies the name.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="1" y="1" width="30" height="30" rx="9" fill="#ff6a3d" />
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="8.5"
        stroke="white"
        strokeOpacity="0.22"
      />
      <path
        d="M10.8 10.8 15.6 16l-4.8 5.2"
        stroke="#0b0c0e"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M17.8 21.2h4.8"
        stroke="#0b0c0e"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Mark plus wordmark lockup used in the site chrome and workspace sidebar. */
export function BrandLogo({
  href = "/",
  className,
  markClassName = "h-7 w-7",
  wordmarkClassName = "text-[15px] font-semibold tracking-[-0.02em] text-white",
}: {
  href?: string;
  className?: string;
  markClassName?: string;
  wordmarkClassName?: string;
}) {
  const classes = [
    "inline-flex shrink-0 items-center gap-2.5 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Link href={href} className={classes} aria-label="ContextForDev home">
      <BrandMark className={markClassName} />
      <span className={wordmarkClassName}>ContextForDev</span>
    </Link>
  );
}
