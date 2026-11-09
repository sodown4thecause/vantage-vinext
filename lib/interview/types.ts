export type InterviewAnswers = {
  productUrl?: string;
  productDescription?: string;
  targetCustomer?: string;
  competitors?: string;
  communities?: string;
  keywords?: string;
  digest?: unknown;
};

export type InterviewState = {
  conversationId: string;
  workspaceId: string;
  answers: InterviewAnswers;
  complete: boolean;
  createdAt: string;
  updatedAt: string;
};

export type InterviewTurnInput = {
  workspaceId: string;
  conversationId?: string;
  answer?: string;
  confirm?: Record<string, string | undefined>;
  timeZone?: string;
};

export type InterviewTurnResult =
  | { ok: true; status: 200; body: { conversationId: string; complete: boolean; message?: string } }
  | { ok: false; status: 404 | 409; body: { error: "not_found" | "already_complete" } };

export type InterviewStore = {
  turn(input: InterviewTurnInput): Promise<InterviewTurnResult>;
  reset?(): void;
};
