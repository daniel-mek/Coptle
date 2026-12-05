import { NextRequest, NextResponse } from "next/server";
import { reviewedPlayEnabled } from "../../../lib/config";
import { uuidPattern } from "../../../lib/identifiers";
import { playerError, privateHeaders, readPlayerJson, validatePlayerRequest } from "../../../lib/player-request";
import { reviewedGuestCookie, updateReviewedLearning } from "../../../lib/reviewed-play";

export async function POST(request: NextRequest) {
  if (!reviewedPlayEnabled()) return playerError("The library is available for reviewed puzzles.", 404);
  const invalid = validatePlayerRequest(request);
  if (invalid) return invalid;
  const body = await readPlayerJson(request);
  if (body instanceof Response) return body;
  const { action, id } = body;
  if ((action !== "save" && action !== "remove") || typeof id !== "string" || !uuidPattern.test(id)) {
    return playerError("Select a valid puzzle.", 400);
  }
  try {
    const result = await updateReviewedLearning(request.cookies.get(reviewedGuestCookie)?.value, action, id);
    if (result === "unavailable") return playerError("Open a completed reviewed puzzle in this browser before saving.", 404);
    if (result === "limited") return playerError("Your library is full. Remove an entry before saving another.", 409);
    return NextResponse.json({ repeated: result === "duplicate" }, { headers: privateHeaders });
  } catch {
    return playerError("The library could not be updated. Try again.", 503);
  }
}
