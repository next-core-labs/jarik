import { createServerFn } from "@tanstack/react-start";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { groupByBucket } from "@/lib/account-deletion";
import type { ServerCtx } from "@/lib/server-context";

/**
 * صاحب الحساب يحذف حسابه نهائيًا (شرط Apple 5.1.1(v)). لا يقبل معرّفًا من المتصفح: يُحذف صاحب الجلسة
 * نفسه دائمًا. ما يُحذف وما يبقى مكتوب في 20261230100000_account_deletion.sql.
 */
export const deleteMyAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ctx = context as unknown as ServerCtx;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: files, error } = await supabaseAdmin.rpc("delete_account", { _user: ctx.userId });
    if (error) throw new Error(error.message);

    // The account is already gone, so a storage failure must not read as "deletion failed".
    for (const [bucket, names] of groupByBucket(files)) {
      const { error: storageError } = await supabaseAdmin.storage.from(bucket).remove(names);
      if (storageError) {
        console.error(
          `[account] ${names.length} file(s) left in "${bucket}" after deleting ${ctx.userId}`,
          storageError.message,
        );
      }
    }
    return { ok: true };
  });
