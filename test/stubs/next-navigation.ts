/** Test stand-ins for next/navigation. */
export function notFound(): never {
  throw new Error("NEXT_NOT_FOUND");
}

/** Mirrors Next's throw-on-redirect so a test can assert on the target. */
export function redirect(url: string): never {
  throw new Error(`NEXT_REDIRECT:${url}`);
}
