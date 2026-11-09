/**
 * App Router searchParams values are `string | string[] | undefined`; a repeated
 * `?workspaceId=a&workspaceId=b` arrives as an array and `.trim()` on it throws.
 * Pages read the first value through this helper and validate it as a UUID.
 */
export function workspaceIdParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
