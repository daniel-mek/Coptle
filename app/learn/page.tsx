import Link from "next/link";
import { cookies } from "next/headers";
import { LearningButton } from "../../components/learning-button";
import { games } from "../../lib/catalog";
import { reviewedPlayEnabled } from "../../lib/config";
import { listReviewedLearning, reviewedGuestCookie, type LearningEntry } from "../../lib/reviewed-play";

export const dynamic = "force-dynamic";

export default async function Learn() {
  let entries: LearningEntry[] = [];
  let failed = false;
  if (reviewedPlayEnabled()) {
    try { entries = await listReviewedLearning((await cookies()).get(reviewedGuestCookie)?.value); }
    catch { failed = true; }
  }
  return <section className="play">
    <h1>Learn</h1>
    <p>Revisit explanations and references saved from completed reviewed puzzles. Your library is available in this browser while your guest session is active.</p>
    {failed ? <p role="status">The library couldn’t load. Refresh to try again.</p>
      : entries.length === 0 ? <p>Your library is empty. <Link href="/?mode=daily">Play a puzzle</Link> to get started.</p>
      : <ul className="archive-list">{entries.map((entry) => <li key={entry.version_id}>
        <p className="eyebrow">{games[entry.game].name} · {entry.difficulty}</p>
        <h2>{entry.answer}</h2>
        <p>{entry.explanation}</p><p className="reference">{entry.citation}</p>
        <LearningButton id={entry.version_id} action="remove" />
      </li>)}</ul>}
  </section>;
}
