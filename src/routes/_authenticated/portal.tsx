import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Download, LayoutDashboard, Paperclip, Phone, Star } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { openStorageFile } from "@/lib/open-file";
import { PageHeader } from "@/components/app-shell";
import { DeleteAccountCard } from "@/components/delete-account-card";
import { OfficeIdentity } from "@/components/office-identity";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  arNum,
  arPct,
  sar,
  shortDate,
  paymentStatusLabel,
  maintenanceStatusLabel,
  leaseStatusLabel,
  priorityText,
  unitStatusLabel,
} from "@/lib/format";
import { effectiveStatus, toDatetimeLocalValue } from "@/lib/dates";
import { isStaffRole, roleLabel, useMyRoles, type AppRole } from "@/lib/use-role";
import { downloadElementAsPdf } from "@/lib/pdf";
import { userErrorMessage } from "@/lib/auth-errors";
import { useOrgBranding } from "@/lib/use-org-branding";
import {
  submitTransferNotice,
  rateMaintenance,
  decideMaintenanceApproval,
} from "@/lib/portal-actions.functions";
import { QuickMaintenance } from "@/components/quick-maintenance";
import { RenewalDecision } from "@/components/renewal-decision";

export const Route = createFileRoute("/_authenticated/portal")({
  staticData: { sitemap: false },
  // ?view=jobs: the technician's jobs alone — «أعمال الصيانة» in the menu of an account that is also
  // an owner/tenant, whose /portal otherwise opens on its tenant and owner sections.
  validateSearch: (s: Record<string, unknown>): { view?: "jobs" | undefined } => ({
    view: s["view"] === "jobs" ? "jobs" : undefined,
  }),
  // The page title depends on the account's roles ("أعمال الصيانة" for a technician, "صفحتي" for
  // everyone else), which the head cannot know: Portal sets it once the roles have loaded.
  head: () => ({
    meta: [
      { title: "جارك" },
      {
        name: "description",
        content: "بوابة المالك والمستأجر والفني: العقود والمدفوعات والفواتير وطلبات الصيانة.",
      },
      { property: "og:title", content: "صفحتي — جارك" },
      { property: "og:description", content: "كل ما يخصّك: عقدك، مدفوعاتك، صيانتك." },
    ],
  }),
  component: Portal,
});

type JobContact = { request_id: string; tenant_name: string | null; tenant_phone: string | null };

/** A visit time as the technician entered it (viewer's local time, like the datetime-local field). */
function visitTime(iso: string) {
  return new Date(iso).toLocaleString("ar-SA-u-ca-gregory", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Portal() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useMyRoles();
  const roles = me?.roles ?? [];
  const isTechnician = roles.includes("technician");
  const isOwner = roles.includes("owner");
  const isTenant = roles.includes("tenant");
  // A technician-only account has no leases, payments, invoices or units of its own: skip those
  // queries and cards and show just the assigned jobs.
  const { view } = Route.useSearch();
  // Jobs only: a technician-only account always, or any technician who opened «أعمال الصيانة».
  const technicianOnly = isTechnician && ((!isOwner && !isTenant) || view === "jobs");
  const jobsView = isTechnician && view === "jobs" && (isOwner || isTenant);
  // The route head can't know the roles; a technician's tab should match their nav label.
  useEffect(() => {
    if (me) document.title = technicianOnly ? "أعمال الصيانة — جارك" : "صفحتي — جارك";
  }, [me, technicianOnly]);
  // Office staff reach /portal from the nav too. Staff RLS returns the whole office, so nothing
  // here may rely on RLS for "mine": an account with no owner/tenant/technician role gets a plain
  // staff view, and every query below is scoped to the signed-in user.
  const hasPortalRole = isOwner || isTenant || isTechnician;
  // Bumped after a failed visit-time, cost or note save so the uncontrolled fields re-mount with the
  // saved value.
  const [jobResetNonce, setJobResetNonce] = useState(0);
  // Inline error of a job's cost field, keyed by request id.
  const [costErrors, setCostErrors] = useState<Record<string, string | null>>({});

  // A single-role owner or tenant gets a dashboard built around that one role instead of this
  // combined page; anyone with more than one role (or a technician) keeps the combined view,
  // since a dedicated dashboard could only show part of what they need.
  useEffect(() => {
    if (!me) return;
    if (isOwner && !isTenant && !isTechnician) {
      navigate({ to: "/owner-dashboard", replace: true });
    } else if (isTenant && !isOwner && !isTechnician) {
      navigate({ to: "/tenant-dashboard", replace: true });
    }
  }, [me, isOwner, isTenant, isTechnician, navigate]);

  const { org: orgQuery, logoDataUrl } = useOrgBranding();
  const statementRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);

  const downloadStatement = async () => {
    if (!statementRef.current) return;
    setDownloading(true);
    try {
      await downloadElementAsPdf(statementRef.current, "كشف-حساب-المالك.pdf");
      toast.success("نزل كشف الحساب PDF");
    } catch (e) {
      console.error("Owner statement PDF failed", e);
      toast.error("تعذّر إنشاء الملف");
    } finally {
      setDownloading(false);
    }
  };

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [ratingNotes, setRatingNotes] = useState<Record<string, string>>({});
  const receiptRef = useRef<HTMLDivElement>(null);
  const [receipt, setReceipt] = useState<{
    id: string;
    amount: number;
    due_date: string;
    paid_date: string | null;
    unit: string;
    property: string;
  } | null>(null);

  const notifyTransfer = useMutation({
    mutationFn: async (payload: { paymentId: string; reference: string }) =>
      submitTransferNotice({ data: payload }),
    onSuccess: () => {
      toast.success("أبلغنا المكتب بالتحويل — سيُراجع ويُسجّل السداد");
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
    onError: () => toast.error("تعذّر إرسال الإبلاغ"),
  });

  const rate = useMutation({
    mutationFn: async (payload: { requestId: string; rating: number; note?: string }) =>
      rateMaintenance({ data: payload }),
    onSuccess: () => {
      toast.success("شكرًا — وصل تقييمك للمكتب");
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
    onError: () => toast.error("تعذّر إرسال التقييم"),
  });

  const decide = useMutation({
    mutationFn: async (payload: { requestId: string; approved: boolean }) =>
      decideMaintenanceApproval({ data: payload }),
    onSuccess: () => {
      toast.success("سُجّل قرارك ووصل للمكتب");
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
    onError: () => toast.error("تعذّر تسجيل القرار"),
  });

  const downloadReceipt = async (p: {
    id: string;
    amount: number;
    due_date: string;
    paid_date: string | null;
    unit: string;
    property: string;
  }) => {
    // Mount the hidden receipt node synchronously so it's in the DOM before the capture starts.
    flushSync(() => setReceipt(p));
    if (!receiptRef.current) return;
    try {
      await downloadElementAsPdf(receiptRef.current, `إيصال-${p.due_date}.pdf`);
      toast.success("نزل الإيصال PDF");
    } catch (e) {
      console.error("Receipt PDF failed", e);
      toast.error("تعذّر إنشاء الإيصال");
    }
  };

  const { data, isLoading } = useQuery({
    queryKey: ["portal", me?.userId ?? null, roles.join(",")],
    enabled: !!me?.userId && hasPortalRole,
    queryFn: async () => {
      const uid = me!.userId!;
      const skip = { data: null } as const;

      // As a tenant: only the tenant records linked to this account, and the leases, payments and
      // invoices hanging off them.
      const tenantRows = isTenant
        ? await supabase.from("tenants").select("id, full_name, phone").eq("user_id", uid)
        : skip;
      const tenantIds = (tenantRows.data ?? []).map((t) => t.id);
      const leases = tenantIds.length
        ? await supabase
            .from("leases")
            .select(
              "id, tenant_id, start_date, end_date, annual_rent, installments, ejar_contract_no, ejar_status, status, units(id, unit_number, properties(name))",
            )
            .in("tenant_id", tenantIds)
            .order("end_date", { ascending: false })
        : skip;
      const leaseIds = (leases.data ?? []).map((l) => l.id);

      const [payments, invoices, maintenance, properties, units, market, roi] = await Promise.all([
        leaseIds.length
          ? supabase
              .from("payments")
              .select(
                "id, amount, due_date, paid_date, status, transfer_reference, method, leases(units(unit_number, properties(name)))",
              )
              .in("lease_id", leaseIds)
              .order("due_date")
          : skip,
        leaseIds.length
          ? supabase
              .from("invoices")
              .select("id, invoice_number, issue_date, total, zatca_status")
              .in("lease_id", leaseIds)
              .order("issue_date", { ascending: false })
          : skip,
        supabase
          .from("maintenance_requests")
          .select(
            "id, title, description, priority, status, cost, technician_note, created_at, approval_status, rating, technician_id, tenant_id, unit_id, scheduled_at, photo_path, audio_path, units(unit_number, owner_id, properties(name, owner_id))",
          )
          .order("created_at", { ascending: false }),
        isOwner
          ? supabase
              .from("properties")
              .select("id, name, city, owner_id, units(id, status, annual_rent)")
              .eq("owner_id", uid)
              .order("created_at")
          : skip,
        isOwner
          ? supabase
              .from("units")
              .select(
                "id, unit_number, unit_type, status, annual_rent, owner_id, properties(name, city, owner_id)",
              )
              .order("unit_number")
          : skip,
        isOwner ? supabase.rpc("market_stats") : skip,
        // Same owner-scoped returns as the owner dashboard: only units this account owns (never a
        // building it merely rents in), over the last 12 months, against the contracted rent.
        isOwner ? supabase.rpc("owner_property_returns") : skip,
      ]);

      // As an owner: the units this account owns (same rule as private.unit_owner(): the unit's own
      // owner, else the property's), and the rent still due on them.
      const ownedUnits = (units.data ?? []).filter(
        (u) => (u.owner_id ?? u.properties?.owner_id) === uid,
      );
      const ownedUnitIds = ownedUnits.map((u) => u.id);
      const leasedUnitIds = (leases.data ?? []).flatMap((l) => (l.units?.id ? [l.units.id] : []));
      const myUnitIds = [...new Set([...ownedUnitIds, ...leasedUnitIds])];
      const [ownerDue, events] = await Promise.all([
        ownedUnitIds.length
          ? supabase
              .from("payments")
              .select("amount, status, leases!inner(unit_id)")
              .in("leases.unit_id", ownedUnitIds)
              .neq("status", "paid")
          : skip,
        myUnitIds.length
          ? supabase
              .from("unit_events")
              .select("id, title, body, kind, created_at, units(unit_number, properties(name))")
              .in("unit_id", myUnitIds)
              .order("created_at", { ascending: false })
              .limit(40)
          : skip,
      ]);

      // Tenant name + phone for the technician's open jobs (the tenants table itself stays
      // closed to technicians). If the call fails, the card simply shows no contact row.
      let contacts: JobContact[] = [];
      if (isTechnician) {
        try {
          const res = await supabase.rpc("technician_job_contacts");
          if (!res.error) contacts = res.data ?? [];
        } catch {
          // No contact row on the card; the rest of the job still renders.
        }
      }

      const allRequests = maintenance.data ?? [];
      const isClosed = (status: string) => status === "done" || status === "cancelled";
      return {
        tenant: tenantRows.data?.[0] ?? null,
        leases: leases.data ?? [],
        payments: payments.data ?? [],
        invoices: invoices.data ?? [],
        // Jobs assigned to me, open ones first (newest first within each group).
        myJobs: allRequests
          .filter((m) => m.technician_id === uid)
          .sort((a, b) => Number(isClosed(a.status)) - Number(isClosed(b.status))),
        // Requests I opened as a tenant.
        myRequests: allRequests.filter((m) => m.tenant_id && tenantIds.includes(m.tenant_id)),
        // Requests on units I own that wait for my approval.
        ownerPending: allRequests.filter(
          (m) =>
            m.approval_status === "pending" &&
            (m.units?.owner_id ?? m.units?.properties?.owner_id) === uid,
        ),
        ownerDueTotal: (ownerDue.data ?? []).reduce((sum, p) => sum + Number(p.amount), 0),
        properties: properties.data ?? [],
        units: ownedUnits,
        events: events.data ?? [],
        market: market.data ?? [],
        roi: roi.data ?? [],
        contacts,
      };
    },
  });

  const createRequest = useMutation({
    mutationFn: async () => {
      const lease = data?.leases[0];
      if (!lease) throw new Error("no lease");
      const { error } = await supabase.from("maintenance_requests").insert({
        title,
        description: description || null,
        tenant_id: lease.tenant_id,
        unit_id: lease.units?.id ?? null,
        source: "app",
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("تم إرسال طلب الصيانة");
      setTitle("");
      setDescription("");
      queryClient.invalidateQueries({ queryKey: ["portal"] });
      queryClient.invalidateQueries({ queryKey: ["maintenance"] });
    },
    onError: () => toast.error("تعذّر إرسال الطلب"),
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { error } = await supabase.from("maintenance_requests").update({ status }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("تم تحديث حالة العمل");
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
    // Shows the database's reason, e.g. a cost still waiting on the owner's approval.
    onError: (e: Error) => {
      toast.error(userErrorMessage(e, "تعذّر التحديث"));
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
  });

  // The DB lets the assigned technician change only status, scheduled_at and, while the job is open,
  // cost and technician_note (guard_maintenance_columns): those are the fields they edit here.
  const schedule = useMutation({
    mutationFn: async ({ id, at }: { id: string; at: string }) => {
      const { error } = await supabase
        .from("maintenance_requests")
        .update({ scheduled_at: at ? new Date(at).toISOString() : null })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_, { at }) => {
      toast.success(at ? "حُفظ موعد الزيارة" : "أُلغي موعد الزيارة");
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
    onError: () => {
      toast.error("تعذّر حفظ الموعد");
      setJobResetNonce((n) => n + 1);
    },
  });

  // A cost above the approval cap goes back to the owner for approval: the database decides that,
  // the same way the office screen does.
  const saveJob = useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: { cost: number } | { technician_note: string | null };
    }) => {
      const { error } = await supabase.from("maintenance_requests").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_, { patch }) => {
      toast.success(
        "cost" in patch
          ? "حُفظت التكلفة — إن تجاوزت الحد فستُرسل للمالك للموافقة"
          : "حُفظت الملاحظة",
      );
      queryClient.invalidateQueries({ queryKey: ["portal"] });
    },
    onError: (e: Error, { patch }) => {
      toast.error(
        userErrorMessage(e, "cost" in patch ? "تعذّر حفظ التكلفة" : "تعذّر حفظ الملاحظة"),
      );
      setJobResetNonce((n) => n + 1);
    },
  });

  const openMedia = (path: string) =>
    void openStorageFile("maintenance-media", path, "تعذّر فتح المرفق");

  const roleBadges = (
    <div className="mb-6 flex flex-wrap items-center gap-2">
      {roles.length === 0 ? (
        <Badge variant="outline">بدون دور — راجع مدير النظام</Badge>
      ) : (
        roles.map((r) => <Badge key={r}>{roleLabel[r as AppRole] ?? r}</Badge>)
      )}
    </div>
  );

  if (me && !hasPortalRole) {
    // Office staff (or an account with no role yet): no tenant/owner/technician sections at all.
    return (
      <>
        <PageHeader title="صفحتي" />
        <OfficeIdentity />
        {roleBadges}
        <Card className="shadow-deed">
          <CardContent className="space-y-3 py-6 text-sm text-muted-foreground">
            <p>
              هذه الصفحة للملاك والمستأجرين والفنيين: عقودهم ودفعاتهم وأعمال الصيانة المسندة لهم.
              {isStaffRole(roles) ? " أعمال المكتب كلها في لوحة التحكم." : ""}
            </p>
            {isStaffRole(roles) ? (
              <Button asChild>
                <Link to="/dashboard">
                  <LayoutDashboard className="size-4" />
                  لوحة التحكم
                </Link>
              </Button>
            ) : null}
          </CardContent>
        </Card>
        {/* Staff delete theirs from «هوية المكتب»; an account with no role has only this page. */}
        {isStaffRole(roles) ? null : (
          <div className="mt-6">
            <DeleteAccountCard kind="other" />
          </div>
        )}
      </>
    );
  }

  if (isLoading || !data || !me) {
    return (
      <>
        {/* Until the roles load the title is unknown ("أعمال الصيانة" or "صفحتي"): no guess. */}
        {me ? (
          <PageHeader title={technicianOnly ? "أعمال الصيانة" : "صفحتي"} />
        ) : (
          <Skeleton className="mb-6 h-9 w-48" />
        )}
        <Skeleton className="h-64" />
      </>
    );
  }

  const dueTotal = data.ownerDueTotal;
  const allUnits = data.properties.flatMap((p) => p.units ?? []);
  // A sold unit has left the owner's rental pool and must not dilute their occupancy rate.
  const rentableUnits = allUnits.filter((u) => u.status !== "sold");
  const occupied = rentableUnits.filter((u) => u.status === "occupied").length;
  const myJobs = data.myJobs;
  // The earliest visit time the field accepts (datetime-local is in the viewer's local time).
  const visitMin = toDatetimeLocalValue(new Date().toISOString());

  return (
    <>
      <PageHeader
        title={technicianOnly ? "أعمال الصيانة" : "صفحتي"}
        subtitle={
          technicianOnly
            ? "الأعمال المسندة لك: موعد الزيارة، التكلفة والملاحظات، مرفقات الطلب، والتواصل مع المستأجر."
            : "كل ما يخصّك في مكان واحد — والنظام يلاحق المهام والاستحقاقات نيابةً عنك."
        }
        action={
          isOwner && !jobsView && data.units.length > 0 ? (
            <Button variant="outline" disabled={downloading} onClick={downloadStatement}>
              <Download className="size-4" />
              {downloading ? "جارٍ إنشاء الملف…" : "كشف حسابي PDF"}
            </Button>
          ) : undefined
        }
      />

      <OfficeIdentity />

      {roles.includes("tenant") && !jobsView ? (
        <>
          <RenewalDecision />
          <QuickMaintenance />
        </>
      ) : null}

      {jobsView ? null : roleBadges}

      {isTechnician ? (
        <Card className="mb-6 shadow-deed">
          <CardHeader>
            <CardTitle className="text-base">أعمال الصيانة المسندة لي</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {myJobs.map((m) => {
              const where = [
                m.units?.properties?.name,
                m.units?.unit_number ? `وحدة ${m.units.unit_number}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              const contact = data.contacts.find((c) => c.request_id === m.id);
              const tenantPhone = contact?.tenant_phone?.trim() || null;
              return (
                <div key={m.id} className="rounded-md border border-border bg-background p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{m.title}</p>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">{priorityText(m.priority)}</Badge>
                      <Badge variant="outline">
                        {maintenanceStatusLabel[m.status] ?? m.status}
                      </Badge>
                    </div>
                  </div>
                  {m.description ? (
                    <p className="mt-2 text-sm text-muted-foreground">{m.description}</p>
                  ) : null}
                  <p className="mt-2 text-xs text-muted-foreground">
                    {where ? `${where} · ` : ""}طُلب {shortDate(m.created_at)}
                  </p>
                  {contact?.tenant_name ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      المستأجر: {contact.tenant_name}
                    </p>
                  ) : null}

                  {m.status !== "done" && m.status !== "cancelled" ? (
                    <div className="mt-3 max-w-xs space-y-1">
                      <label htmlFor={`visit-${m.id}`} className="text-xs text-muted-foreground">
                        موعد الزيارة
                      </label>
                      <input
                        id={`visit-${m.id}`}
                        // Uncontrolled: re-mount when the saved time changes so the field shows
                        // the server value.
                        key={`${m.id}-${m.scheduled_at ?? ""}-${jobResetNonce}`}
                        type="datetime-local"
                        min={visitMin}
                        disabled={schedule.isPending}
                        className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                        defaultValue={toDatetimeLocalValue(m.scheduled_at)}
                        onBlur={(e) => {
                          const v = e.target.value;
                          const saved = toDatetimeLocalValue(m.scheduled_at);
                          if (v === saved) return;
                          // A minute's grace so "now" picked a moment ago still counts.
                          if (v && new Date(v).getTime() < Date.now() - 60_000) {
                            toast.error("موعد الزيارة لا يمكن أن يكون في الماضي");
                            e.target.value = saved;
                            return;
                          }
                          schedule.mutate({ id: m.id, at: v });
                        }}
                      />
                    </div>
                  ) : m.scheduled_at ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      موعد الزيارة: {visitTime(m.scheduled_at)}
                    </p>
                  ) : null}

                  {m.status !== "done" && m.status !== "cancelled" ? (
                    <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
                      <div className="space-y-1">
                        <label htmlFor={`cost-${m.id}`} className="text-xs text-muted-foreground">
                          التكلفة (ر.س)
                        </label>
                        <input
                          id={`cost-${m.id}`}
                          key={`${m.id}-${m.cost}-${jobResetNonce}`}
                          type="number"
                          min={0}
                          inputMode="decimal"
                          dir="ltr"
                          aria-invalid={Boolean(costErrors[m.id])}
                          aria-describedby={costErrors[m.id] ? `cost-error-${m.id}` : undefined}
                          className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                          defaultValue={Number(m.cost) || ""}
                          onBlur={(e) => {
                            const v = Number(e.target.value || 0);
                            // A number input reports text it can't parse as "" (badInput).
                            if (e.target.validity.badInput || !Number.isFinite(v) || v < 0) {
                              setCostErrors((c) => ({
                                ...c,
                                [m.id]: `التكلفة رقم بالريال، ${arNum(0)} أو أكثر`,
                              }));
                              return;
                            }
                            setCostErrors((c) => ({ ...c, [m.id]: null }));
                            if (v !== Number(m.cost)) {
                              saveJob.mutate({ id: m.id, patch: { cost: v } });
                            }
                          }}
                        />
                        {costErrors[m.id] ? (
                          <p id={`cost-error-${m.id}`} className="text-xs text-destructive">
                            {costErrors[m.id]}
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-1">
                        <label htmlFor={`note-${m.id}`} className="text-xs text-muted-foreground">
                          ملاحظة الفني
                        </label>
                        <Textarea
                          id={`note-${m.id}`}
                          key={`${m.id}-${m.technician_note ?? ""}-${jobResetNonce}`}
                          rows={2}
                          maxLength={1000}
                          placeholder="ما الذي أُنجز، القطع المستبدلة…"
                          defaultValue={m.technician_note ?? ""}
                          onBlur={(e) => {
                            const v = e.target.value.trim() || null;
                            if (v !== (m.technician_note ?? null)) {
                              saveJob.mutate({ id: m.id, patch: { technician_note: v } });
                            }
                          }}
                        />
                      </div>
                    </div>
                  ) : Number(m.cost) > 0 || m.technician_note ? (
                    <div className="mt-1 space-y-1 text-xs text-muted-foreground">
                      {Number(m.cost) > 0 ? <p>التكلفة: {sar(m.cost)}</p> : null}
                      {m.technician_note ? <p>ملاحظتك: {m.technician_note}</p> : null}
                    </div>
                  ) : null}

                  {tenantPhone || m.photo_path || m.audio_path ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {tenantPhone ? (
                        <Button size="sm" variant="outline" asChild>
                          <a href={`tel:${tenantPhone.replace(/[^\d+]/g, "")}`}>
                            <Phone className="size-4" />
                            اتصال بالمستأجر
                          </a>
                        </Button>
                      ) : null}
                      {m.photo_path ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openMedia(m.photo_path!)}
                        >
                          <Paperclip className="size-4" />
                          صورة الطلب
                        </Button>
                      ) : null}
                      {m.audio_path ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openMedia(m.audio_path!)}
                        >
                          <Paperclip className="size-4" />
                          الوصف الصوتي
                        </Button>
                      ) : null}
                    </div>
                  ) : null}

                  {m.status !== "done" &&
                  m.status !== "cancelled" &&
                  (m.approval_status === "pending" || m.approval_status === "rejected") ? (
                    // Same rule as the database: no starting or finishing until the owner approves.
                    <p className="mt-3 text-xs text-muted-foreground">
                      {m.approval_status === "pending"
                        ? "بانتظار موافقة المالك على التكلفة — لا يبدأ العمل ولا يُنجز قبل موافقته."
                        : "رفض المالك هذه التكلفة — راجع المكتب قبل متابعة العمل."}
                    </p>
                  ) : m.status !== "done" && m.status !== "cancelled" ? (
                    <div className="mt-3 flex gap-2">
                      {m.status === "new" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={setStatus.isPending}
                          onClick={() => setStatus.mutate({ id: m.id, status: "in_progress" })}
                        >
                          بدء العمل
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        disabled={setStatus.isPending}
                        onClick={() => {
                          if (
                            window.confirm(
                              `تأكيد إنجاز "${m.title}"؟ سيُغلق الطلب ولا يمكنك التراجع من هنا.`,
                            )
                          ) {
                            setStatus.mutate({ id: m.id, status: "done" });
                          }
                        }}
                      >
                        {setStatus.isPending ? "جارٍ الحفظ…" : "إنجاز"}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
            {myJobs.length === 0 ? (
              <p className="text-sm text-muted-foreground">لا توجد أعمال مسندة لك حاليًا.</p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {jobsView ? null : (
        <>
          {isOwner ? (
            <div className="mb-6 grid gap-4 sm:grid-cols-3">
              <Card className="shadow-deed">
                <CardHeader>
                  <CardTitle className="text-sm text-muted-foreground">عقاراتي</CardTitle>
                </CardHeader>
                <CardContent className="font-display text-2xl font-bold">
                  {data.properties.length}
                </CardContent>
              </Card>
              <Card className="shadow-deed">
                <CardHeader>
                  <CardTitle className="text-sm text-muted-foreground">نسبة الإشغال</CardTitle>
                </CardHeader>
                <CardContent className="font-display text-2xl font-bold">
                  {rentableUnits.length ? Math.round((occupied / rentableUnits.length) * 100) : 0}%
                </CardContent>
              </Card>
              <Card className="shadow-deed">
                <CardHeader>
                  <CardTitle className="text-sm text-muted-foreground">
                    مستحقات غير محصّلة
                  </CardTitle>
                </CardHeader>
                <CardContent className="font-display text-2xl font-bold">
                  {sar(dueTotal)}
                </CardContent>
              </Card>
            </div>
          ) : null}

          {isOwner && data.market.length > 0 ? (
            <Card className="mb-6 shadow-deed">
              <CardHeader>
                <CardTitle className="text-base">تقرير سوق الأحياء</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {data.market.map(
                  (m: {
                    district: string | null;
                    units_count: number;
                    avg_rent: number;
                    occupancy_pct: number;
                  }) => (
                    <div
                      key={m.district ?? "—"}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-4 py-3 text-sm"
                    >
                      <p className="font-medium">{m.district ?? "بدون حي محدد"}</p>
                      <p className="text-muted-foreground">
                        متوسط الإيجار السنوي{" "}
                        <span className="font-bold text-foreground">{sar(m.avg_rent)}</span>
                        {" · "}الإشغال{" "}
                        <span className="font-bold text-foreground">
                          {Math.round(m.occupancy_pct)}%
                        </span>
                        {" · "}
                        {m.units_count} وحدة
                      </p>
                    </div>
                  ),
                )}
                <p className="text-xs text-muted-foreground">
                  أرقام مجمعة من الوحدات المسجلة في المنصة — تساعدك تسعّر وحدتك بسعر عادل للسوق.
                </p>
              </CardContent>
            </Card>
          ) : null}

          {isOwner && data.roi.length > 0 ? (
            <Card className="mb-6 shadow-deed">
              <CardHeader>
                <CardTitle className="text-base">مقارنة عائد عقاراتي</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {data.roi.map((r) => (
                  <div
                    key={r.property_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-4 py-3 text-sm"
                  >
                    <p className="font-medium">
                      {r.property_name} · {r.units_count} وحدة
                    </p>
                    <p className="text-muted-foreground">
                      محصّل{" "}
                      <span className="font-bold text-foreground">{sar(r.collected_12m)}</span>
                      {" · "}مصروفات{" "}
                      <span className="font-bold text-foreground">{sar(r.expenses_12m)}</span>
                      {" · "}الصافي{" "}
                      <span className="font-bold text-foreground">{sar(r.net_12m)}</span>
                      {" · "}العائد{" "}
                      <span className="font-bold text-foreground">{arPct(Number(r.net_pct))}</span>
                    </p>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">
                  آخر ١٢ شهرًا. العائد = الصافي مقسومًا على الإيجار السنوي في العقود السارية —
                  الوحدات الشاغرة لا تدخل فيه.
                </p>
              </CardContent>
            </Card>
          ) : null}

          {isOwner && data.ownerPending.length > 0 ? (
            <Card className="mb-6 border-brass/50 shadow-deed">
              <CardHeader>
                <CardTitle className="text-base">صيانة تنتظر موافقتك</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.ownerPending.map((m) => (
                  <div key={m.id} className="rounded-md border border-border bg-background p-4">
                    <p className="font-medium">{m.title}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {m.units?.properties?.name ?? ""} · وحدة {m.units?.unit_number ?? "—"} ·
                      التكلفة <span className="font-bold text-foreground">{sar(m.cost)}</span>
                    </p>
                    <div className="mt-3 flex gap-2">
                      <Button
                        size="sm"
                        disabled={decide.isPending}
                        onClick={() => decide.mutate({ requestId: m.id, approved: true })}
                      >
                        موافقة
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={decide.isPending}
                        onClick={() => decide.mutate({ requestId: m.id, approved: false })}
                      >
                        رفض
                      </Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          {data.units.length > 0 ? (
            <Card className="mb-6 shadow-deed">
              <CardHeader>
                <CardTitle className="text-base">وحداتي</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.units.map((u) => (
                  <div key={u.id} className="rounded-md border border-border bg-background p-4">
                    <div className="flex items-center justify-between">
                      <p className="font-medium">
                        وحدة {u.unit_number} · {u.unit_type}
                      </p>
                      {/* "default" (red) is reserved for the vacant/available mark — occupied and sold
                      units are neither the price, the primary action, nor "available". */}
                      <Badge
                        variant={
                          u.status === "vacant"
                            ? "default"
                            : u.status === "sold"
                              ? "outline"
                              : "secondary"
                        }
                      >
                        {unitStatusLabel[u.status] ?? u.status}
                      </Badge>
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {u.properties?.name} {u.properties?.city ? `· ${u.properties.city}` : ""}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {sar(u.annual_rent)} سنويًا
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          {isOwner || isTenant ? (
            <Card className="mb-6 shadow-deed">
              <CardHeader>
                <CardTitle className="text-base">تحديثات الوحدات</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {data.events.map((e) => (
                  <div
                    key={e.id}
                    className="rounded-md border border-border bg-background px-4 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium">{e.title}</p>
                      <span className="text-xs text-muted-foreground">
                        {shortDate(e.created_at)}
                      </span>
                    </div>
                    {e.body ? <p className="mt-1 text-sm text-muted-foreground">{e.body}</p> : null}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {e.units?.properties?.name ?? ""} · وحدة {e.units?.unit_number ?? "—"}
                    </p>
                  </div>
                ))}
                {data.events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    لا توجد تحديثات بعد — أي دفعة أو تغيير على وحدتك يظهر هنا تلقائيًا.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {isTenant ? (
            <div className="grid gap-6 lg:grid-cols-2">
              <Card className="shadow-deed">
                <CardHeader>
                  <CardTitle className="text-base">عقودي</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {data.leases.map((l) => (
                    <div key={l.id} className="rounded-md border border-border bg-background p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-medium">
                          {l.units?.properties?.name} · وحدة {l.units?.unit_number}
                        </p>
                        <Badge variant="outline">{leaseStatusLabel[l.status] ?? l.status}</Badge>
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">
                        {shortDate(l.start_date)} — {shortDate(l.end_date)} · {sar(l.annual_rent)}{" "}
                        سنويًا · {l.installments} دفعات
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        إيجار: {l.ejar_contract_no ?? "غير مسجّل"} (
                        {l.ejar_status === "synced" ? "مسجّل" : "بانتظار التسجيل"})
                      </p>
                    </div>
                  ))}
                  {data.leases.length === 0 ? (
                    <p className="text-sm text-muted-foreground">لا توجد عقود مرتبطة بحسابك.</p>
                  ) : null}
                </CardContent>
              </Card>

              <Card className="shadow-deed">
                <CardHeader>
                  <CardTitle className="text-base">مدفوعاتي</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {data.payments.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-md border border-border bg-background px-4 py-3 text-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>{shortDate(p.due_date)}</span>
                        <span className="font-medium">{sar(p.amount)}</span>
                        <Badge
                          variant={
                            p.status === "paid"
                              ? "default"
                              : effectiveStatus(p) === "overdue"
                                ? "destructive"
                                : "secondary"
                          }
                        >
                          {paymentStatusLabel[effectiveStatus(p)] ?? p.status}
                        </Badge>
                      </div>
                      {p.status === "paid" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="mt-2"
                          onClick={() =>
                            downloadReceipt({
                              id: p.id,
                              amount: Number(p.amount),
                              due_date: p.due_date,
                              paid_date: p.paid_date,
                              unit: p.leases?.units?.unit_number ?? "—",
                              property: p.leases?.units?.properties?.name ?? "",
                            })
                          }
                        >
                          <Download className="size-4" />
                          إيصال PDF
                        </Button>
                      ) : p.transfer_reference ? (
                        <p className="mt-2 text-xs text-brass">
                          أبلغت عن تحويل: {p.transfer_reference} — بانتظار تأكيد المكتب.
                        </p>
                      ) : (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Input
                            className="h-9 max-w-52"
                            placeholder="رقم مرجع التحويل"
                            value={refs[p.id] ?? ""}
                            onChange={(e) => setRefs((v) => ({ ...v, [p.id]: e.target.value }))}
                          />
                          <Button
                            size="sm"
                            disabled={
                              (refs[p.id] ?? "").trim().length < 3 || notifyTransfer.isPending
                            }
                            onClick={() =>
                              notifyTransfer.mutate({
                                paymentId: p.id,
                                reference: (refs[p.id] ?? "").trim(),
                              })
                            }
                          >
                            سدّدت — أبلغ المكتب
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                  {data.payments.length === 0 ? (
                    <p className="text-sm text-muted-foreground">لا توجد دفعات.</p>
                  ) : null}
                </CardContent>
              </Card>

              <Card className="shadow-deed">
                <CardHeader>
                  <CardTitle className="text-base">فواتيري</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {data.invoices.map((inv) => (
                    <div
                      key={inv.id}
                      className="flex items-center justify-between rounded-md border border-border bg-background px-4 py-3 text-sm"
                    >
                      <span dir="ltr">{inv.invoice_number}</span>
                      <span>{shortDate(inv.issue_date)}</span>
                      <span className="font-medium">{sar(inv.total)}</span>
                    </div>
                  ))}
                  {data.invoices.length === 0 ? (
                    <p className="text-sm text-muted-foreground">لا توجد فواتير.</p>
                  ) : null}
                </CardContent>
              </Card>

              {data.leases.length > 0 ? (
                <Card className="shadow-deed">
                  <CardHeader>
                    <CardTitle className="text-base">طلب صيانة</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Input
                      placeholder="عنوان الطلب — مثال: تسريب في المطبخ"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                    <Textarea
                      placeholder="وصف المشكلة"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                    <Button
                      disabled={!title.trim() || createRequest.isPending}
                      onClick={() => createRequest.mutate()}
                    >
                      إرسال الطلب
                    </Button>

                    <div className="space-y-2 pt-2">
                      {data.myRequests.map((m) => (
                        <div
                          key={m.id}
                          className="rounded-md border border-border bg-background px-4 py-3 text-sm"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span>{m.title}</span>
                            <Badge variant="outline">
                              {maintenanceStatusLabel[m.status] ?? m.status}
                            </Badge>
                          </div>
                          {m.status === "done" ? (
                            m.rating ? (
                              <p className="mt-2 text-xs text-brass">
                                تقييمك: {"★".repeat(m.rating)}
                              </p>
                            ) : (
                              <div className="mt-2 space-y-2">
                                <Input
                                  className="h-9"
                                  placeholder="ملاحظتك على الصيانة (اختياري)"
                                  value={ratingNotes[m.id] ?? ""}
                                  onChange={(e) =>
                                    setRatingNotes((v) => ({ ...v, [m.id]: e.target.value }))
                                  }
                                />
                                <div className="flex gap-1">
                                  {[1, 2, 3, 4, 5].map((n) => (
                                    <Button
                                      key={n}
                                      size="icon"
                                      variant="outline"
                                      className="size-8"
                                      disabled={rate.isPending}
                                      title={`${n} من 5`}
                                      aria-label={`تقييم ${arNum(n)} من ${arNum(5)}`}
                                      onClick={() =>
                                        rate.mutate(
                                          ratingNotes[m.id]
                                            ? {
                                                requestId: m.id,
                                                rating: n,
                                                note: ratingNotes[m.id]!,
                                              }
                                            : { requestId: m.id, rating: n },
                                        )
                                      }
                                    >
                                      <Star className="size-3.5" />
                                    </Button>
                                  ))}
                                </div>
                              </div>
                            )
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              ) : null}
            </div>
          ) : null}

          {receipt ? (
            <div
              ref={receiptRef}
              dir="rtl"
              className="pointer-events-none fixed -left-[10000px] top-0 w-[700px] bg-white p-8 text-black"
              aria-hidden="true"
            >
              <div className="flex items-center justify-between border-b pb-4">
                <div className="flex items-center gap-3">
                  {logoDataUrl ? (
                    <img src={logoDataUrl} alt="" className="size-12 rounded object-contain" />
                  ) : null}
                  <p className="text-lg font-bold">
                    {orgQuery.data?.company_name ?? "المكتب العقاري"}
                  </p>
                </div>
                <p className="text-sm text-gray-500">إيصال سداد</p>
              </div>
              <table className="mt-6 w-full text-sm">
                <tbody>
                  <tr className="border-b">
                    <td className="py-2 text-gray-600">المستأجر</td>
                    <td className="py-2 text-left font-bold">{data.tenant?.full_name ?? "—"}</td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-2 text-gray-600">العقار والوحدة</td>
                    <td className="py-2 text-left font-bold">
                      {receipt.property} · وحدة {receipt.unit}
                    </td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-2 text-gray-600">تاريخ الاستحقاق</td>
                    <td className="py-2 text-left font-bold">{shortDate(receipt.due_date)}</td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-2 text-gray-600">تاريخ السداد</td>
                    <td className="py-2 text-left font-bold">
                      {receipt.paid_date ? shortDate(receipt.paid_date) : "—"}
                    </td>
                  </tr>
                  <tr className="border-b">
                    <td className="py-2 text-gray-600">المبلغ</td>
                    <td className="py-2 text-left font-bold">{sar(receipt.amount)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-6 text-xs text-gray-500">
                إيصال صادر من منصة جارك — رقم الدفعة {receipt.id}
              </p>
            </div>
          ) : null}

          {isOwner ? (
            <div
              ref={statementRef}
              dir="rtl"
              className="pointer-events-none fixed -left-[10000px] top-0 w-[700px] bg-white p-8 text-black"
              aria-hidden="true"
            >
              <div className="flex items-center justify-between border-b pb-4">
                <div className="flex items-center gap-3">
                  {logoDataUrl ? (
                    <img src={logoDataUrl} alt="" className="size-12 rounded object-contain" />
                  ) : null}
                  <div>
                    <p className="text-lg font-bold">
                      {orgQuery.data?.company_name ?? "المكتب العقاري"}
                    </p>
                    {orgQuery.data?.fal_license_no ? (
                      <p className="text-xs text-gray-500">
                        ترخيص فال: {orgQuery.data.fal_license_no}
                      </p>
                    ) : null}
                  </div>
                </div>
                <p className="text-sm text-gray-500">
                  تاريخ الإصدار: {new Date().toLocaleDateString("ar-SA")}
                </p>
              </div>
              <h2 className="mt-6 text-xl font-bold">كشف حساب المالك</h2>
              <table className="mt-4 w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b text-right text-gray-600">
                    <th className="py-2">الوحدة</th>
                    <th className="py-2">النوع</th>
                    <th className="py-2">العقار</th>
                    <th className="py-2">الحالة</th>
                    <th className="py-2">الإيجار السنوي</th>
                  </tr>
                </thead>
                <tbody>
                  {data.units.map((u) => (
                    <tr key={u.id} className="border-b">
                      <td className="py-2">{u.unit_number}</td>
                      <td className="py-2">{u.unit_type}</td>
                      <td className="py-2">{u.properties?.name ?? "—"}</td>
                      <td className="py-2">{unitStatusLabel[u.status] ?? u.status}</td>
                      <td className="py-2">{sar(u.annual_rent)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-4 flex justify-between border-t pt-3 text-sm font-bold">
                <span>إجمالي الإيجارات السنوية</span>
                <span>{sar(data.units.reduce((s, u) => s + Number(u.annual_rent), 0))}</span>
              </div>
              <p className="mt-2 text-sm">المستحقات غير المحصّلة: {sar(dueTotal)}</p>
              <p className="mt-6 text-xs text-gray-400">صادر تلقائيًا من منصة إدارة الأملاك</p>
            </div>
          ) : null}
        </>
      )}

      {/* A technician has no settings page; owners and tenants delete theirs from their own. */}
      {isTechnician && !isOwner && !isTenant && !isStaffRole(roles) ? (
        <div className="mt-6">
          <DeleteAccountCard kind="other" />
        </div>
      ) : null}
    </>
  );
}
