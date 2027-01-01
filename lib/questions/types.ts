/** The ten questions the workspace is built to answer. */
export const QUESTION_IDS = [
  "ai_presence", "overview_exposure", "original_data", "brand_accuracy",
  "pipeline_threads", "listening_latency", "reply_quality", "public_or_dm",
  "content_decay", "kill_criteria",
] as const;
export type QuestionId = (typeof QUESTION_IDS)[number];

export type Measure = {
  label: string;
  value: number;
  unit: "count" | "percent" | "usd" | "minutes" | "days" | "position";
  /** measured: read from stored data. estimate: calculated from stated assumptions. */
  basis: "measured" | "estimate";
  note?: string;
};

/** Data we do not have, and the one action that would get it. */
export type Gap = { missing: string; fix: string; action: "connect_search_console" | "run_ai_check" | "run_scan" | "add_proof" | "edit_profile" | "record_outcomes" | "none" };

export type QuestionReport = {
  question: QuestionId;
  title: string;
  measures: Measure[];
  tables: { title: string; columns: string[]; rows: (string | number)[][] }[];
  series: { title: string; unit: Measure["unit"]; points: { label: string; value: number }[] }[];
  gaps: Gap[];
  /** Expert-guidance topics worth reading alongside the numbers. */
  guidanceTopics: string[];
  asOf: string | null;
};
