// Moving the book to Slant: three downloads in Slant's own template, plus the
// setup and name fixes that have to happen before they're uploaded.

import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useApp } from "../lib/store";
import { downloadCsv } from "../lib/exportCsv";
import {
  buildSlantExport,
  CLIENT_CUSTOM_FIELDS,
  PROSPECT_CUSTOM_FIELDS,
  type SlantSheet,
} from "../lib/slantExport";
import { Button } from "../components/ui";

export function SlantExport() {
  const { data, today, currentUser } = useApp();
  const result = useMemo(() => (data ? buildSlantExport(data) : null), [data]);

  if (!result || !currentUser) return null;

  const files: Array<{ type: string; slug: string; unit: string; sheet: SlantSheet }> = [
    { type: "Client", slug: "1-clients", unit: "people", sheet: result.clients },
    { type: "Prospect", slug: "2-prospects", unit: "people", sheet: result.prospects },
    { type: "Note", slug: "3-notes", unit: "notes", sheet: result.notes },
  ];

  return (
    <div className="animate-rise space-y-6">
      <header>
        <Link to="/clients" className="text-[13px] font-medium text-ink-soft hover:text-ink hover:underline">
          ← Clients
        </Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Export for Slant</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-soft">
          Your clients, prospects and notes in Slant's import template, inactive households
          included. Emails, addresses, birth dates and Social Security numbers come out blank
          because this app doesn't store them.
        </p>
      </header>

      {currentUser.role !== "assistant" && (
        <p className="rounded-xl border border-gold-300 bg-gold-50 px-4 py-3 text-sm text-gold-900">
          <span className="font-semibold">This isn't the whole firm.</span>{" "}
          {currentUser.seesAllBooks
            ? "It has every client, but not the prospects in other advisors' books."
            : "It has only your own book and joint households."}{" "}
          For a complete export, sign in as the assistant.
        </p>
      )}

      {result.review.length > 0 && (
        <section className="card p-5">
          <h2 className="text-sm font-semibold">
            1. Check {result.review.length} {result.review.length === 1 ? "name" : "names"}
          </h2>
          <p className="mt-1 text-[13px] text-ink-soft">
            Slant wants one row per person. These couldn't be split with confidence. Rename them
            like “Whitfield, Daniel &amp; Mara”, or export as is and fix them in Slant.
          </p>
          <ul className="mt-3 max-h-72 divide-y divide-stone-100 overflow-y-auto">
            {result.review.map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-x-4 py-2 text-sm">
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
          {result.review.length > 0 ? "2" : "1"}. Set up Slant first
        </h2>
        <ul className="mt-2 list-disc space-y-2 pl-5 text-[13px] text-ink-soft">
          <li>
            Under Settings → Book profile, name the tiers S, A, B and C. Slant starts with A to D.
          </li>
          <li>
            Under Settings → Data customizations → Custom fields, create these as person fields, or
            Slant will have nowhere to put them.
            <span className="mt-1 block text-ink">Clients: {CLIENT_CUSTOM_FIELDS.join(", ")}</span>
            <span className="mt-1 block text-ink">
              Prospects: {PROSPECT_CUSTOM_FIELDS.join(", ")}
            </span>
          </li>
        </ul>
      </section>

      <section className="card p-5">
        <h2 className="text-sm font-semibold">
          {result.review.length > 0 ? "3" : "2"}. Download, then upload in this order
        </h2>
        <p className="mt-1 text-[13px] text-ink-soft">
          In Slant: Settings → Data import → CSV upload, choosing the matching record type. Notes go
          last because they attach to households by name, and Slant skips any it can't match without
          telling you.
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
                onClick={() => downloadCsv(`slant-${slug}-${today}.csv`, sheet.headers, sheet.rows)}
              >
                Download CSV
              </Button>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[13px] text-clay-700">
          Upload each file only once. With no emails to match on, a second upload creates duplicates.
        </p>
      </section>
    </div>
  );
}
