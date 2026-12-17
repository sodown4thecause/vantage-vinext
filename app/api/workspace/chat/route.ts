import { handleChatRequest } from "@/lib/chat/service";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return handleChatRequest(req);
}
