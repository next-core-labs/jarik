// Creates (or repairs) the four demo accounts Apple's reviewer signs in with. Safe to re-run: it
// brings back an account the reviewer deleted and adds only the demo rows that are missing.
//
//   SUPABASE_SERVICE_ROLE_KEY=… node scripts/review-accounts.mjs
//
// office + owner + tenant share one invented office that is never public (listed_publicly = false);
// "delete" is an empty tenant account for trying account deletion. Passwords are generated once and
// kept in .env.review.local (git-ignored).
import { randomInt } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { ROOT, SUPABASE_URL, anonClient, readEnvFile } from "./qa/lib.mjs";

const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
const admin = createClient(SUPABASE_URL, KEY, { auth: { persistSession: false } });

const FILE = resolve(ROOT, ".env.review.local");
const PHONE = "0500000000";
const OFFICE = "مكتب الريادة للعقارات (تجريبي)";
const PEOPLE = {
  office: { full_name: "سارة العتيبي", account_type: "office" },
  owner: { full_name: "خالد المطيري", account_type: "owner" },
  tenant: { full_name: "أحمد الشهري", account_type: "tenant" },
  delete: { full_name: "حساب لتجربة الحذف", account_type: "tenant" },
};
const ROLES = Object.keys(PEOPLE);

const must = ({ data, error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};
const day = (months, days = 0) => {
  const d = new Date();
  d.setMonth(d.getMonth() + months);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};
const password = () => {
  const pick = (chars, n) =>
    Array.from({ length: n }, () => chars[randomInt(chars.length)]).join("");
  return `Jarak-${pick("abcdefghjkmnpqrstuvwxyz", 5)}-${pick("23456789", 4)}`;
};

// 1. Accounts, already confirmed: the reviewer has no mailbox to read a code from.
const saved = readEnvFile(FILE);
const creds = Object.fromEntries(
  ROLES.map((r) => [
    r,
    {
      email: `review-${r}@jarak-ksa.com`,
      password: saved[`REVIEW_${r.toUpperCase()}_PASSWORD`] ?? password(),
    },
  ]),
);
writeFileSync(
  FILE,
  ROLES.map((r) => `REVIEW_${r.toUpperCase()}_PASSWORD=${creds[r].password}\n`).join(""),
  { mode: 0o600 },
);
const { users } = must(await admin.auth.admin.listUsers({ perPage: 1000 }), "list users");
const ids = {};
for (const r of ROLES) {
  const found = users.find((u) => u.email === creds[r].email);
  const { user } = must(
    found
      ? await admin.auth.admin.updateUserById(found.id, { password: creds[r].password })
      : await admin.auth.admin.createUser({
          ...creds[r],
          email_confirm: true,
          user_metadata: { ...PEOPLE[r], phone: PHONE },
        }),
    `account ${r}`,
  );
  ids[r] = user.id;
}
const signIn = async (r) => {
  const client = anonClient();
  must(await client.auth.signInWithPassword(creds[r]), `sign in ${r}`);
  return client;
};

// 2. The office, then owner and tenant as its clients, through the app's own functions.
const office = await signIn("office");
const membership = async (user) =>
  must(
    await admin.from("org_members").select("org_id").eq("user_id", user).maybeSingle(),
    "member",
  );
const org =
  (await membership(ids.office))?.org_id ??
  must(
    await office.rpc("register_office", {
      _name: OFFICE,
      _city: "الرياض",
      _district: "الملقا",
      _fal: "1200000000",
      _phone: PHONE,
    }),
    "register office",
  );
must(
  await admin
    .from("org_settings")
    .update({ listed_publicly: false, verified: true, office_code: "REVIEW" })
    .eq("id", org),
  "office settings",
);
for (const r of ["owner", "tenant"]) {
  const linked = must(
    await admin.from("org_clients").select("org_id").eq("user_id", ids[r]).eq("org_id", org),
    "client",
  );
  if (linked.length) continue;
  must(await office.rpc("office_link_client", { _email: creds[r].email, _kind: r }), `invite ${r}`);
  const client = await signIn(r);
  for (const i of must(await client.rpc("my_invitations"), "invitations") ?? [])
    must(await client.rpc("accept_invitation", { _id: i.id }), `accept ${r}`);
}

// 3. Invented portfolio. `match` identifies a row, so a second run finds it instead of adding one.
const one = async (table, match, rest = {}) => {
  const found = must(await admin.from(table).select("id").match(match).limit(1), `find ${table}`);
  if (found[0]) return found[0].id;
  return must(
    await admin
      .from(table)
      .insert({ ...match, ...rest })
      .select("id")
      .single(),
    `insert ${table}`,
  ).id;
};
const building = await one(
  "properties",
  { org_id: org, name: "عمارة الياسمين" },
  {
    owner_id: ids.owner,
    owner_name: PEOPLE.owner.full_name,
    city: "الرياض",
    district: "الياسمين",
    address: "عنوان تجريبي، حي الياسمين",
    property_type: "سكني",
    building_type: "عمارة سكنية",
    structure: "building",
    lat: 24.82,
    lng: 46.64,
  },
);
const flat = (unit_number, rent, rooms, area, extra = {}) =>
  one(
    "units",
    { property_id: building, unit_number },
    {
      owner_id: ids.owner,
      unit_type: "شقة",
      annual_rent: rent,
      rooms,
      halls: 1,
      bathrooms: 2,
      area,
      district: "الياسمين",
      amenities: ["مصعد", "موقف سيارات"],
      ...extra,
    },
  );
const u101 = await flat("101", 48000, 3, 130);
const u102 = await flat("102", 42000, 2, 105);
await flat("103", 45000, 3, 120);
await flat("104", 39000, 2, 95);

const tenantRow = (name, extra = {}) =>
  one("tenants", { org_id: org, full_name: name }, { phone: PHONE, ...extra });
const ahmad = await tenantRow(PEOPLE.tenant.full_name, { email: creds.tenant.email });
// Also after the reviewer deleted this account and it was created again.
must(await admin.from("tenants").update({ user_id: ids.tenant }).eq("id", ahmad), "link tenant");
must(
  await admin.from("properties").update({ owner_id: ids.owner }).eq("id", building),
  "link owner",
);
must(
  await admin.from("units").update({ owner_id: ids.owner }).eq("property_id", building),
  "owner",
);
const fahad = await tenantRow("فهد الدوسري");

const lease = async (unit, tenant, rent, start, payments) => {
  const id = await one(
    "leases",
    { unit_id: unit, tenant_id: tenant },
    {
      start_date: day(start),
      end_date: day(start + 12, -1),
      annual_rent: rent,
      installments: 4,
      term_months: 12,
      status: "active",
      deposit: 2000,
    },
  );
  const have = must(await admin.from("payments").select("id").eq("lease_id", id), "payments");
  if (!have.length)
    must(
      await admin
        .from("payments")
        .insert(payments.map((p) => ({ lease_id: id, amount: rent / 4, ...p }))),
      "insert payments",
    );
};
const paid = (months) => ({
  due_date: day(months),
  status: "paid",
  paid_date: day(months),
  method: "transfer",
});
await lease(u101, ahmad, 48000, -5, [
  paid(-5),
  paid(-2),
  { due_date: day(1), status: "due" },
  { due_date: day(4), status: "due" },
]);
await lease(u102, fahad, 42000, -4, [
  paid(-4),
  { due_date: day(-1), status: "overdue" },
  { due_date: day(2), status: "due" },
  { due_date: day(5), status: "due" },
]);

const job = (title, rest) =>
  one("maintenance_requests", { org_id: org, title }, { unit_id: u101, tenant_id: ahmad, ...rest });
await job("تسريب ماء تحت مغسلة المطبخ", {
  status: "in_progress",
  priority: "high",
  description: "يوجد تسريب بسيط يزيد عند فتح الماء.",
  source: "tenant",
});
await job("المكيف لا يبرّد في غرفة النوم", {
  status: "new",
  priority: "medium",
  description: "المكيف يعمل لكن الهواء غير بارد.",
  source: "tenant",
});
await job("تبديل إنارة الصالة", {
  status: "done",
  priority: "low",
  description: "تم التبديل.",
  source: "tenant",
  cost: 150,
});
await one(
  "expenses",
  { org_id: org, title: "صيانة المصعد الدورية" },
  { property_id: building, amount: 600, category: "maintenance", expense_date: day(-1) },
);
await one(
  "building_announcements",
  { property_id: building, title: "صيانة المصعد يوم السبت" },
  { body: "يتوقف المصعد من 9 إلى 11 صباحًا.", created_by: ids.office },
);

for (const r of ROLES) await signIn(r);
console.log(`Ready: ${ROLES.map((r) => creds[r].email).join(", ")}\nPasswords: ${FILE}`);
