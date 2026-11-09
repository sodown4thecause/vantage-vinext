import { getAuth } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/** Better Auth handler for all auth endpoints. */
export async function GET(req: Request) {
  return getAuth().handler(req);
}

export async function POST(req: Request) {
  return getAuth().handler(req);
}
