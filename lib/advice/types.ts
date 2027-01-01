/** Shared shapes for expert guidance: public research only, never workspace data. */
export type Stance = "do" | "avoid" | "no_effect" | "depends";
export type Area = "seo" | "geo" | "listening" | "replying" | "content";
/** 1 platform's own docs, 2 research with data, 3 named case study, 4 respected practitioner. */
export type Tier = 1 | 2 | 3 | 4;
export type Status = "settled" | "contested";

export type Topic = {
  key: string;
  area: Area;
  /** Yes/no, so sources can be compared: stance "do" means yes. */
  question: string;
  queries: readonly string[];
  reviewDays: 30 | 60 | 90;
  /** About a platform's own rules or behaviour, where its documents outrank everyone. */
  platformRule?: boolean;
};

/** One stored claim joined with its source. Dates are YYYY-MM-DD. */
export type Claim = {
  id: string;
  url: string;
  title: string;
  /** Registrable domain. */
  domain: string;
  tier: Tier;
  publishedAt: string | null;
  /** When the quote was last verified on the page. */
  seenAt: string;
  stance: Stance;
  statement: string;
  quote: string;
  sampleSize: number | null;
};

export type LivePosition = {
  id: string;
  stance: Stance;
  status: Status;
  claimIds: string[];
  reviewBy: string;
  bestTier: Tier;
  newestEvidence: string | null;
};
