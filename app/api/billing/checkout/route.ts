import { createPolarCheckout } from "@/lib/billing/polar";
import { createCheckout } from "@/lib/billing/routes";
import { getSessionUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return createCheckout(request, {
    env: process.env,
    origin: () =>
      process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") ||
      new URL(request.url).origin,
    authorize: async () => {
      const user = await getSessionUser(request);
      if (!user) return null;
      return {
        userId: user.userId,
        workspaceId: user.workspaceId,
        email: user.email,
      };
    },
    createPolarCheckout,
  });
}
