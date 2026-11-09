/** Test stand-in for next/navigation. */
export function notFound(): never {
  throw new Error("NEXT_NOT_FOUND");
}

/**
 * Next's redirect() throws a control-flow error; the App Router never returns.
 * Tests assert the throw so a page that should bail out cannot pass silently.
 */
export function redirect(path: string): never {
  const error = new Error(`NEXT_REDIRECT:${path}`);
  (error as Error & { digest: string }).digest = `NEXT_REDIRECT;${path}`;
  throw error;
}
