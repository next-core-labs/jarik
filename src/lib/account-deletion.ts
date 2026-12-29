/** The word the person types to confirm deleting their account. */
export const DELETE_CONFIRM_WORD = "حذف";

/** Tolerates spaces and the tatweel some Arabic keyboards insert, nothing else. */
export function isDeleteConfirmed(typed: string): boolean {
  return typed.replace(/ـ/g, "").trim() === DELETE_CONFIRM_WORD;
}

// storage.remove() takes at most 1000 paths a call.
const REMOVE_LIMIT = 1000;

/** `delete_account` returns [{bucket, name}]; storage removes files one bucket at a time. */
export function groupByBucket(files: unknown): [bucket: string, names: string[]][] {
  const byBucket = new Map<string, string[]>();
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f?.bucket !== "string" || typeof f?.name !== "string") continue;
    byBucket.set(f.bucket, [...(byBucket.get(f.bucket) ?? []), f.name]);
  }
  return [...byBucket].flatMap(([bucket, names]) =>
    Array.from({ length: Math.ceil(names.length / REMOVE_LIMIT) }, (_, i): [string, string[]] => [
      bucket,
      names.slice(i * REMOVE_LIMIT, (i + 1) * REMOVE_LIMIT),
    ]),
  );
}
