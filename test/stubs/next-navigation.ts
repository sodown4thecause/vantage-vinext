/** Test stand-in for next/navigation's notFound(). */
export function notFound(): never {
  throw new Error("NEXT_NOT_FOUND");
}
