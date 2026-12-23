// Supabase backend. The service engine lives in the database (see
// supabase/migrations/0001_init.sql): inserting a contact event recomputes
// due dates and rebuilds tasks via triggers, so this adapter just writes
// rows and reloads. Mutations refetch wholesale — bulletproof at Phase 1
// scale and immune to drift between app state and the database.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type {
  AddClientInput,
  AddClientTagInput,
  AddProspectInput,
  AdvisorAssignment,
  AdvisorKey,
  TouchAuthor,
  Client,
  ClientTag,
  ClientTagDef,
  ContactEvent,
  ContactType,
  DataSnapshot,
  DueDate,
  Family,
  FamilyRole,
  LogContactInput,
  LogProspectInput,
  Priority,
  Prospect,
  ProspectEvent,
  ProspectEventType,
  ProspectStatus,
  Role,
  ServiceModel,
  Task,
  TaskStatus,
  Tier,
  TouchType,
  UpdateClientInput,
  UpdateClientTagInput,
  UpdateContactInput,
  UpdateProspectInput,
  User,
} from "../../types";
import type { DataAdapter } from "./adapter";
import { surnameOf } from "../importCsv";
import { uid } from "../../engine/serviceEngine";
import { DEFAULT_CLIENT_TAGS, slugifyTag } from "../../types";
import { planHouseholdCatchUp } from "../household";
import { todayISO } from "../dates";

const rawUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

// Tolerate the most common paste mistake (trailing slash). The value must be
// the project's base API URL: https://YOUR-REF.supabase.co
const url = rawUrl?.trim().replace(/\/+$/, "");

export const isSupabaseConfigured = Boolean(url && anonKey);

/**
 * A human-readable diagnosis when VITE_SUPABASE_URL is present but wrong —
 * e.g. the dashboard page URL was pasted instead of the project API URL.
 * Shown on the sign-in screen before anyone hits a cryptic gateway error.
 */
export const supabaseConfigWarning: string | null = (() => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "supabase.com" || parsed.hostname === "www.supabase.com") {
      return "VITE_SUPABASE_URL points at the Supabase website, not your project. Use the Project URL from Project Settings → API — it looks like https://abcd1234.supabase.co — then redeploy.";
    }
    if (parsed.pathname !== "/") {
      return `VITE_SUPABASE_URL must be just the project URL with nothing after the domain (got a path: ${parsed.pathname}). Copy the Project URL from Project Settings → API, then redeploy.`;
    }
  } catch {
    return "VITE_SUPABASE_URL is not a valid URL. Copy the Project URL from Project Settings → API (https://abcd1234.supabase.co), then redeploy.";
  }
  return null;
})();

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error("Supabase is not configured — set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
  }
  client ??= createClient(url!, anonKey!);
  return client;
}

// ---------------------------------------------------------------------------
// Row mappers (snake_case DB ⇄ camelCase domain)
// ---------------------------------------------------------------------------

interface UserRow {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  advisor_key: AdvisorKey | null;
  sees_all_books: boolean | null;
  auth_user_id: string | null;
}
interface ClientRow {
  id: string;
  household_name: string;
  assigned_advisor: AdvisorAssignment;
  tier: Tier;
  active: boolean;
  phone: string | null;
  redtail_id: string | null;
  revenue: number | null;
  held_away: boolean;
  held_away_note: string | null;
  family_id: string | null;
  family_role: FamilyRole | null;
  mirror_touches: boolean | null;
  tags: ClientTag[] | null;
  next_meeting_date: string | null;
  next_meeting_note: string | null;
  created_at: string;
}
interface FamilyRow {
  id: string;
  name: string;
  created_at: string;
}
interface ClientTagRow {
  id: string;
  label: string;
  keywords: string[] | null;
  sort_order: number | null;
}
interface ServiceModelRow {
  tier: Tier;
  meeting_interval_days: number;
  call_interval_days: number;
  min_revenue: number | null;
  description: string | null;
  /** Absent until migration 0013 has run. */
  meetings_cover_calls?: number | null;
}
interface ContactEventRow {
  id: string;
  client_id: string;
  advisor: TouchAuthor;
  type: ContactType;
  event_date: string;
  duration_minutes: number | null;
  notes: string | null;
  group_id: string | null;
  created_at: string;
}
interface DueDateRow {
  id: string;
  client_id: string;
  type: TouchType;
  due_date: string;
  computed_from_event_id: string | null;
  snoozed_until: string | null;
  updated_at: string;
}
interface TaskRow {
  id: string;
  client_id: string;
  type: TouchType;
  due_date: string;
  days_overdue: number;
  priority: Priority;
  status: TaskStatus;
  created_at: string;
}

const mapUser = (r: UserRow): User => ({
  id: r.id,
  name: r.name,
  email: r.email,
  role: r.role,
  advisorKey: r.advisor_key,
  seesAllBooks: r.sees_all_books ?? r.role === "assistant",
});
const mapClient = (r: ClientRow): Client => ({
  id: r.id,
  householdName: r.household_name,
  assignedAdvisor: r.assigned_advisor,
  tier: r.tier,
  active: r.active,
  phone: r.phone,
  redtailId: r.redtail_id,
  revenue: r.revenue ?? null,
  heldAway: r.held_away ?? false,
  heldAwayNote: r.held_away_note,
  familyId: r.family_id ?? null,
  familyRole: r.family_role ?? null,
  // Defaults true so a database still on 0009 reads as "everyone mirrors",
  // which is exactly how it behaved before this column existed.
  mirrorTouches: r.mirror_touches ?? true,
  tags: r.tags ?? [],
  nextMeetingDate: r.next_meeting_date ?? null,
  nextMeetingNote: r.next_meeting_note ?? null,
  createdAt: r.created_at,
});
const mapClientTag = (r: ClientTagRow): ClientTagDef => ({
  id: r.id,
  label: r.label,
  keywords: r.keywords ?? [],
  sortOrder: r.sort_order ?? 0,
});
const mapFamily = (r: FamilyRow): Family => ({
  id: r.id,
  name: r.name,
  createdAt: r.created_at,
});
const mapModel = (r: ServiceModelRow): ServiceModel => ({
  tier: r.tier,
  meetingIntervalDays: r.meeting_interval_days,
  callIntervalDays: r.call_interval_days,
  minRevenue: r.min_revenue,
  description: r.description,
  // undefined (not null) when the column is missing, so the Tiers screen can
  // tell "turned off" apart from "migration 0013 not run yet".
  meetingsCoverCalls: "meetings_cover_calls" in r ? (r.meetings_cover_calls ?? null) : undefined,
});
const mapEvent = (r: ContactEventRow): ContactEvent => ({
  id: r.id,
  clientId: r.client_id,
  advisor: r.advisor,
  type: r.type,
  eventDate: r.event_date,
  durationMinutes: r.duration_minutes,
  notes: r.notes,
  groupId: r.group_id ?? null,
  createdAt: r.created_at,
});
const mapDueDate = (r: DueDateRow): DueDate => ({
  id: r.id,
  clientId: r.client_id,
  type: r.type,
  dueDate: r.due_date,
  computedFromEventId: r.computed_from_event_id,
  snoozedUntil: r.snoozed_until,
  updatedAt: r.updated_at,
});
const mapTask = (r: TaskRow): Task => ({
  id: r.id,
  clientId: r.client_id,
  type: r.type,
  dueDate: r.due_date,
  daysOverdue: r.days_overdue,
  priority: r.priority,
  status: r.status,
  createdAt: r.created_at,
});

interface ProspectRow {
  id: string;
  name: string;
  assigned_advisor: AdvisorAssignment;
  phone: string | null;
  status: ProspectStatus;
  notes: string | null;
  next_follow_up: string | null;
  created_at: string;
  updated_at: string;
}
interface ProspectEventRow {
  id: string;
  prospect_id: string;
  advisor: TouchAuthor;
  type: ProspectEventType;
  event_date: string;
  notes: string | null;
  created_at: string;
}

const mapProspect = (r: ProspectRow): Prospect => ({
  id: r.id,
  name: r.name,
  assignedAdvisor: r.assigned_advisor,
  phone: r.phone,
  status: r.status,
  notes: r.notes,
  nextFollowUp: r.next_follow_up,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const mapProspectEvent = (r: ProspectEventRow): ProspectEvent => ({
  id: r.id,
  prospectId: r.prospect_id,
  advisor: r.advisor,
  type: r.type,
  eventDate: r.event_date,
  notes: r.notes,
  createdAt: r.created_at,
});

function unwrap<T>(result: { data: T | null; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  if (result.data === null) throw new Error(`${what}: no data returned`);
  return result.data;
}

/**
 * Every row of a table. Supabase caps each response (1,000 rows by default)
 * whatever .limit() asks for, and says nothing when it does, so a single select
 * quietly drops the oldest history. Page until the exact count is in.
 */
export async function fetchAllRows<T>(
  db: SupabaseClient,
  table: string,
  what: string,
  orderBy: string,
  ascending = true,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, count, error } = await db
      .from(table)
      .select("*", { count: "exact" })
      .order(orderBy, { ascending })
      .order("id") // unique tiebreak, or rows can repeat or vanish between pages
      .range(rows.length, rows.length + 999);
    if (error) throw new Error(`${what}: ${error.message}`);
    rows.push(...(data as T[]));
    if (data.length === 0 || rows.length >= (count ?? 0)) return rows;
  }
}

/**
 * Row-level security speaks in Postgres. Nobody using a CRM should have to.
 */
/** Keywords are matched lower-case, so they are stored that way. */
function normaliseKeywords(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of raw) {
    const v = k.trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function friendlyWriteError(message: string): string {
  if (/row-level security|violates row-level/i.test(message)) {
    return "that household is in another advisor's book. Ask them to log it.";
  }
  return message;
}

export function createSupabaseAdapter(): DataAdapter {
  const db = getSupabase();

  /**
   * Delete family rows that no longer have any members.
   *
   * Runs as a security-definer function so it counts members across every
   * advisor's book. The old client-side version counted them through the
   * *caller's* row-level security scope while deleting from an unscoped
   * `families` table — so whenever a restricted advisor linked or unlinked
   * anyone, every family whose remaining members lived in another book looked
   * empty and was deleted, and `on delete set null` quietly unlinked those
   * households. Neither advisor was ever told.
   */
  async function pruneEmptyFamilies(): Promise<void> {
    const { error } = await db.rpc("fn_prune_empty_families");
    // The function arrives with migration 0009. Until then, skip the tidy-up:
    // an empty family row left lying around is harmless, and the old
    // client-side version is the thing we are deliberately not doing.
    if (error && !/does not exist|find the function|schema cache/i.test(error.message)) {
      throw new Error(`Tidying families: ${error.message}`);
    }
  }

  async function fetchSnapshot(): Promise<DataSnapshot> {
    const [
      users, clients, models, events, dueDates, tasks, prospects, prospectEvents, families,
      clientTags,
    ] = await Promise.all([
        db.from("users").select("*").order("name"),
        fetchAllRows<ClientRow>(db, "clients", "Loading clients", "household_name"),
        db.from("service_models").select("*").order("tier"),
        fetchAllRows<ContactEventRow>(db, "contact_events", "Loading contact events", "event_date", false),
        fetchAllRows<DueDateRow>(db, "due_dates", "Loading due dates", "due_date"),
        fetchAllRows<TaskRow>(db, "tasks", "Loading tasks", "due_date"),
        fetchAllRows<ProspectRow>(db, "prospects", "Loading prospects", "name"),
        fetchAllRows<ProspectEventRow>(db, "prospect_events", "Loading prospect events", "event_date", false),
        fetchAllRows<FamilyRow>(db, "families", "Loading families", "name"),
        db.from("client_tags").select("*").order("sort_order"),
      ]);

    return {
      users: unwrap<UserRow[]>(users, "Loading users").map(mapUser),
      clients: clients.map(mapClient),
      serviceModels: unwrap<ServiceModelRow[]>(models, "Loading service models").map(mapModel),
      contactEvents: events.map(mapEvent),
      dueDates: dueDates.map(mapDueDate),
      tasks: tasks.map(mapTask),
      prospects: prospects.map(mapProspect),
      prospectEvents: prospectEvents.map(mapProspectEvent),
      families: families.map(mapFamily),
      // Falls back to the built-in set when the table is missing, so the app
      // still runs against a database that has not had migration 0011 yet.
      clientTags: clientTags.error
        ? DEFAULT_CLIENT_TAGS.map((t) => ({ ...t, keywords: [...t.keywords] }))
        : unwrap<ClientTagRow[]>(clientTags, "Loading tags").map(mapClientTag),
    };
  }

  return {
    mode: "supabase",

    load: fetchSnapshot,

    async logContact(input: LogContactInput) {
      // One conversation, one row per household it covered — each household's
      // clock is its own — tied together by a shared group id. A multi-row
      // insert is a single statement, so it either all lands or none of it
      // does; the family's clocks can never end up half-updated.
      const alsoIds = [...new Set(input.alsoForClientIds ?? [])].filter((id) => id !== input.clientId);
      const clientIds = [input.clientId, ...alsoIds];
      const groupId = clientIds.length > 1 ? uid() : null;
      const rows = clientIds.map((clientId) => ({
        client_id: clientId,
        advisor: input.advisor,
        type: input.type,
        event_date: input.eventDate,
        duration_minutes: input.durationMinutes,
        notes: input.notes?.trim() || null,
        group_id: groupId,
      }));

      const { data, error } = await db.from("contact_events").insert(rows).select("id");
      if (error) throw new Error(`Logging contact: ${friendlyWriteError(error.message)}`);
      // .select() above is not decoration: without it a write the database
      // declined to apply comes back looking like a success.
      if ((data?.length ?? 0) < rows.length) {
        throw new Error(
          "Part of that household is in another advisor's book — nothing was logged. Ask them to log it.",
        );
      }

      // A booked meeting that has now happened is no longer upcoming; a booking
      // further out (a different appointment) is left alone.
      if (input.type === "meeting") {
        await db
          .from("clients")
          .update({ next_meeting_date: null, next_meeting_note: null })
          .in("id", clientIds)
          .lte("next_meeting_date", input.eventDate);
      }
      return fetchSnapshot();
    },

    async addClient(input: AddClientInput) {
      const inserted = await db
        .from("clients")
        .insert({
          household_name: input.householdName.trim(),
          assigned_advisor: input.assignedAdvisor,
          tier: input.tier,
          phone: input.phone?.trim() || null,
          redtail_id: input.redtailId?.trim() || null,
          revenue: input.revenue,
          held_away: input.heldAway,
          held_away_note: input.heldAwayNote?.trim() || null,
          tags: input.tags ?? [],
        })
        .select("id")
        .single();
      const { id } = unwrap<{ id: string }>(inserted, "Adding client");

      const seedAdvisor = input.assignedAdvisor === "joint" ? "matt" : input.assignedAdvisor;
      const seeds = [
        input.lastMeetingDate && { type: "meeting" as const, event_date: input.lastMeetingDate },
        input.lastCallDate && { type: "call" as const, event_date: input.lastCallDate },
      ].filter(Boolean) as Array<{ type: TouchType; event_date: string }>;

      if (seeds.length > 0) {
        const { error } = await db.from("contact_events").insert(
          seeds.map((s) => ({
            client_id: id,
            advisor: seedAdvisor,
            type: s.type,
            event_date: s.event_date,
            notes: "Logged while adding the household.",
          })),
        );
        if (error) throw new Error(`Seeding contact history: ${error.message}`);
      }
      return fetchSnapshot();
    },

    async importClients(inputs: AddClientInput[], updates: Array<{ id: string; patch: UpdateClientInput }> = []) {
      // Chunked bulk inserts; the database triggers compute due dates and
      // tasks per row, so the queue is live the moment this resolves.
      const CHUNK = 100;
      for (let i = 0; i < inputs.length; i += CHUNK) {
        const chunk = inputs.slice(i, i + CHUNK);
        const inserted = await db
          .from("clients")
          .insert(
            chunk.map((c) => ({
              household_name: c.householdName.trim(),
              assigned_advisor: c.assignedAdvisor,
              tier: c.tier,
              phone: c.phone?.trim() || null,
              redtail_id: c.redtailId?.trim() || null,
              revenue: c.revenue,
              held_away: c.heldAway,
              held_away_note: c.heldAwayNote?.trim() || null,
              tags: c.tags ?? [],
            })),
          )
          .select("id");
        const ids = unwrap<Array<{ id: string }>>(inserted, "Importing clients");

        const events = chunk.flatMap((c, j) => {
          const seedAdvisor = c.assignedAdvisor === "joint" ? "matt" : c.assignedAdvisor;
          return [
            c.lastMeetingDate && {
              client_id: ids[j].id,
              advisor: seedAdvisor,
              type: "meeting" as const,
              event_date: c.lastMeetingDate,
              notes: "Imported from CSV.",
            },
            c.lastCallDate && {
              client_id: ids[j].id,
              advisor: seedAdvisor,
              type: "call" as const,
              event_date: c.lastCallDate,
              notes: "Imported from CSV.",
            },
          ].filter(Boolean) as Array<Record<string, unknown>>;
        });

        if (events.length > 0) {
          const { error } = await db.from("contact_events").insert(events);
          if (error) throw new Error(`Importing contact history: ${error.message}`);
        }
      }

      // Reconcile existing households — client fields only. The tier-change
      // trigger reflows due dates; contact history is never touched.
      for (const { id, patch } of updates) {
        const row: Record<string, unknown> = {};
        if (patch.householdName !== undefined) row.household_name = patch.householdName.trim();
        if (patch.assignedAdvisor !== undefined) row.assigned_advisor = patch.assignedAdvisor;
        if (patch.tier !== undefined) row.tier = patch.tier;
        if (patch.active !== undefined) row.active = patch.active;
        if (patch.phone !== undefined) row.phone = patch.phone?.trim() || null;
      if (patch.revenue !== undefined) row.revenue = patch.revenue;
      if (patch.familyId !== undefined) row.family_id = patch.familyId;
      if (patch.familyRole !== undefined) row.family_role = patch.familyRole;
        if (patch.revenue !== undefined) row.revenue = patch.revenue;
        if (patch.familyId !== undefined) row.family_id = patch.familyId;
        if (patch.familyRole !== undefined) row.family_role = patch.familyRole;
        if (patch.heldAway !== undefined) row.held_away = patch.heldAway;
        if (patch.heldAwayNote !== undefined) row.held_away_note = patch.heldAwayNote?.trim() || null;
        if (patch.tags !== undefined) row.tags = patch.tags;
        if (Object.keys(row).length === 0) continue;
        const { error } = await db.from("clients").update(row).eq("id", id);
        if (error) throw new Error(`Updating ${id}: ${error.message}`);
      }
      return fetchSnapshot();
    },

    async updateContactEvent(eventId: string, patch: UpdateContactInput) {
      const row: Record<string, unknown> = {};
      if (patch.advisor !== undefined) row.advisor = patch.advisor;
      if (patch.type !== undefined) row.type = patch.type;
      if (patch.eventDate !== undefined) row.event_date = patch.eventDate;
      if (patch.durationMinutes !== undefined) row.duration_minutes = patch.durationMinutes;
      if (patch.notes !== undefined) row.notes = patch.notes?.trim() || null;

      const { error } = await db.from("contact_events").update(row).eq("id", eventId);
      if (error) throw new Error(`Updating contact: ${error.message}`);
      return fetchSnapshot();
    },

    async deleteContactEvent(eventId: string) {
      const { error } = await db.from("contact_events").delete().eq("id", eventId);
      if (error) throw new Error(`Deleting contact: ${error.message}`);
      return fetchSnapshot();
    },

    async snoozeTouch(clientId: string, type: TouchType, untilDate: string | null) {
      const { error } = await db.rpc("snooze_touch", {
        p_client: clientId,
        p_type: type,
        p_until: untilDate,
      });
      if (error) throw new Error(`Snoozing: ${error.message}`);
      return fetchSnapshot();
    },

    async planOutreach(items: Array<{ clientId: string; dueDate: string }>) {
      const { error } = await db.rpc("plan_outreach", {
        p_items: items.map((i) => ({ client_id: i.clientId, due_date: i.dueDate })),
      });
      if (error) throw new Error(`Planning outreach: ${error.message}`);
      return fetchSnapshot();
    },

    async updateClient(clientId: string, patch: UpdateClientInput) {
      const row: Record<string, unknown> = {};
      if (patch.householdName !== undefined) row.household_name = patch.householdName.trim();
      if (patch.assignedAdvisor !== undefined) row.assigned_advisor = patch.assignedAdvisor;
      if (patch.tier !== undefined) row.tier = patch.tier;
      if (patch.active !== undefined) row.active = patch.active;
      if (patch.phone !== undefined) row.phone = patch.phone?.trim() || null;
      if (patch.revenue !== undefined) row.revenue = patch.revenue;
      if (patch.familyId !== undefined) row.family_id = patch.familyId;
      if (patch.familyRole !== undefined) row.family_role = patch.familyRole;
      if (patch.heldAway !== undefined) row.held_away = patch.heldAway;
      if (patch.heldAwayNote !== undefined) row.held_away_note = patch.heldAwayNote?.trim() || null;
      if (patch.tags !== undefined) row.tags = patch.tags;
      if (patch.mirrorTouches !== undefined) row.mirror_touches = patch.mirrorTouches;
      if (patch.nextMeetingDate !== undefined) row.next_meeting_date = patch.nextMeetingDate;
      if (patch.nextMeetingNote !== undefined) {
        row.next_meeting_note = patch.nextMeetingNote?.trim() || null;
      }

      const { error } = await db.from("clients").update(row).eq("id", clientId);
      if (error) throw new Error(`Updating client: ${error.message}`);
      return fetchSnapshot();
    },

    async deleteClient(clientId: string) {
      // contact_events, due_dates and tasks cascade-delete in the database.
      const { error } = await db.from("clients").delete().eq("id", clientId);
      if (error) throw new Error(`Deleting client: ${error.message}`);
      await pruneEmptyFamilies();
      return fetchSnapshot();
    },

    // --- Family linking ---
    async linkFamily(
      clientIds: string[],
      familyId: string | null,
      name: string | null,
      roles: Record<string, FamilyRole> = {},
    ) {
      let fid = familyId;
      if (!fid) {
        const inserted = await db
          .from("families")
          .insert({ name: name?.trim() || "New Family" })
          .select("id")
          .single();
        fid = unwrap<{ id: string }>(inserted, "Creating family").id;
      }
      for (const id of clientIds) {
        const row: Record<string, unknown> = { family_id: fid };
        if (roles[id]) row.family_role = roles[id];
        const { error } = await db.from("clients").update(row).eq("id", id);
        if (error) throw new Error(`Linking family: ${error.message}`);
      }
      // Default a role for any member that still has none.
      await db.from("clients").update({ family_role: "other" }).eq("family_id", fid).is("family_role", null);
      await pruneEmptyFamilies();
      return fetchSnapshot();
    },

    async unlinkFromFamily(clientId: string) {
      const { error } = await db
        .from("clients")
        .update({ family_id: null, family_role: null })
        .eq("id", clientId);
      if (error) throw new Error(`Unlinking family: ${error.message}`);
      await pruneEmptyFamilies();
      return fetchSnapshot();
    },

    async catchUpHousehold(clientId: string) {
      // Read the family and the year of touches around it, then reuse the same
      // planner the demo backend runs so both agree on what "missing" means.
      const clients = unwrap<ClientRow[]>(
        await db.from("clients").select("*").order("household_name"),
        "Loading households",
      ).map(mapClient);
      const client = clients.find((c) => c.id === clientId);
      if (!client?.familyId) return fetchSnapshot();

      const familyIds = clients.filter((c) => c.familyId === client.familyId).map((c) => c.id);
      const events = unwrap<ContactEventRow[]>(
        await db.from("contact_events").select("*").in("client_id", familyIds).limit(5000),
        "Loading contact history",
      ).map(mapEvent);

      const plan = planHouseholdCatchUp(clients, events, client, todayISO());
      if (plan.length === 0) return fetchSnapshot();

      const rows: Array<Record<string, unknown>> = [];
      const stamps: Array<{ id: string; group_id: string }> = [];
      for (const { source, missing } of plan) {
        // The original joins the group it starts, so the report counts the
        // conversation once rather than once per household.
        const groupId = source.groupId ?? uid();
        if (!source.groupId) stamps.push({ id: source.id, group_id: groupId });
        for (const member of missing) {
          rows.push({
            client_id: member.id,
            advisor: source.advisor,
            type: source.type,
            event_date: source.eventDate,
            duration_minutes: source.durationMinutes,
            notes: source.notes,
            group_id: groupId,
          });
        }
      }

      const { data, error } = await db.from("contact_events").insert(rows).select("id");
      if (error) throw new Error(`Catching the family up: ${friendlyWriteError(error.message)}`);
      if ((data?.length ?? 0) < rows.length) {
        throw new Error("Part of that family is in another advisor's book — nothing was copied.");
      }
      for (const stamp of stamps) {
        await db.from("contact_events").update({ group_id: stamp.group_id }).eq("id", stamp.id);
      }
      return fetchSnapshot();
    },

    async renameFamily(familyId: string, name: string) {
      const { error } = await db.from("families").update({ name: name.trim() }).eq("id", familyId);
      if (error) throw new Error(`Renaming family: ${error.message}`);
      return fetchSnapshot();
    },

    async autoLinkBySurname() {
      const res = await db
        .from("clients")
        .select("id, household_name, family_id, assigned_advisor, active");
      const rows = unwrap<
        Array<{
          id: string;
          household_name: string;
          family_id: string | null;
          assigned_advisor: string;
          active: boolean;
        }>
      >(res, "Loading clients");
      // Key on advisor+surname so different books never merge, and skip
      // already-familied or deactivated households.
      const groups = new Map<string, { surname: string; ids: string[] }>();
      for (const r of rows) {
        if (r.family_id) continue;
        if (r.active === false) continue;
        const sn = surnameOf(r.household_name);
        if (!sn) continue;
        const key = `${r.assigned_advisor}|${sn}`;
        const g = groups.get(key);
        if (g) g.ids.push(r.id);
        else groups.set(key, { surname: sn, ids: [r.id] });
      }
      for (const { surname, ids } of groups.values()) {
        if (ids.length < 2) continue;
        const display = surname.charAt(0).toUpperCase() + surname.slice(1);
        const inserted = await db.from("families").insert({ name: `${display} Family` }).select("id").single();
        const fid = unwrap<{ id: string }>(inserted, "Creating family").id;
        await db.from("clients").update({ family_id: fid, family_role: "head" }).eq("id", ids[0]);
        for (const id of ids.slice(1)) {
          await db.from("clients").update({ family_id: fid, family_role: "other" }).eq("id", id);
        }
      }
      return fetchSnapshot();
    },

    async updateServiceModel(model: ServiceModel) {
      // The service_models trigger recomputes every due date and task.
      const patch: Partial<ServiceModelRow> = {
        meeting_interval_days: model.meetingIntervalDays,
        call_interval_days: model.callIntervalDays,
        min_revenue: model.minRevenue,
        description: model.description?.trim() || null,
      };
      // Only send the column when the app knows it exists: writing it to a
      // database that hasn't run 0013 would fail the whole save.
      if (model.meetingsCoverCalls !== undefined) patch.meetings_cover_calls = model.meetingsCoverCalls;
      const { error } = await db.from("service_models").update(patch).eq("tier", model.tier);
      if (error) throw new Error(`Updating service model: ${error.message}`);
      return fetchSnapshot();
    },

    async addClientTag(input: AddClientTagInput) {
      const label = input.label.trim();
      if (!label) throw new Error("Give the tag a name.");
      const id = slugifyTag(label);
      if (!id) throw new Error("That name has no letters or numbers in it.");
      const existing = await db.from("client_tags").select("id,label").eq("id", id).maybeSingle();
      if (existing.data) throw new Error(`There's already a tag called "${label}".`);
      const top = await db
        .from("client_tags")
        .select("sort_order")
        .order("sort_order", { ascending: false })
        .limit(1)
        .maybeSingle();
      const { error } = await db.from("client_tags").insert({
        id,
        label,
        keywords: normaliseKeywords(input.keywords),
        sort_order: ((top.data as { sort_order: number } | null)?.sort_order ?? -1) + 1,
      });
      if (error) throw new Error(`Adding the tag: ${error.message}`);
      return fetchSnapshot();
    },

    async updateClientTag(id: string, patch: UpdateClientTagInput) {
      const row: Record<string, unknown> = {};
      if (patch.label !== undefined) {
        const label = patch.label.trim();
        if (!label) throw new Error("Give the tag a name.");
        // Renaming never re-slugs: the id is what households already store.
        row.label = label;
      }
      if (patch.keywords !== undefined) row.keywords = normaliseKeywords(patch.keywords);
      if (patch.sortOrder !== undefined) row.sort_order = patch.sortOrder;
      if (Object.keys(row).length > 0) {
        const { error } = await db.from("client_tags").update(row).eq("id", id);
        if (error) throw new Error(`Saving the tag: ${error.message}`);
      }
      return fetchSnapshot();
    },

    async deleteClientTag(id: string) {
      // Strip it from households FIRST. If the delete failed afterwards the tag
      // would simply still be there to try again; the other order could leave
      // households carrying an id with no definition.
      const holders = unwrap<Array<{ id: string; tags: string[] | null }>>(
        await db.from("clients").select("id,tags").contains("tags", [id]),
        "Finding households with that tag",
      );
      for (const c of holders) {
        const next = (c.tags ?? []).filter((t) => t !== id);
        const { error } = await db.from("clients").update({ tags: next }).eq("id", c.id);
        if (error) throw new Error(`Removing the tag from a household: ${error.message}`);
      }
      const { error } = await db.from("client_tags").delete().eq("id", id);
      if (error) throw new Error(`Deleting the tag: ${error.message}`);
      return fetchSnapshot();
    },

    async bulkSetTiers(assignments: Array<{ clientId: string; tier: Tier }>) {
      // One update per client; the tier-change trigger reflows its due dates.
      for (const { clientId, tier } of assignments) {
        const { error } = await db.from("clients").update({ tier }).eq("id", clientId);
        if (error) throw new Error(`Re-tiering: ${error.message}`);
      }
      return fetchSnapshot();
    },

    // --- Prospects ---
    async addProspect(input: AddProspectInput) {
      const { error } = await db.from("prospects").insert({
        name: input.name.trim(),
        assigned_advisor: input.assignedAdvisor,
        phone: input.phone?.trim() || null,
        status: input.status,
        notes: input.notes?.trim() || null,
        next_follow_up: input.nextFollowUp || null,
      });
      if (error) throw new Error(`Adding prospect: ${error.message}`);
      return fetchSnapshot();
    },

    async updateProspect(prospectId: string, patch: UpdateProspectInput) {
      const row: Record<string, unknown> = {};
      if (patch.name !== undefined) row.name = patch.name.trim();
      if (patch.assignedAdvisor !== undefined) row.assigned_advisor = patch.assignedAdvisor;
      if (patch.phone !== undefined) row.phone = patch.phone?.trim() || null;
      if (patch.status !== undefined) row.status = patch.status;
      if (patch.notes !== undefined) row.notes = patch.notes?.trim() || null;
      if (patch.nextFollowUp !== undefined) row.next_follow_up = patch.nextFollowUp || null;

      const { error } = await db.from("prospects").update(row).eq("id", prospectId);
      if (error) throw new Error(`Updating prospect: ${error.message}`);
      return fetchSnapshot();
    },

    async deleteProspect(prospectId: string) {
      const { error } = await db.from("prospects").delete().eq("id", prospectId);
      if (error) throw new Error(`Deleting prospect: ${error.message}`);
      return fetchSnapshot();
    },

    async logProspectContact(input: LogProspectInput) {
      const { error } = await db.from("prospect_events").insert({
        prospect_id: input.prospectId,
        advisor: input.advisor,
        type: input.type,
        event_date: input.eventDate,
        notes: input.notes?.trim() || null,
      });
      if (error) throw new Error(`Logging prospect contact: ${error.message}`);

      const row: Record<string, unknown> = {};
      if (input.nextFollowUp !== undefined) row.next_follow_up = input.nextFollowUp || null;
      if (Object.keys(row).length > 0) {
        await db.from("prospects").update(row).eq("id", input.prospectId);
      }
      return fetchSnapshot();
    },

    async deleteProspectEvent(eventId: string) {
      const { error } = await db.from("prospect_events").delete().eq("id", eventId);
      if (error) throw new Error(`Deleting prospect contact: ${error.message}`);
      return fetchSnapshot();
    },

    async rebuildQueue() {
      const { error } = await db.rpc("rebuild_tasks");
      if (error) throw new Error(`Rebuilding queue: ${error.message}`);
      return fetchSnapshot();
    },

    async adminResetPassword(targetUserId: string) {
      // The function (admin-reset-password) holds the admin key and re-checks
      // that the caller is an admin; we just pass our session along.
      const { data, error } = await db.functions.invoke("admin-reset-password", {
        body: { targetUserId },
      });
      if (error) {
        // Edge errors arrive as a generic message; surface the function's JSON
        // reason when we can read it.
        const reason = await readFunctionError(error);
        throw new Error(reason ?? "Couldn't reset that password.");
      }
      if (!data?.tempPassword) throw new Error(data?.error ?? "Couldn't reset that password.");
      return { tempPassword: data.tempPassword as string, name: (data.name as string) ?? "" };
    },
  };
}

async function readFunctionError(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: Response })?.context;
  if (ctx && typeof ctx.json === "function") {
    try {
      const body = await ctx.json();
      if (body?.error) return String(body.error);
    } catch {
      /* fall through to the generic message */
    }
  }
  return error instanceof Error ? error.message : null;
}
