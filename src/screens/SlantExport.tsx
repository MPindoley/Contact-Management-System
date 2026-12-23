// Moving the book to Slant: three downloads in Slant's own template, plus the
// setup and name fixes that have to happen before they're uploaded.

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useApp } from "../lib/store";
import { downloadCsv } from "../lib/exportCsv";
import {
  buildSlantExport,
  CLIENT_CUSTOM_FIELDS,
  PROSPECT_CUSTOM_FIELDS,
  type SlantSheet,
} from "../lib/slantExport";
import { ADVISOR_LABELS, type AdvisorAssignment } from "../types";
import { Button, Field, Segmented, Select } from "../components/ui";

type Route = "redtail" | "csv";

const BOOKS: AdvisorAssignment[] = ["matt", "joint", "advisor_b"];

export function SlantExport() {
  const { data, today, currentUser } = useApp();
  const [route, setRoute] = useState<Route>("csv");
  const viaRedtail = route === "redtail";
  const [book, setBook] = useState<AdvisorAssignment | "all">("all");
  const result = useMemo(
    () => (data ? buildSlantExport(data, viaRedtail, book) : null),
    [data, viaRedtail, book],
  );

  if (!data || !result || !currentUser) return null;

  const files: Array<{ type: string; slug: string; unit: string; sheet: SlantSheet }> = [
    ...(viaRedtail
      ? []
      : [{ type: "Client", slug: "1-clients", unit: "people", sheet: result.clients }]),
    { type: "Prospect", slug: "2-prospects", unit: "people", sheet: result.prospects },
    {
      type: "Note",
      slug: viaRedtail ? "3-notes-for-redtail-import" : "3-notes",
      unit: "notes",
      sheet: result.notes,
    },
  ];
  const bookSlug = book === "all" ? "all-books" : ADVISOR_LABELS[book].toLowerCase();
  let step = 0;

  return (
    <div className="animate-rise space-y-6">
      <header>
        <Link to="/clients" className="text-[13px] font-medium text-ink-soft hover:text-ink hover:underline">
          ← Clients
        </Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Export for Slant</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-soft">
          {viaRedtail
            ? "Slant imports your clients straight from a Redtail backup, with emails, addresses and birth dates. These files add what only this app has: notes, tiers, tags and prospects."
            : "Your clients, prospects and notes in Slant's import template, inactive households included. Emails, addresses, birth dates and Social Security numbers come out blank because this app doesn't store them."}
        </p>
      </header>

      <Segmented<Route>
        value={route}
        onChange={setRoute}
        className="max-w-md"
        options={[
          { value: "csv", label: "Everything from this app" },
          { value: "redtail", label: "Clients from Redtail" },
        ]}
      />

      <div className="max-w-md">
        <Field
          label="Book"
          hint="A family with clients in two books goes whole with its head's book. Each client keeps their own advisor."
        >
          <Select value={book} onChange={(e) => setBook(e.target.value as AdvisorAssignment | "all")}>
            <option value="all">All books together</option>
            {BOOKS.filter((b) =>
              [...data.clients, ...data.prospects].some((r) => r.assignedAdvisor === b),
            ).map((b) => (
              <option key={b} value={b}>
                {ADVISOR_LABELS[b]}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {currentUser.role !== "assistant" && (
        <p className="rounded-xl border border-gold-300 bg-gold-50 px-4 py-3 text-sm text-gold-900">
          <span className="font-semibold">This login can't export the whole firm.</span>{" "}
          {currentUser.seesAllBooks
            ? "It sees every client, but not the prospects in other advisors' books."
            : "It sees only your own book and joint households."}{" "}
          For a complete export, sign in as the assistant.
        </p>
      )}

      {!viaRedtail && (
        <p className="rounded-xl border border-gold-300 bg-gold-50 px-4 py-3 text-sm text-gold-900">
          <span className="font-semibold">Bringing Redtail into Slant too?</span> Decide before you
          upload the Client file. These clients have no emails for Slant to match on, so importing
          Redtail as well will likely list everyone twice. “Clients from Redtail” avoids that.
        </p>
      )}

      {viaRedtail && (
        <section className="card p-5">
          <h2 className="text-sm font-semibold">{++step}. Import your Redtail backup into Slant</h2>
          <p className="mt-1 text-[13px] text-ink-soft">
            Request a database backup in Redtail's admin settings, then in Slant go to Settings →
            Data import → New import → Redtail and upload it. Do this once: a repeat can create
            duplicates.
          </p>
        </section>
      )}

      {result.review.length > 0 && (
        <section className="card p-5">
          <h2 className="text-sm font-semibold">
            {++step}. Check {result.review.length} {result.review.length === 1 ? "name" : "names"}
          </h2>
          <p className="mt-1 text-[13px] text-ink-soft">
            {viaRedtail
              ? "Notes find their client by first and last name, and these might not match. Rename them like “Whitfield, Daniel & Mara”, using the name in Redtail."
              : "Slant wants one row per person. These couldn't be split with confidence. Rename them like “Whitfield, Daniel & Mara”, or export as is and fix them in Slant."}
          </p>
          <ul className="mt-3 max-h-72 divide-y divide-stone-100 overflow-y-auto">
            {result.review.map((r) => (
              <li key={`${r.id}|${r.reason}`} className="flex flex-wrap justify-between gap-x-4 py-2 text-sm">
                <Link to={`/${r.kind}s/${r.id}`} className="font-medium hover:underline">
                  {r.name}
                </Link>
                <span className="text-[13px] text-ink-soft">{r.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card p-5">
        <h2 className="text-sm font-semibold">
          {++step}. Set up Slant's tiers and fields
        </h2>
        <ul className="mt-2 list-disc space-y-2 pl-5 text-[13px] text-ink-soft">
          <li>
            Under Settings → Book profile, name the tiers S, A, B and C. Slant starts with A to D.
            {viaRedtail &&
              " Redtail doesn't have your tiers, so set them in Slant by hand: each client's summary note lists tier, advisor, assets and tags."}
          </li>
          <li>
            Under Settings → Data customizations → Custom fields, create these as person fields, or
            Slant will have nowhere to put them.
            {!viaRedtail && (
              <span className="mt-1 block text-ink">Clients: {CLIENT_CUSTOM_FIELDS.join(", ")}</span>
            )}
            <span className="mt-1 block text-ink">
              Prospects: {PROSPECT_CUSTOM_FIELDS.join(", ")}
            </span>
          </li>
        </ul>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold">
          {++step}. Download{book !== "all" && ` ${ADVISOR_LABELS[book]}'s book`}, then upload in this order
        </h2>
        <p className="mt-1 text-[13px] text-ink-soft">
          In Slant: Settings → Data import → CSV upload, choosing the matching record type. Notes go
          last because they attach by name, and Slant skips any it can't match without telling you.
          {" "}Every meeting, call and voicemail is its own note that opens with its date.
          {viaRedtail && " Skip the Prospect file if those people are already in Redtail."}
        </p>
        <ul className="mt-3 divide-y divide-stone-100">
          {files.map(({ type, slug, unit, sheet }) => (
            <li key={slug} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="text-sm">
                <span className="font-medium">{type}</span>{" "}
                <span className="tnum text-ink-soft">
                  · {sheet.rows.length} {unit}
                </span>
              </span>
              <Button
                variant="primary"
                disabled={sheet.rows.length === 0}
                aria-label={`Download ${type} CSV`}
                onClick={() => downloadCsv(`slant-${bookSlug}-${slug}-${today}.csv`, sheet.headers, sheet.rows)}
              >
                Download CSV
              </Button>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[13px] text-clay-700">
          Upload each file only once. A second upload creates duplicates.
          {book === "all"
            ? " If you upload one book at a time, don't upload these as well."
            : " Finish this book's files before the next book, and download every book from this same login so the names line up."}
        </p>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold">Notes already in Slant without their dates?</h2>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-2xl text-[13px] text-ink-soft">
            This adds one note per client listing every meeting date, without repeating the notes you
            already uploaded. Upload it as a Note, with the same tab and book you used before so the
            names match.
          </p>
          <Button
            disabled={result.meetingDates.rows.length === 0}
            onClick={() =>
              downloadCsv(
                `slant-${bookSlug}-meeting-dates-${today}.csv`,
                result.meetingDates.headers,
                result.meetingDates.rows,
              )
            }
          >
            Download meeting dates
          </Button>
        </div>
      </section>
    </div>
  );
}
