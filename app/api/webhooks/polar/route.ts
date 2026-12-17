import { resolveWorkspaceIdFromExternalId } from "@/lib/billing/resolve-workspace";
import { getBillingStore } from "@/lib/billing/store";
import { handlePolarWebhook } from "@/lib/billing/webhook";

/** Polar webhooks. No session: the Standard Webhooks signature is the authentication. */
export async function POST(request: Request): Promise<Response> {
  return handlePolarWebhook(request, {
    store: getBillingStore(),
    env: process.env,
    resolveWorkspaceId: resolveWorkspaceIdFromExternalId,
  });
}
