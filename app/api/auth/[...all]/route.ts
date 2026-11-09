import { getAuth } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

const AUTH_UNAVAILABLE_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
} as const;

function authUnavailable(): Response {
  return new Response(JSON.stringify({ error: "auth_unavailable" }), {
    status: 503,
    headers: AUTH_UNAVAILABLE_HEADERS,
  });
}

function isDatabaseUrlMissing(): boolean {
  return !(
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim()
  );
}

async function handle(req: Request): Promise<Response> {
  if (isDatabaseUrlMissing()) {
    return authUnavailable();
  }
  try {
    return await getAuth().handler(req);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("DATABASE_URL is not configured")) {
      return authUnavailable();
    }
    throw error;
  }
}

/** Better Auth handler for all auth endpoints. */
export async function GET(req: Request) {
  return handle(req);
}

export async function POST(req: Request) {
  return handle(req);
}
