import { timingSafeEqual } from "node:crypto";
import { generateDraftBatch } from "../../../../lib/generate-drafts";
import { uuidPattern } from "../../../../lib/identifiers";

export const maxDuration = 90;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const expected = Buffer.from(`Bearer ${secret ?? ""}`);
  const received = Buffer.from(request.headers.get("authorization") ?? "");
  if (!secret || received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const subject = process.env.COPTLE_GENERATOR_SUBJECT;
  const sources = process.env.COPTLE_GENERATION_SOURCES;
  const model = process.env.COPTLE_GENERATION_MODEL;
  if (!subject || !uuidPattern.test(subject) || !sources?.trim() || sources.length > 40_000 || !model) {
    return Response.json({ error: "Puzzle generation is not configured" }, { status: 503 });
  }
  try {
    return Response.json({ generated: await generateDraftBatch(subject, sources, model) });
  } catch {
    console.error("Puzzle draft generation failed");
    return Response.json({ error: "Draft generation failed" }, { status: 502 });
  }
}
