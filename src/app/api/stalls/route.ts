import { getColleges, upcomingStalls } from "@/lib/content";

// Upcoming public stalls for the landing site (www.stixnvibes.com), which
// shows them under "Find us". Stalls are entered once, in admin → Stalls.
// Public data only: name, date, venue and college. No fees or sales.

export const revalidate = 60;

/** Sites allowed to read this from a browser. */
const ALLOWED_ORIGINS = ["https://www.stixnvibes.com", "https://stixnvibes.com"];

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return ALLOWED_ORIGINS.includes(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : { Vary: "Origin" };
}

export async function GET(req: Request) {
  const [stalls, colleges] = await Promise.all([upcomingStalls(), getColleges()]);
  const collegeName = new Map(colleges.map((c) => [c.id, c.name]));
  const body = {
    stalls: stalls.map((s) => ({
      id: s.id,
      date: s.date,
      name: s.name,
      venue: s.venue,
      college: s.collegeId ? (collegeName.get(s.collegeId) ?? null) : null,
    })),
  };
  return Response.json(body, { headers: { ...cors(req), "Cache-Control": "public, max-age=60, stale-while-revalidate=600" } });
}
