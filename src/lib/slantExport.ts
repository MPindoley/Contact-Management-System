// Export the book in Slant's CSV import template: one file per record type
// (Client, Prospect, Note), because Slant takes one type per upload. The
// template wants one row per person; we hold one row per household, so names
// are split and anything we can't split confidently is listed for review.

import {
  ADVISOR_LABELS,
  CONTACT_TYPE_LABELS,
  FAMILY_ROLE_LABELS,
  PROSPECT_EVENT_LABELS,
  PROSPECT_STATUS_LABELS,
  TIER_RANK,
  TOUCH_AUTHOR_LABELS,
  sortedTags,
  tagLabel,
  type AdvisorAssignment,
  type Client,
  type DataSnapshot,
  type FamilyRole,
  type TouchAuthor,
} from "../types";
import { toISODate } from "./dates";
import { formatPhone } from "./phone";

// Header text is copied from Slant's template, repeated "Country" and "Tags"
// columns included. Don't tidy it.
const PERSON_HEADERS = [
  "Household ID", "Household Name", "Tier", "Household Role",
  "Full name", "First name", "Last name", "Middle name",
  "Mobile Phone", "Work Phone", "Home Phone", "Other Phone", "Fax",
  "Email", "Email Type", "Email 2", "Email 2 Type", "Email 3", "Email 3 Type",
  "Address line 1", "Address line 2", "City", "State", "Zip", "Country", "Address 1 type",
  "Address 2 line 1", "Address 2 line 2", "Address 2 City", "Address 2 State", "Address 2 Zip",
  "Country", "Address 2 type",
  "Social Security Number", "Driver License Number", "Driver License State",
  "Driver License Issue Date", "Driver License Expiration Date",
  "Date of Birth", "Gender", "Marital status", "Job title", "Salutation", "Suffix",
  "Preferred name", "Designations", "Tags",
];

/** Data the template has no column for. These must exist in Slant before the upload. */
export const CLIENT_CUSTOM_FIELDS = [
  "Advisor", "Client Status", "Individual Tier", "Managed Assets", "Money to Capture",
  "Money to Capture Note", "Next Meeting Date", "Next Meeting Note", "Redtail ID",
  "Original Household Name", "Family Role",
];
export const PROSPECT_CUSTOM_FIELDS = ["Advisor", "Prospect Status", "Next Follow-Up Date"];

export const CLIENT_HEADERS = [
  ...PERSON_HEADERS, "Client Since", "Tags", "Linkedin URL", "Company", ...CLIENT_CUSTOM_FIELDS,
];
export const PROSPECT_HEADERS = [
  ...PERSON_HEADERS, "Linkedin URL", "Company", ...PROSPECT_CUSTOM_FIELDS,
];
export const NOTE_HEADERS = ["Record Name*", "Record Type*", "Original created date", "Note Content*"];

type Row = Record<string, string | number | null>;
/** What a note attaches to in Slant, and whose upload it belongs in. */
type NoteRecord = { household: string; name: string; type: string; book: AdvisorAssignment };
type Cells = Array<string | number | null>;

export interface SlantSheet {
  headers: string[];
  rows: Cells[];
}

export interface NameToReview {
  id: string;
  kind: "client" | "prospect";
  name: string;
  reason: string;
}

export interface SlantExport {
  clients: SlantSheet;
  prospects: SlantSheet;
  notes: SlantSheet;
  /** One note per record listing when we met, for notes already uploaded without dates. */
  meetingDates: SlantSheet;
  review: NameToReview[];
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export interface Person {
  first: string;
  middle: string;
  last: string;
  suffix: string;
  full: string;
}

const NOT_A_PERSON =
  /\b(family|household|trust|estate|foundation|llc|llp|pllc|inc|corp|company|ltd|partnership)\b/i;
const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
const INITIAL = /^[a-z]\.?$/i;

/**
 * "Whitfield, Daniel & Mara" → Daniel Whitfield, Mara Whitfield. Also reads
 * "Daniel & Mara Whitfield". When a name isn't clearly people ("Castellanos
 * Family") it is kept whole as the full name and `sure` is false.
 */
export function splitPeople(name: string): { people: Person[]; sure: boolean } {
  const whole = name.trim();
  const unsplit = {
    people: [{ first: "", middle: "", last: "", suffix: "", full: whole }],
    sure: false,
  };
  if (!whole || NOT_A_PERSON.test(whole)) return unsplit;

  const parts = whole.split(/\s*[&+]\s*|\s+and\s+/i).filter((p) => p.trim());
  let sure = parts.length <= 2 && !/[()/\d"]/.test(whole);
  let sharedLast = "";

  const people = parts.map((part) => {
    const comma = part.indexOf(",");
    const lastFirst = comma > 0 && !SUFFIX.test(part.slice(comma + 1).trim());
    if (lastFirst) sharedLast = part.slice(0, comma).trim();
    let last = sharedLast;
    const words = (lastFirst ? part.slice(comma + 1) : part).split(/[\s,]+/).filter(Boolean);
    const suffix = words.length > 1 && SUFFIX.test(words.at(-1)!) ? words.pop()! : "";
    if (!last && words.length > 1 && !INITIAL.test(words.at(-1)!)) last = words.pop()!;
    const middle = words.length > 1 && INITIAL.test(words.at(-1)!) ? words.pop()! : "";
    // "Whitfield, Daniel & Mara Jones" — a double first name, or her own surname?
    if (!lastFirst && sharedLast && words.length > 1) sure = false;
    return { first: words.join(" "), middle, last, suffix };
  });

  // "Daniel & Mara Whitfield": the surname is only on the final name.
  const finalLast = people.at(-1)?.last ?? "";
  // "Mary Ann & Bob Smith" reads the same as two surnames, so have someone look.
  if (!sharedLast && people.some((p) => p.last && p.last !== finalLast)) sure = false;
  for (const p of people) p.last ||= finalLast;
  if (people.length === 0 || people.some((p) => !p.first || !p.last)) return unsplit;

  return {
    people: people.map((p) => ({
      ...p,
      full: [p.first, p.middle, p.last, p.suffix].filter(Boolean).join(" "),
    })),
    sure,
  };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** YYYY-MM-DD → MM/DD/YYYY. */
function usDate(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

/** Slant needs the country code. Anything that isn't a US number goes as typed. */
function slantPhone(raw: string | null): string {
  const formatted = formatPhone(raw);
  return /^\(\d{3}\) \d{3}-\d{4}$/.test(formatted) ? `+1 ${formatted}` : formatted;
}

/** Slant files notes by household name, so two households can't share one. */
function uniqueNamer(): (name: string) => string {
  const taken = new Set<string>();
  return (name) => {
    const base = name.trim();
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${base} (${n})`;
    taken.add(candidate.toLowerCase());
    return candidate;
  };
}

function personCells(p: Person): Row {
  return {
    "Full name": p.full, "First name": p.first, "Last name": p.last,
    "Middle name": p.middle, Suffix: p.suffix,
  };
}

/**
 * After a Redtail import the names in Slant are Redtail's, not ours, so notes
 * have to match on the person: "Daniel Whitfield". Null when that isn't safe —
 * no clear person, or a name two households share, where a note could land on
 * the wrong client.
 */
function personalNames(
  records: Array<{ id: string; name: string; household: string }>,
): Map<string, { name: string | null; shared: boolean }> {
  const short = (p: Person) => (p.first && p.last ? `${p.first} ${p.last}` : p.full);
  const holders = new Map<string, Set<string>>();
  for (const r of records) {
    for (const p of splitPeople(r.name).people) {
      const key = short(p).toLowerCase();
      holders.set(key, (holders.get(key) ?? new Set()).add(r.household));
    }
  }
  return new Map(
    records.map((r) => {
      const person = splitPeople(r.name).people[0];
      const shared = holders.get(short(person).toLowerCase())!.size > 1;
      return [r.id, { name: person.first && !shared ? short(person) : null, shared }];
    }),
  );
}

const toSheet = (headers: string[], rows: Row[]): SlantSheet => ({
  headers,
  rows: rows.map((r) => headers.map((h) => r[h] ?? "")),
});

// "Other adult" is Slant's own label for members outside its four main roles.
const OTHER_ADULT = "Other adult";
const HEAD = "Head of Household";
const SLANT_ROLE: Partial<Record<FamilyRole, string>> = {
  spouse: "Spouse",
  partner: "Partner",
  child: "Dependent child",
};

// ---------------------------------------------------------------------------
// The export
// ---------------------------------------------------------------------------

/**
 * `viaRedtail`: the clients reach Slant from a Redtail backup, so notes are
 * addressed to people instead of our household names, and each client gets a
 * summary note carrying what Redtail doesn't have (tier, tags, assets…).
 *
 * `book`: only that book's records, for uploading one book at a time. A family
 * goes whole into its head's book, so the three books add up to exactly "all".
 * Names are still worked out over everything, or the same household name in two
 * books would collide once both are in Slant.
 */
export function buildSlantExport(
  data: DataSnapshot,
  viaRedtail = false,
  book: AdvisorAssignment | "all" = "all",
): SlantExport {
  const inBook = (owner: AdvisorAssignment) => book === "all" || owner === book;
  const review: NameToReview[] = [];
  const tagDefs = sortedTags(data.clientTags);

  // Clients. A linked family becomes one Slant household.
  const households = new Map<string, Client[]>();
  for (const c of data.clients) {
    const id = c.familyId ?? c.id;
    households.set(id, [...(households.get(id) ?? []), c]);
  }

  const clientRows: Row[] = [];
  const recordNameByClient = new Map<string, string>();
  const bookByClient = new Map<string, AdvisorAssignment>();
  const householdByClient = new Map<string, string>();
  const mainRowByClient = new Map<string, Row>();
  const uniqueClientName = uniqueNamer();

  for (const [householdId, members] of households) {
    const family = data.families.find((f) => f.id === householdId);
    const householdName = uniqueClientName(
      members.length > 1 && family ? family.name : members[0].householdName,
    );
    // Slant wants exactly one head per household.
    const head =
      members.find((m) => m.familyRole === "head") ?? members.find((m) => m.active) ?? members[0];
    const ordered = [head, ...members.filter((m) => m !== head)];
    const hasSpouse = ordered
      .slice(1)
      .some((m) => m.familyRole === "spouse" || m.familyRole === "partner");

    // Slant keeps tier and tags per household, so every row has to agree.
    const shared: Row = {
      "Household ID": householdId,
      "Household Name": householdName,
      Tier: members.map((m) => m.tier).sort((a, b) => TIER_RANK[a] - TIER_RANK[b])[0],
      Tags: [...new Set(members.flatMap((m) => m.tags))].map((t) => tagLabel(tagDefs, t)).join(", "),
    };

    const split = new Map(ordered.map((m) => [m.id, splitPeople(m.householdName)]));
    const listed = new Set<string>();
    for (const m of ordered) {
      recordNameByClient.set(m.id, householdName);
      bookByClient.set(m.id, head.assignedAdvisor);
      householdByClient.set(m.id, householdId);
      const { people, sure } = split.get(m.id)!;
      const key = people[0].full.toLowerCase();
      if (inBook(head.assignedAdvisor) && (!sure || (listed.has(key) && !viaRedtail))) {
        review.push({
          id: m.id,
          kind: "client",
          name: m.householdName,
          reason: sure ? "Same person listed twice in this family" : "Check first and last name",
        });
      }
      listed.add(key);
    }

    for (const m of ordered) {
      const owner: Row = {
        Advisor: ADVISOR_LABELS[m.assignedAdvisor],
        "Client Status": m.active ? "Active" : "Inactive",
      };
      split.get(m.id)!.people.forEach((person, i) => {
        if (i === 0) {
          const row: Row = {
            ...shared,
            ...owner,
            ...personCells(person),
            "Household Role":
              m === head ? HEAD : ((m.familyRole && SLANT_ROLE[m.familyRole]) ?? OTHER_ADULT),
            "Mobile Phone": slantPhone(m.phone),
            "Individual Tier": m.tier,
            "Managed Assets": m.revenue,
            "Money to Capture": m.heldAway ? "Yes" : "",
            "Money to Capture Note": m.heldAwayNote,
            "Next Meeting Date": usDate(m.nextMeetingDate),
            "Next Meeting Note": m.nextMeetingNote,
            "Redtail ID": m.redtailId,
            "Original Household Name": m.householdName,
            "Family Role": m.familyRole && FAMILY_ROLE_LABELS[m.familyRole],
          };
          if (inBook(head.assignedAdvisor)) clientRows.push(row);
          mainRowByClient.set(m.id, row);
          return;
        }
        // The "& Mara" half — unless Mara already has her own row in the family.
        const key = person.full.toLowerCase();
        if (listed.has(key)) return;
        listed.add(key);
        if (inBook(head.assignedAdvisor)) clientRows.push({
          ...shared,
          ...owner,
          ...personCells(person),
          "Household Role": m === head && i === 1 && !hasSpouse ? "Spouse" : OTHER_ADULT,
        });
      });
    }
  }

  if (viaRedtail) {
    const personal = personalNames(
      data.clients.map((c) => ({ id: c.id, name: c.householdName, household: c.familyId ?? c.id })),
    );
    for (const c of data.clients) {
      const { name, shared } = personal.get(c.id)!;
      // Deliberately matches nothing: better skipped than on the wrong client.
      recordNameByClient.set(c.id, name ?? (shared ? `${c.householdName} (add by hand)` : c.householdName));
      if (shared && inBook(bookByClient.get(c.id)!)) {
        review.push({
          id: c.id,
          kind: "client",
          name: c.householdName,
          reason: "Shares a name with another client: link as a family, or add its notes by hand",
        });
      }
    }
  }

  // Prospects. Converting one leaves the prospect behind next to the new
  // client, so send those notes to the client instead of listing them twice.
  const clientByName = new Map(data.clients.map((c) => [c.householdName.trim().toLowerCase(), c]));
  const prospectRows: Row[] = [];
  const clientRecord = (id: string): NoteRecord => ({
    household: householdByClient.get(id)!,
    name: recordNameByClient.get(id)!,
    type: "Client",
    book: bookByClient.get(id)!,
  });
  const recordForProspect = new Map<string, NoteRecord>();
  const uniqueProspectName = uniqueNamer();
  const personalProspect = personalNames(
    data.prospects.map((p) => ({ id: p.id, name: p.name, household: p.id })),
  );

  for (const p of data.prospects) {
    const client = p.status === "converted" && clientByName.get(p.name.trim().toLowerCase());
    if (client) {
      recordForProspect.set(p.id, clientRecord(client.id));
      continue;
    }
    const householdName = uniqueProspectName(p.name);
    recordForProspect.set(p.id, {
      household: p.id,
      name: (viaRedtail && personalProspect.get(p.id)!.name) || householdName,
      type: "Prospect",
      book: p.assignedAdvisor,
    });
    if (!inBook(p.assignedAdvisor)) continue;
    const { people, sure } = splitPeople(p.name);
    if (!sure) {
      review.push({ id: p.id, kind: "prospect", name: p.name, reason: "Check first and last name" });
    }
    people.forEach((person, i) =>
      prospectRows.push({
        "Household ID": p.id,
        "Household Name": householdName,
        "Household Role": i === 0 ? HEAD : i === 1 ? "Spouse" : OTHER_ADULT,
        ...personCells(person),
        "Mobile Phone": i === 0 ? slantPhone(p.phone) : "",
        Advisor: ADVISOR_LABELS[p.assignedAdvisor],
        "Prospect Status": PROSPECT_STATUS_LABELS[p.status],
        "Next Follow-Up Date": usDate(p.nextFollowUp),
      }),
    );
  }

  // Notes. Every touch goes across, written up or not: it is the service record.
  const notes: Array<{ record: string; type: string; date: string; content: string }> = [];
  const addNote = (
    record: NoteRecord,
    date: string,
    heading: Array<string | false | null>,
    text: string | null,
  ) => {
    if (!inBook(record.book)) return;
    notes.push({
      record: record.name,
      type: record.type,
      date,
      content: [heading.filter(Boolean).join(" · "), text?.trim()].filter(Boolean).join(" — "),
    });
  };

  // A joint meeting is stored once per member; inside one Slant household those
  // copies are the same note, so write it once and name who it covered.
  const clientById = new Map(data.clients.map((c) => [c.id, c]));
  const touches = new Map<string, { event: DataSnapshot["contactEvents"][number]; who: string[] }>();
  for (const e of data.contactEvents) {
    const client = clientById.get(e.clientId);
    if (!client) continue;
    const key = e.groupId
      ? JSON.stringify([e.groupId, recordNameByClient.get(client.id), e.type, e.eventDate, e.advisor, e.durationMinutes, e.notes])
      : e.id;
    const seen = touches.get(key);
    if (seen) seen.who.push(client.householdName);
    else touches.set(key, { event: e, who: [client.householdName] });
  }
  const by = (author: TouchAuthor) => TOUCH_AUTHOR_LABELS[author];
  const met = new Map<string, { record: NoteRecord; meetings: Array<{ date: string; who: string }> }>();
  const addMeeting = (record: NoteRecord, date: string, author: TouchAuthor) => {
    if (!inBook(record.book)) return;
    // By household, not name alone: two clients can share a name.
    const key = `${record.household}|${record.name}`;
    const entry = met.get(key) ?? { record, meetings: [] };
    entry.meetings.push({ date, who: by(author) });
    met.set(key, entry);
  };
  for (const { event: e, who } of touches.values()) {
    const name = recordNameByClient.get(e.clientId)!;
    if (e.type === "meeting") addMeeting(clientRecord(e.clientId), e.eventDate, e.advisor);
    addNote(
      clientRecord(e.clientId),
      e.eventDate,
      [
        // Dated in the text as well as the column, so the date survives however Slant maps it.
        `${CONTACT_TYPE_LABELS[e.type]} on ${usDate(e.eventDate)}`,
        by(e.advisor),
        e.durationMinutes !== null && `${e.durationMinutes} min`,
        // Only worth saying when the household is a family of several records.
        (who.length > 1 || (!viaRedtail && Boolean(clientById.get(e.clientId)!.familyId))) &&
          who.join("; ") !== name &&
          who.join("; "),
      ],
      e.notes,
    );
  }
  if (viaRedtail) {
    for (const c of data.clients) {
      const row = {
        ...mainRowByClient.get(c.id)!,
        Tags: c.tags.map((t) => tagLabel(tagDefs, t)).join(", "),
      } as Row;
      const facts = [...CLIENT_CUSTOM_FIELDS, "Tags", "Mobile Phone"]
        .filter((h) => row[h] !== null && row[h] !== "")
        .map((h) => `${h}: ${row[h]}`);
      addNote(
        clientRecord(c.id), "",
        ["Relationship Hub record"], facts.join("; "),
      );
    }
  }
  for (const p of data.prospects) {
    if (p.notes?.trim()) {
      addNote(recordForProspect.get(p.id)!, toISODate(new Date(p.createdAt)), ["Prospect notes"], p.notes);
    }
  }
  for (const e of data.prospectEvents) {
    const record = recordForProspect.get(e.prospectId);
    if (record && e.type === "meeting") addMeeting(record, e.eventDate, e.advisor);
    if (record) addNote(record, e.eventDate, [`${PROSPECT_EVENT_LABELS[e.type]} on ${usDate(e.eventDate)}`, by(e.advisor)], e.notes);
  }
  notes.sort((a, b) => a.record.localeCompare(b.record) || a.date.localeCompare(b.date));

  return {
    clients: toSheet(CLIENT_HEADERS, clientRows),
    prospects: toSheet(PROSPECT_HEADERS, prospectRows),
    notes: {
      headers: NOTE_HEADERS,
      rows: notes.map((n) => [n.record, n.type, usDate(n.date), n.content]),
    },
    meetingDates: {
      headers: NOTE_HEADERS,
      rows: [...met.values()]
        .sort((a, b) => a.record.name.localeCompare(b.record.name))
        .map(({ record, meetings }) => {
          meetings.sort((a, b) => b.date.localeCompare(a.date));
          const list = [...new Set(meetings.map((m) => `${usDate(m.date)} (${m.who})`))].join("; ");
          return [record.name, record.type, "", `Meeting dates, newest first: ${list}`];
        }),
    },
    review,
  };
}
