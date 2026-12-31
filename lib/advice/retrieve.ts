/** PLACEHOLDER: the expert guidance part replaces this module. */
export type Guidance = {
  topic: string;
  question: string;
  area: string;
  status: "settled" | "contested";
  stance: string;
  guidance: string;
  sources: { url: string; title: string; domain: string; tier: number; publishedAt: string | null; quote: string }[];
  reviewBy: string;
  stale?: boolean;
};

export async function getGuidance(_input: { topics?: string[]; query?: string; limit?: number }): Promise<Guidance[]> {
  return [];
}
