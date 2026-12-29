-- حذف الحساب من داخل التطبيق (شرط Apple 5.1.1(v)): صاحب الحساب يحذفه بنفسه، نهائيًا.
--
-- ما يُحذف: الحساب وملفه الشخصي ومحادثاته وتقييماته ومفضّلته وطلباته وعقاراته الخاصة التي لا عقود
-- عليها. ما يبقى: سجلات المكاتب والأطراف الأخرى (عقود الإيجار والدفعات والاتفاقيات المبرمة) لأنها
-- ليست ملك صاحب الحساب وحده، لكن بلا ارتباط بحسابه.
--
-- الدالة لدور الخدمة وحده؛ الخادم يمرّر معرّف صاحب الجلسة دائمًا، لا قيمة من المتصفح
-- (src/lib/account.functions.ts). كلها عملية واحدة: إن فشلت خطوة لم يُحذف شيء.

-- ── 1. روابط كانت تمحو سجلات المكتب مع الحساب، أو تمنع الحذف ────────────────────────────────────
-- اتفاقية مبرمة سجلّ للمكتب أيضًا: تبقى منتهيةً باسم المالك السابق، ولا تُمحى مع حسابه.
ALTER TABLE public.management_agreements ADD COLUMN IF NOT EXISTS former_owner_name text;
COMMENT ON COLUMN public.management_agreements.former_owner_name IS
  'اسم المالك وقت حذف حسابه — يُكتب عندها فقط، وowner_id يصبح NULL';
ALTER TABLE public.management_agreements ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE public.management_agreements DROP CONSTRAINT management_agreements_owner_id_fkey;
ALTER TABLE public.management_agreements ADD CONSTRAINT management_agreements_owner_id_fkey
  FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- قناة واتساب للمكتب لا للموظف الذي ربطها.
ALTER TABLE public.whatsapp_channels ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE public.whatsapp_channels DROP CONSTRAINT whatsapp_channels_owner_id_fkey;
ALTER TABLE public.whatsapp_channels ADD CONSTRAINT whatsapp_channels_owner_id_fkey
  FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- بلا ON DELETE كان يمنع حذف أي حساب راجع ملاحظة.
ALTER TABLE public.platform_feedback DROP CONSTRAINT platform_feedback_reviewed_by_fkey;
ALTER TABLE public.platform_feedback ADD CONSTRAINT platform_feedback_reviewed_by_fkey
  FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- كان يعيد created_by إلى قيمته حتى حين يفرّغها حذف الحساب، فيبقى معرّف حساب غير موجود.
CREATE OR REPLACE FUNCTION private.guard_org_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.id := OLD.id;
  NEW.created_at := OLD.created_at;
  IF NEW.created_by IS NOT NULL OR auth.uid() IS NOT NULL THEN
    NEW.created_by := OLD.created_by;
  END IF;
  RETURN NEW;
END $$;

-- ── 2. شاشة المكتب تعرض الاتفاقية بعد حذف حساب المالك ───────────────────────────────────────────
-- أحدث تعريف: 20261107100000. يتغيّر الاسم (الاسم المحفوظ) والربط بالحساب (LEFT) فقط.
CREATE OR REPLACE FUNCTION public.office_agreement_requests()
RETURNS TABLE(id uuid, owner_name text, owner_email text, status text, commission_type text,
  commission_value numeric, start_date date, end_date date, notice_period_days integer,
  maintenance_cap numeric, termination_requested_at timestamptz, termination_requested_by text,
  units_count bigint, units jsonb, permissions text[], created_at timestamptz,
  owner_note text, office_note text, live boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE org uuid := public.my_org_id();
BEGIN
  -- أي موظف من المكتب، لا مدير حصرًا — يطابق صلاحية البتّ الفعلية في office_respond_agreement().
  IF org IS NULL OR NOT public.is_staff(auth.uid()) THEN
    RAISE EXCEPTION 'هذه الشاشة لموظفي المكتب' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    a.id, COALESCE(pr.full_name, a.former_owner_name), u.email::text, a.status, a.commission_type, a.commission_value,
    a.start_date, a.end_date, a.notice_period_days, a.maintenance_cap,
    a.termination_requested_at, a.termination_requested_by,
    (SELECT count(*) FROM public.agreement_units au WHERE au.agreement_id = a.id),
    (SELECT coalesce(jsonb_agg(
        CASE WHEN a.status IN ('sent', 'office_modified') OR cov.covered THEN jsonb_build_object(
          'unit_id', un.id, 'unit_number', un.unit_number, 'unit_name', un.unit_name,
          'unit_type', un.unit_type, 'property_name', p.name, 'property_structure', p.structure,
          'city', p.city, 'district', COALESCE(NULLIF(un.district, ''), p.district),
          'floor_no', un.floor_no, 'area', un.area, 'rooms', un.rooms, 'halls', un.halls,
          'bathrooms', un.bathrooms, 'furnishing', un.furnishing, 'furniture', un.furniture,
          'annual_rent', un.annual_rent, 'listing_purpose', un.listing_purpose,
          'sale_price', un.sale_price, 'status', un.status,
          'deed_number', CASE WHEN cov.covered THEN un.deed_number END)
        -- Past agreements keep only which units they were about.
        ELSE jsonb_build_object(
          'unit_id', un.id, 'unit_number', un.unit_number, 'unit_name', un.unit_name,
          'unit_type', un.unit_type, 'property_name', p.name, 'property_structure', p.structure)
        END ORDER BY p.name, un.unit_number), '[]'::jsonb)
     FROM public.agreement_units au
     JOIN public.units un ON un.id = au.unit_id
     JOIN public.properties p ON p.id = un.property_id
     CROSS JOIN LATERAL (
       SELECT a.id IN (SELECT private.unit_live_agreement_ids(un.id)) AS covered
     ) cov
     WHERE au.agreement_id = a.id),
    COALESCE(
      (SELECT array_agg(ap.permission) FROM public.agreement_permissions ap WHERE ap.agreement_id = a.id),
      '{}'),
    a.created_at,
    a.owner_note,
    a.office_note,
    private.agreement_live(a.id)
  FROM public.management_agreements a
  -- LEFT: an ended agreement outlives the account of the owner who deleted it.
  LEFT JOIN auth.users u ON u.id = a.owner_id
  LEFT JOIN public.profiles pr ON pr.id = a.owner_id
  -- 'cancelled' stays out: the owner withdrew it, and the office was notified.
  WHERE a.org_id = org AND a.status IN ('sent', 'office_modified', 'active', 'rejected', 'ended')
  ORDER BY (a.status IN ('sent', 'office_modified')) DESC, private.agreement_holds(a.id) DESC,
           a.created_at DESC;
END $$;

-- ── 3. إنهاء اتفاقية لأن أحد طرفيها حذف حسابه ───────────────────────────────────────────────────
-- نفس ما تفعله end_lapsed_management_agreements() ليلًا، بلا انتظار فترة الإشعار: لا طرف ينتظرها.
CREATE OR REPLACE FUNCTION private.end_agreement_now(_agreement uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.management_agreements SET status = 'ended'
  WHERE id = _agreement AND status = 'active';
  UPDATE public.agreement_change_requests SET status = 'cancelled', decided_at = now()
  WHERE agreement_id = _agreement AND status = 'pending';
  UPDATE public.units u SET market_listed = false, auto_price_decay = false
  FROM public.agreement_units au, public.properties p
  WHERE au.agreement_id = _agreement AND u.id = au.unit_id AND p.id = u.property_id
    AND p.org_id IS NULL
    AND private.unit_agreement_org(u.id) IS NULL
    AND (u.market_listed OR u.auto_price_decay);
END $$;
REVOKE ALL ON FUNCTION private.end_agreement_now(uuid) FROM PUBLIC, anon, authenticated;

-- ── 4. حذف الحساب ───────────────────────────────────────────────────────────────────────────────
-- يعيد ملفات التخزين التي صارت بلا صاحب ([{bucket, name}])؛ حذفها من واجهة التخزين لا من SQL.
CREATE OR REPLACE FUNCTION public.delete_account(_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _email text;
  _name text;
  _org uuid;
  _manager boolean;
  _office text;
  _others integer;
  _del_props uuid[];
  _del_units uuid[];
  _files jsonb;
  a record;
BEGIN
  SELECT lower(u.email) INTO _email FROM auth.users u WHERE u.id = _user FOR UPDATE;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;  -- حُذف في محاولة سابقة

  IF public.has_role(_user, 'super_admin') THEN
    RAISE EXCEPTION 'حساب مدير النظام لا يُحذف من هنا' USING ERRCODE = '42501';
  END IF;

  SELECT NULLIF(btrim(full_name), '') INTO _name FROM public.profiles WHERE id = _user;

  -- ── أ. فريق المكتب ──
  SELECT org_id INTO _org FROM public.org_members WHERE user_id = _user AND kind = 'member';
  IF _org IS NOT NULL THEN
    -- يمنع مديرَين من حذف حسابيهما معًا فيبقى الفريق بلا مدير.
    SELECT COALESCE(NULLIF(btrim(company_name), ''), 'المكتب') INTO _office
    FROM public.org_settings WHERE id = _org FOR UPDATE;
    SELECT is_manager INTO _manager FROM public.org_members WHERE user_id = _user;
    SELECT count(*) INTO _others FROM public.org_members
    WHERE org_id = _org AND kind = 'member' AND user_id <> _user;

    IF _manager AND _others > 0 AND NOT EXISTS (
      SELECT 1 FROM public.org_members
      WHERE org_id = _org AND kind = 'member' AND user_id <> _user AND is_manager
    ) THEN
      RAISE EXCEPTION 'أنت المدير الوحيد للمكتب — عيّن مديرًا آخر من «فريق المكتب» أو أزل بقية الأعضاء، ثم احذف حسابك'
        USING ERRCODE = 'P0001';
    END IF;

    -- قبل حذف العضوية: حارس الصيانة يرفض أي تعديل على طلب فنيُّه ليس من الفريق.
    UPDATE public.maintenance_requests SET technician_id = NULL WHERE technician_id = _user;

    IF _others > 0 THEN
      PERFORM private.notify_org_staff(_org, COALESCE(_name, 'أحد أعضاء الفريق') || ' حذف حسابه',
        'لم يعد من فريق المكتب. طلبات الصيانة التي كانت مسندة له بلا فني الآن.',
        'system', NULL, NULL);
    ELSE
      -- آخر عضو: لا أحد يدير المكتب بعده، فيُغلق. سجلاته تبقى لعملائه.
      UPDATE public.org_settings SET listed_publicly = false, whatsapp_number = NULL,
        office_phone = NULL, bank_name = NULL, bank_account_holder = NULL, bank_iban = NULL,
        bank_account_no = NULL
      WHERE id = _org;
      UPDATE public.whatsapp_channels SET is_active = false, verify_token = NULL WHERE org_id = _org;
      UPDATE public.org_invitations SET status = 'revoked' WHERE org_id = _org AND status = 'pending';
      UPDATE public.link_requests SET status = 'declined' WHERE org_id = _org AND status = 'pending';
      -- المتبقي يُلغى ويصل الضيفَ إشعارٌ من notify_booking_guest.
      UPDATE public.bookings SET status = 'cancelled' WHERE org_id = _org AND status = 'pending';

      FOR a IN SELECT id, owner_id, status FROM public.management_agreements
               WHERE org_id = _org AND status IN ('sent', 'office_modified', 'active')
      LOOP
        IF a.status = 'active' THEN
          PERFORM private.end_agreement_now(a.id);
        ELSE
          UPDATE public.management_agreements SET status = 'rejected' WHERE id = a.id;
        END IF;
        -- 'sent' → 'rejected' يُشعر المالك من الزناد نفسه.
        IF a.status <> 'sent' THEN
          INSERT INTO public.notifications (user_id, title, body, kind, source, related_table, related_id)
          VALUES (a.owner_id, 'انتهت اتفاقية الإدارة مع ' || _office,
                  'أغلق المكتب حسابه على جارك، فلم يعد يدير وحداتك وأُوقف نشرها في الموقع.',
                  'agreement', 'system', 'management_agreements', a.id);
        END IF;
      END LOOP;

      INSERT INTO public.notifications (user_id, org_id, title, body, kind, source)
      SELECT c.user_id, _org, _office || ' أغلق حسابه على جارك',
             'عقودك ودفعاتك المسجّلة تبقى في حسابك. للمتابعة تواصل مع المكتب مباشرة.',
             'system', 'system'
      FROM public.org_clients c
      WHERE c.org_id = _org AND c.accepted_at IS NOT NULL AND c.user_id <> _user;
    END IF;
  END IF;
  UPDATE public.maintenance_requests SET technician_id = NULL WHERE technician_id = _user;

  -- ── ب. المالك ──
  -- طلب لم يصر اتفاقية يُحذف؛ وما أُبرم يبقى سجلًا للمكتب باسم المالك السابق.
  DELETE FROM public.management_agreements
  WHERE owner_id = _user AND status IN ('sent', 'office_modified', 'rejected', 'cancelled');
  FOR a IN SELECT id, org_id FROM public.management_agreements
           WHERE owner_id = _user AND status = 'active'
  LOOP
    PERFORM private.end_agreement_now(a.id);
    PERFORM private.notify_org_staff(a.org_id,
      'انتهت اتفاقية إدارة أملاك ' || COALESCE(_name, 'المالك'),
      'حذف المالك حسابه على جارك. انتهى وصولكم لوحداتها وأُوقف نشرها في الموقع.',
      'agreement', 'management_agreements', a.id);
  END LOOP;
  UPDATE public.management_agreements SET former_owner_name = _name WHERE owner_id = _user;

  -- عقاراته الخاصة (خارج أي مكتب).
  UPDATE public.bookings b SET status = 'cancelled'
  FROM public.units u JOIN public.properties p ON p.id = u.property_id
  WHERE b.unit_id = u.id AND p.org_id IS NULL AND p.owner_id = _user AND b.status = 'pending';

  SELECT COALESCE(array_agg(p.id), '{}') INTO _del_props
  FROM public.properties p
  WHERE p.org_id IS NULL AND p.owner_id = _user
    AND NOT EXISTS (
      SELECT 1 FROM public.units u
      WHERE u.property_id = p.id
        AND ((u.owner_id IS NOT NULL AND u.owner_id <> _user)
             OR EXISTS (SELECT 1 FROM public.leases l WHERE l.unit_id = u.id)
             OR EXISTS (SELECT 1 FROM public.agreement_units au WHERE au.unit_id = u.id)
             OR EXISTS (SELECT 1 FROM public.bookings b
                        WHERE b.unit_id = u.id AND b.status IN ('confirmed', 'completed'))));
  SELECT COALESCE(array_agg(u.id), '{}') INTO _del_units
  FROM public.units u WHERE u.property_id = ANY(_del_props);

  -- ما بقي منها فلأن لغيره سجلًا عليه: يُخفى، ويُفرَّغ الصك ليستطيع مالكه تسجيل العقار من جديد.
  UPDATE public.unit_booking_settings s SET enabled = false
  FROM public.units u JOIN public.properties p ON p.id = u.property_id
  WHERE s.unit_id = u.id AND p.org_id IS NULL AND p.owner_id = _user AND s.enabled;
  UPDATE public.units u SET market_listed = false, auto_price_decay = false,
    deed_number = NULL, notes = NULL
  FROM public.properties p
  WHERE p.id = u.property_id AND p.org_id IS NULL AND p.owner_id = _user
    AND p.id <> ALL(_del_props);
  UPDATE public.properties p SET deed_number = NULL, owner_name = NULL, notes = NULL
  WHERE p.org_id IS NULL AND p.owner_id = _user AND p.id <> ALL(_del_props);

  -- ── ج. ما كتبه بصفته زائرًا أو مستأجرًا ──
  DELETE FROM public.booking_reviews r
  USING public.bookings b
  WHERE b.id = r.booking_id AND b.guest_user_id = _user;
  DELETE FROM public.bookings WHERE guest_user_id = _user AND status = 'rejected';
  UPDATE public.bookings
  SET status = 'cancelled', guest_user_id = NULL, guest_name = 'حساب محذوف',
    guest_phone = NULL, notes = NULL
  WHERE guest_user_id = _user AND status IN ('pending', 'cancelled');

  DELETE FROM public.market_requests WHERE created_by = _user;
  -- ما سجّله موظف لعميل مكتبه سجلٌّ للمكتب؛ وما أرسله الزائر عن نفسه يُحذف.
  DELETE FROM public.unit_requests WHERE created_by = _user AND org_id IS DISTINCT FROM _org;
  DELETE FROM public.project_interests WHERE created_by = _user AND org_id IS DISTINCT FROM _org;

  -- ── د. جداول بلا مفتاح أجنبي على الحساب ──
  DELETE FROM public.rate_limits WHERE user_id = _user;
  DELETE FROM public.login_attempts WHERE lower(email) = _email;
  DELETE FROM public.org_invitations WHERE lower(email) = _email AND status = 'pending';
  DELETE FROM public.invitations WHERE lower(email) = _email AND status = 'pending';
  DELETE FROM public.hq_invitations WHERE lower(email) = _email;
  DELETE FROM public.tenant_invites WHERE lower(email) = _email AND used_at IS NULL;

  -- ── هـ. الملفات: صوره، وصور وحداته المحذوفة ومستنداتها، ومرفقات لم يعد طلب صيانة يشير إليها ──
  SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'name', o.name)), '[]'::jsonb)
  INTO _files
  FROM storage.objects o
  WHERE (o.bucket_id = 'avatars' AND split_part(o.name, '/', 1) = _user::text)
     OR (o.bucket_id = 'listing-media' AND o.name LIKE 'owners/' || _user::text || '/%')
     OR (o.bucket_id IN ('listing-media', 'unit-photos')
         AND split_part(o.name, '/', 1) = ANY(_del_units::text[]))
     OR (o.bucket_id = 'documents' AND split_part(o.name, '/', 1) = ANY(_del_props::text[]))
     OR (o.bucket_id = 'maintenance-media' AND split_part(o.name, '/', 1) = _user::text
         AND NOT EXISTS (SELECT 1 FROM public.maintenance_requests m
                         WHERE m.photo_path = o.name OR m.audio_path = o.name));

  -- ── و. الحذف: العقارات الخاصة ثم الحساب (والباقي يتبعه بالمفاتيح الأجنبية) ──
  DELETE FROM public.properties WHERE id = ANY(_del_props);
  DELETE FROM public.audit_log WHERE table_name = 'units' AND row_id = ANY(_del_units);
  DELETE FROM auth.users WHERE id = _user;
  DELETE FROM public.notifications WHERE user_id = _user;

  RETURN _files;
END $$;
REVOKE ALL ON FUNCTION public.delete_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_account(uuid) TO service_role;

-- ── 5. تحقّق بلا أي كتابة ───────────────────────────────────────────────────────────────────────
DO $$
DECLARE _bad text;
BEGIN
  IF has_function_privilege('authenticated', 'public.delete_account(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.delete_account(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'خطر: delete_account متاحة لغير الخادم';
  END IF;
  -- لا يبقى مفتاح CASCADE قديم (باسم آخر) على جدولين صارا لا يُمحيان مع الحساب.
  SELECT string_agg(conrelid::regclass::text, '، ') INTO _bad FROM pg_constraint
  WHERE contype = 'f' AND confrelid = 'auth.users'::regclass AND confdeltype <> 'n'
    AND conrelid IN ('public.management_agreements'::regclass, 'public.whatsapp_channels'::regclass);
  IF _bad IS NOT NULL THEN
    RAISE EXCEPTION 'حذف الحساب ما زال يمحو سجلات المكتب في: %', _bad;
  END IF;
  -- أي مفتاح جديد على auth.users بلا ON DELETE سيمنع حذف الحسابات.
  SELECT string_agg(conrelid::regclass::text, '، ') INTO _bad FROM pg_constraint
  WHERE contype = 'f' AND confrelid = 'auth.users'::regclass
    AND connamespace = 'public'::regnamespace AND confdeltype NOT IN ('c', 'n');
  IF _bad IS NOT NULL THEN
    RAISE EXCEPTION 'مفاتيح تمنع حذف الحساب: %', _bad;
  END IF;
  RAISE NOTICE 'ok: delete_account is service-only and no foreign key blocks it';
END $$;
