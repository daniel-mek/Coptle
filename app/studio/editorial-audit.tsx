import Link from "next/link";

const labels = {
  draft_created: "Draft created", revision_created: "Revision created", review_recorded: "Review recorded",
  version_approved: "Version approved", puzzle_scheduled: "Puzzle scheduled", schedule_replaced: "Schedule changed",
  schedule_removed: "Schedule entry removed", version_withdrawn: "Version withdrawn",
  drafts_imported: "Draft batch imported", report_moderated: "Report moderated",
} as const;

const metadataLabels: Record<string, string> = {
  version: "Version", game: "Game", difficulty: "Difficulty", stage: "Stage", decision: "Decision",
  date: "Puzzle date", previous_date: "Prior date", previous_version_id: "Prior version ID",
  count: "Drafts", report_id: "Report ID", status: "Report status",
};

export type EditorialEvent = {
  id: string;
  recorded_at: Date;
  actor_id: string | null;
  action: keyof typeof labels;
  version_id: string | null;
  metadata: Record<string, string | number>;
};

const date = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York",
});

export function EditorialAudit({ events, before }: { events: EditorialEvent[]; before: string | null }) {
  const entries = events.slice(0, 25);
  return <section aria-labelledby="editorial-audit">
    <h2 id="editorial-audit">Editorial audit log</h2>
    <p>Times are shown in New York. The log begins when its database migration is applied.</p>
    {entries.length === 0 && <p>No audit entries on this page.</p>}
    {entries.map((event) => <details className="studio-card" key={event.id}>
      <summary><strong>{labels[event.action]}</strong> · <time dateTime={event.recorded_at.toISOString()}>{date.format(event.recorded_at)}</time></summary>
      <dl>
        <dt>Staff ID</dt><dd>{event.actor_id ?? "Database maintenance (no staff identity)"}</dd>
        {event.version_id && <><dt>Puzzle version ID</dt><dd>{event.version_id}</dd></>}
        {Object.entries(event.metadata).map(([key, value]) => <div key={key}>
          <dt>{metadataLabels[key]}</dt><dd>{value}</dd>
        </div>)}
      </dl>
    </details>)}
    {(before || events.length > entries.length) && <nav aria-label="Audit log pages" className="levels">
      {before && <Link href="/studio#editorial-audit">Latest entries</Link>}
      {events.length > entries.length && <Link href={`/studio?auditBefore=${entries.at(-1)!.id}#editorial-audit`}>Older entries</Link>}
    </nav>}
  </section>;
}
