/** True only when the in-memory adapters are explicitly selected. Kept free of web imports so Neon functions can use it. */
export function memoryBackend(): boolean {
  return process.env.VANTAGE_BACKEND === "memory";
}
