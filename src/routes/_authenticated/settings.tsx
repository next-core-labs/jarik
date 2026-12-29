import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { userErrorMessage } from "@/lib/auth-errors";

import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/app-shell";
import { AccountProfileCard } from "@/components/account-profile-card";
import { DeleteAccountCard } from "@/components/delete-account-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { parseSaudiMobile } from "@/lib/public-form";
import { digitsOnly, toLatinDigits, validateFalLicense } from "@/lib/saudi-id";
import { formatIban, normalizeIban, saudiIbanError } from "@/lib/saudi-iban";
import { compressImage, mediaUrl, uploadListingImage, validateImageFile } from "@/lib/unit-photos";
import { useOrgBranding } from "@/lib/use-org-branding";
import { fillAccountPhotoIfEmpty } from "@/lib/photo-sync";
import { useMyRoles, isStaffRole } from "@/lib/use-role";

export const Route = createFileRoute("/_authenticated/settings")({
  staticData: { sitemap: false },
  head: () => ({
    meta: [
      { title: "هوية المكتب — جارك" },
      {
        name: "description",
        content: "شعار المكتب واسمه ورقم ترخيص فال ورقم الجوال والرقم الضريبي والسجل التجاري.",
      },
      { property: "og:title", content: "هوية المكتب — جارك" },
      {
        property: "og:description",
        content: "إعدادات هوية المكتب العقاري وظهوره في دليل المكاتب.",
      },
    ],
  }),
  component: Settings,
});

function Settings() {
  const queryClient = useQueryClient();
  const { data: me } = useMyRoles();
  const canEdit = isStaffRole(me?.roles ?? []);
  const isAdmin = !!me?.roles.includes("admin");
  const { org, logoDataUrl } = useOrgBranding();

  const [form, setForm] = useState({
    company_name: "",
    fal_license_no: "",
    office_phone: "",
    city: "",
    district: "",
    office_code: "",
    vat_number: "",
    cr_number: "",
    listed_publicly: true,
    whatsapp_locked: true,
  });

  useEffect(() => {
    const o = org.data;
    if (!o) return;
    setForm({
      company_name: o.company_name ?? "",
      fal_license_no: o.fal_license_no ?? "",
      office_phone: o.office_phone ?? "",
      city: o.city ?? "",
      district: o.district ?? "",
      office_code: o.office_code ?? "",
      vat_number: o.vat_number ?? "",
      cr_number: o.cr_number ?? "",
      listed_publicly: o.listed_publicly ?? true,
      whatsapp_locked: o.whatsapp_locked ?? true,
    });
  }, [org.data]);

  const set = (key: keyof typeof form, value: string | boolean) =>
    setForm((f) => ({ ...f, [key]: value }));

  // Same minimum as register_office; the phone is optional but must be a Saudi mobile when given.
  const nameError =
    form.company_name.trim().length < 3 ? "اسم المكتب مطلوب (3 أحرف على الأقل)" : null;
  const phone = form.office_phone.trim() ? parseSaudiMobile(form.office_phone) : null;
  const phoneError =
    form.office_phone.trim() && !phone ? "رقم الجوال غير صحيح — مثال: 05xxxxxxxx" : null;
  // Both are optional. Spaces typed for readability are dropped; Arabic-Indic digits are accepted.
  const fal = toLatinDigits(form.fal_license_no).replace(/\s/g, "");
  const falError = !fal
    ? null
    : !/^\d+$/.test(fal)
      ? "رقم رخصة فال أرقام فقط"
      : validateFalLicense(fal);
  // A Saudi VAT number (it prints on ZATCA invoices): 15 digits, starting and ending with 3.
  const vat = toLatinDigits(form.vat_number).replace(/\s/g, "");
  const vatError =
    vat && !/^3\d{13}3$/.test(vat)
      ? "الرقم الضريبي 15 رقمًا يبدأ وينتهي بـ3 — مثال: 300000000000003"
      : null;
  const formError = nameError ?? phoneError ?? falError ?? vatError;

  const save = useMutation({
    mutationFn: async () => {
      const id = org.data?.id;
      if (!id) throw new Error("لا توجد إعدادات للمكتب");
      if (formError) throw new Error(formError);
      const { error } = await supabase
        .from("org_settings")
        .update({
          company_name: form.company_name.trim(),
          fal_license_no: fal || null,
          office_phone: phone,
          city: form.city.trim() || null,
          district: form.district.trim() || null,
          office_code: form.office_code.trim() || null,
          vat_number: vat || null,
          cr_number: form.cr_number.trim() || null,
          listed_publicly: form.listed_publicly,
          // Only an admin may change the lock (the database enforces it too). Sending the field
          // for everyone made a non-admin save fail whenever their form value was stale.
          ...(isAdmin ? { whatsapp_locked: form.whatsapp_locked } : {}),
        })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("تم حفظ هوية المكتب");
      queryClient.invalidateQueries({ queryKey: ["org-branding"] });
      queryClient.invalidateQueries({ queryKey: ["office-page-fields"] });
    },
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر الحفظ")),
  });

  const uploadLogo = useMutation({
    mutationFn: async (file: File) => {
      const id = org.data?.id;
      if (!id) throw new Error("لا توجد إعدادات للمكتب");
      const problem = validateImageFile(file);
      if (problem) throw new Error(problem);
      // The branding bucket only accepts files inside the office's own folder.
      const path = `${id}/logo-${Date.now()}-${file.name.replace(/[^\w.-]/g, "")}`;
      const up = await supabase.storage.from("branding").upload(path, file, { upsert: true });
      if (up.error) throw up.error;
      const { error } = await supabase.from("org_settings").update({ logo_url: path }).eq("id", id);
      if (error) throw error;
      // No account photo yet: the logo becomes it too (one upload instead of two).
      return fillAccountPhotoIfEmpty(file);
    },
    onSuccess: (alsoPhoto) => {
      toast.success(alsoPhoto ? "تم رفع الشعار — وصار صورة حسابك أيضًا" : "تم رفع الشعار");
      queryClient.invalidateQueries({ queryKey: ["org-branding"] });
      if (alsoPhoto) queryClient.invalidateQueries({ queryKey: ["my-account-profile"] });
    },
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر رفع الشعار")),
  });

  return (
    <>
      <PageHeader
        title="هوية المكتب"
        subtitle="الشعار واسم المكتب ورقم ترخيص فال ورقم الجوال — تظهر للمالك والمستأجر وفي دليل المكاتب."
      />

      <div className="mb-6">
        <AccountProfileCard />
      </div>

      {org.isLoading ? (
        <Skeleton className="h-96" />
      ) : (
        <Card className="max-w-3xl shadow-deed">
          <CardHeader>
            <CardTitle className="text-base">بيانات المكتب</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="flex items-center gap-4 sm:col-span-2">
              {logoDataUrl ? (
                <img
                  src={logoDataUrl}
                  alt="شعار المكتب"
                  className="h-16 w-16 rounded-md object-contain"
                />
              ) : (
                <div className="flex h-16 w-16 items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground">
                  الشعار
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="office-logo" className="text-xs text-muted-foreground">
                  علامة المكتب التجارية
                </Label>
                <Input
                  id="office-logo"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={!canEdit || uploadLogo.isPending}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) uploadLogo.mutate(file);
                    e.target.value = "";
                  }}
                />
                <p className="text-xs text-muted-foreground">JPG أو PNG أو WebP</p>
              </div>
            </div>

            <F label="اسم المكتب">
              <Input
                value={form.company_name}
                disabled={!canEdit}
                onChange={(e) => set("company_name", e.target.value)}
                aria-invalid={Boolean(nameError)}
              />
              {canEdit && nameError ? (
                <p className="text-xs text-destructive">{nameError}</p>
              ) : null}
            </F>
            <F label="رقم ترخيص فال">
              <Input
                dir="ltr"
                inputMode="numeric"
                value={form.fal_license_no}
                disabled={!canEdit}
                onChange={(e) => set("fal_license_no", e.target.value)}
                aria-invalid={Boolean(falError)}
              />
              {canEdit && falError ? <p className="text-xs text-destructive">{falError}</p> : null}
            </F>
            <F label="رقم الجوال">
              <Input
                dir="ltr"
                inputMode="tel"
                value={form.office_phone}
                disabled={!canEdit}
                onChange={(e) => set("office_phone", e.target.value)}
                placeholder="05xxxxxxxx"
                aria-invalid={Boolean(phoneError)}
              />
              {canEdit && phoneError ? (
                <p className="text-xs text-destructive">{phoneError}</p>
              ) : null}
            </F>
            <F label="شفرة المكتب">
              <Input
                value={form.office_code}
                disabled={!canEdit}
                onChange={(e) => set("office_code", e.target.value)}
              />
            </F>
            <F label="المدينة">
              <Input
                value={form.city}
                disabled={!canEdit}
                onChange={(e) => set("city", e.target.value)}
              />
            </F>
            <F label="الحي">
              <Input
                value={form.district}
                disabled={!canEdit}
                onChange={(e) => set("district", e.target.value)}
              />
            </F>
            <F label="الرقم الضريبي">
              <Input
                dir="ltr"
                inputMode="numeric"
                value={form.vat_number}
                disabled={!canEdit}
                onChange={(e) => set("vat_number", e.target.value)}
                placeholder="3xxxxxxxxxxxxx3"
                aria-invalid={Boolean(vatError)}
              />
              {canEdit && vatError ? <p className="text-xs text-destructive">{vatError}</p> : null}
            </F>
            <F label="السجل التجاري">
              <Input
                dir="ltr"
                value={form.cr_number}
                disabled={!canEdit}
                onChange={(e) => set("cr_number", e.target.value)}
              />
            </F>

            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2 sm:col-span-2">
              <Label htmlFor="listed">إظهار المكتب في دليل المكاتب حسب الحي</Label>
              <Switch
                id="listed"
                checked={form.listed_publicly}
                disabled={!canEdit}
                onCheckedChange={(v) => set("listed_publicly", v)}
              />
            </div>

            {isAdmin ? (
              <div className="flex items-center justify-between rounded-md border border-border px-3 py-2 sm:col-span-2">
                <div>
                  <Label htmlFor="wa-lock">تفعيل ربط واتساب المكاتب</Label>
                  <p className="text-xs text-muted-foreground">
                    مفتاح الإدارة — المكتب يرى «الواتساب مقفل حاليًا، تواصل مع الإدارة لتفعيل
                    الربط».
                  </p>
                </div>
                <Switch
                  id="wa-lock"
                  checked={!form.whatsapp_locked}
                  disabled={!canEdit}
                  onCheckedChange={(v) => set("whatsapp_locked", !v)}
                />
              </div>
            ) : null}

            {canEdit ? (
              <div className="sm:col-span-2">
                <Button
                  onClick={() => save.mutate()}
                  disabled={save.isPending || Boolean(formError)}
                >
                  حفظ هوية المكتب
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      )}

      {org.data?.id && canEdit ? <BankAccountCard orgId={org.data.id} /> : null}
      {org.data?.id ? <OfficePageCard orgId={org.data.id} canEdit={canEdit} /> : null}

      <div className="mt-6">
        <DeleteAccountCard kind="office" />
      </div>
    </>
  );
}

/** The office's public page: cover banner and a short bio, shown to everyone in the offers market. */
/**
 * The account tenants transfer rent to. Shown to the office's staff, edited by its manager only (the
 * database enforces that too), and read by a tenant only for their own lease — never public.
 */
function BankAccountCard({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ bank_name: "", holder: "", iban: "", account_no: "" });

  const manager = useQuery({
    queryKey: ["is-office-manager"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("is_office_manager");
      if (error) throw error;
      return Boolean(data);
    },
  });
  const canEdit = manager.data === true;

  const fields = useQuery({
    queryKey: ["office-bank-account", orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("org_settings")
        .select("bank_name, bank_account_holder, bank_iban, bank_account_no")
        .eq("id", orgId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  useEffect(() => {
    const f = fields.data;
    if (!f) return;
    setForm({
      bank_name: f.bank_name ?? "",
      holder: f.bank_account_holder ?? "",
      iban: f.bank_iban ? formatIban(f.bank_iban) : "",
      account_no: f.bank_account_no ?? "",
    });
  }, [fields.data]);

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const iban = normalizeIban(form.iban);
  const accountNo = digitsOnly(form.account_no);
  const ibanError = iban ? saudiIbanError(iban) : null;
  const accountError =
    form.account_no.trim() && !/^\d{6,30}$/.test(toLatinDigits(form.account_no).replace(/\s/g, ""))
      ? "رقم الحساب أرقام فقط (6 إلى 30 رقمًا)"
      : null;
  // The IBAN is what the tenant transfers to; the other three only describe it.
  const missingIban =
    !iban && (form.bank_name.trim() || form.holder.trim() || accountNo)
      ? "أدخل رقم الآيبان ليظهر الحساب للمستأجرين"
      : null;
  const formError = ibanError ?? accountError ?? missingIban;

  const save = useMutation({
    mutationFn: async () => {
      if (formError) throw new Error(formError);
      const { error } = await supabase
        .from("org_settings")
        .update({
          bank_name: form.bank_name.trim() || null,
          bank_account_holder: form.holder.trim() || null,
          bank_iban: iban || null,
          bank_account_no: accountNo || null,
        })
        .eq("id", orgId);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(iban ? "تم حفظ الحساب البنكي" : "تم حذف الحساب البنكي");
      queryClient.invalidateQueries({ queryKey: ["office-bank-account", orgId] });
    },
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر حفظ الحساب البنكي")),
  });

  return (
    <Card className="mt-6 max-w-2xl">
      <CardHeader>
        <CardTitle className="text-base">الحساب البنكي لاستلام الإيجار</CardTitle>
        <p className="text-sm text-muted-foreground">
          يظهر لمستأجري المكتب فقط عند استحقاق الدفعة ليحوّلوا عليه — لا يظهر في دليل المكاتب ولا في
          صفحة المكتب العامة.
        </p>
      </CardHeader>
      {fields.isLoading || manager.isLoading ? (
        <CardContent>
          <Skeleton className="h-32" />
        </CardContent>
      ) : fields.isError ? (
        <CardContent>
          <p className="text-sm text-muted-foreground">تعذّر تحميل الحساب البنكي.</p>
        </CardContent>
      ) : (
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <F label="اسم البنك">
            <Input
              value={form.bank_name}
              disabled={!canEdit}
              maxLength={80}
              placeholder="مثال: مصرف الراجحي"
              onChange={(e) => set("bank_name", e.target.value)}
            />
          </F>
          <F label="اسم صاحب الحساب">
            <Input
              value={form.holder}
              disabled={!canEdit}
              maxLength={120}
              placeholder="كما يظهر في البنك — يُستخدم اسم المكتب إن تُرك فارغًا"
              onChange={(e) => set("holder", e.target.value)}
            />
          </F>
          <div className="sm:col-span-2">
            <F label="رقم الآيبان (IBAN)">
              <Input
                dir="ltr"
                className="tabular-nums"
                value={form.iban}
                disabled={!canEdit}
                placeholder="SA00 0000 0000 0000 0000 0000"
                onChange={(e) => set("iban", e.target.value)}
                onBlur={() => set("iban", formatIban(form.iban))}
                aria-invalid={Boolean(ibanError ?? missingIban)}
              />
              {canEdit && (ibanError ?? missingIban) ? (
                <p className="text-xs text-destructive">{ibanError ?? missingIban}</p>
              ) : null}
            </F>
          </div>
          <F label="رقم الحساب">
            <Input
              dir="ltr"
              inputMode="numeric"
              className="tabular-nums"
              value={form.account_no}
              disabled={!canEdit}
              onChange={(e) => set("account_no", e.target.value)}
              aria-invalid={Boolean(accountError)}
            />
            {canEdit && accountError ? (
              <p className="text-xs text-destructive">{accountError}</p>
            ) : null}
          </F>
          <div className="sm:col-span-2">
            {canEdit ? (
              <Button onClick={() => save.mutate()} disabled={save.isPending || Boolean(formError)}>
                حفظ الحساب البنكي
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">تعديل الحساب البنكي لمدير المكتب فقط.</p>
            )}
          </div>
        </CardContent>
      )}
    </Card>
  );
}

function OfficePageCard({ orgId, canEdit }: { orgId: string; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [bio, setBio] = useState("");
  const [banner, setBanner] = useState<string | null>(null);

  // Separate query on purpose: these two columns are new, and the rest of the screen must keep
  // working on a database that does not have them yet.
  const fields = useQuery({
    queryKey: ["office-page-fields", orgId],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("org_settings")
        .select("bio, banner_path, listed_publicly, verified")
        .eq("id", orgId)
        .single();
      if (error) throw error;
      return data;
    },
  });
  useEffect(() => {
    if (!fields.data) return;
    setBio(fields.data.bio ?? "");
    setBanner(fields.data.banner_path);
  }, [fields.data]);

  const uploadBanner = useMutation({
    mutationFn: async (file: File) => {
      const problem = validateImageFile(file);
      if (problem) throw new Error(problem);
      return uploadListingImage(supabase, `offices/${orgId}`, await compressImage(file, 1600));
    },
    onSuccess: (path) => setBanner(path),
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر رفع الغلاف")),
  });

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("org_settings")
        .update({ bio: bio.trim() || null, banner_path: banner })
        .eq("id", orgId);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("تم حفظ صفحة المكتب");
      queryClient.invalidateQueries({ queryKey: ["office-page-fields", orgId] });
    },
    onError: (e: Error) => toast.error(userErrorMessage(e, "تعذّر الحفظ")),
  });

  if (fields.isError) return null; // columns not available yet

  // The public page (office_pages_public) only shows a listed AND platform-verified office; until
  // then the link would open "هذا المكتب غير متاح", so say why instead of linking to a dead end.
  const hiddenReason = !fields.data
    ? null
    : !fields.data.verified
      ? "صفحتك مخفية عن العموم حتى تعتمد إدارة المنصة مكتبك."
      : !fields.data.listed_publicly
        ? "صفحتك مخفية عن العموم — فعّل «إظهار المكتب في دليل المكاتب» أعلاه واحفظ لتظهر."
        : null;

  return (
    <Card className="mt-6 max-w-3xl shadow-deed">
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">صفحة المكتب في سوق العروض</CardTitle>
        {fields.data && !hiddenReason ? (
          <Button size="sm" variant="ghost" asChild>
            <Link to="/office/$officeId" params={{ officeId: orgId }} target="_blank">
              <ExternalLink className="size-4" />
              عرض الصفحة
            </Link>
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled title={hiddenReason ?? undefined}>
            <ExternalLink className="size-4" />
            عرض الصفحة
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {hiddenReason ? (
          <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
            {hiddenReason}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          يظهر شعار المكتب وبياناته مع عروضك في الصفحة الرئيسية. أضف غلافًا ونبذة لصفحة مكتبك. (تظهر
          الصفحة للعموم فقط عند تفعيل «إظهار المكتب في دليل المكاتب» أعلاه.)
        </p>
        <div>
          <div
            className="flex h-28 items-center justify-center overflow-hidden rounded-lg border border-dashed border-border bg-muted bg-cover bg-center text-sm text-muted-foreground"
            style={banner ? { backgroundImage: `url(${mediaUrl(banner)})` } : undefined}
          >
            {banner ? null : "لا يوجد غلاف"}
          </div>
          {canEdit ? (
            <div className="mt-2 flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploadBanner.isPending}
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlus className="size-4" />
                {uploadBanner.isPending ? "جارٍ الرفع…" : banner ? "تغيير الغلاف" : "رفع غلاف"}
              </Button>
              {banner ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => setBanner(null)}>
                  إزالة الغلاف
                </Button>
              ) : null}
              <input
                ref={fileRef}
                type="file"
                aria-label="صورة غلاف صفحة المكتب"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) uploadBanner.mutate(f);
                  e.target.value = "";
                }}
              />
            </div>
          ) : null}
        </div>
        <F label="نبذة عن المكتب">
          <Textarea
            rows={4}
            maxLength={1000}
            disabled={!canEdit}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="تعريف مختصر بالمكتب وخدماته ومناطق عمله…"
          />
        </F>
        {canEdit ? (
          <Button onClick={() => save.mutate()} disabled={save.isPending || uploadBanner.isPending}>
            حفظ صفحة المكتب
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}
