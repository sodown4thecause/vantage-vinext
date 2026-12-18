/** The small geometric workspace mark shared by the sidebar and empty state. */
export function WorkspaceMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M3 6h18M3 12h11M3 18h18M16 9l4 6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
