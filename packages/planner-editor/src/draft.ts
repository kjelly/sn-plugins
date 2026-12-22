import type { Fields } from "./calendar";

// A panel edit keeps the value the note had when typing began, so a remote
// change to the same field is reported instead of silently overwritten.
export type Draft = { values: Fields; base: Fields };

export function typed<T extends Draft>(
  draft: T,
  current: Fields,
  name: string,
  value: string,
): T {
  return {
    ...draft,
    values: { ...draft.values, [name]: value },
    base: { ...draft.base, [name]: draft.base[name] ?? current[name] ?? "" },
  };
}
export function drop<T extends Draft>(draft: T, name: string): T {
  const values = { ...draft.values };
  const base = { ...draft.base };
  delete values[name];
  delete base[name];
  return { ...draft, values, base };
}
export function merged(current: Fields, draft: Draft) {
  return {
    values: { ...current, ...draft.values },
    conflicts: Object.keys(draft.values).filter(
      (k) =>
        draft.values[k] !== (current[k] ?? "") &&
        (draft.base[k] ?? "") !== (current[k] ?? ""),
    ),
  };
}
// Drafts belong to the note, not to one mounted form: key each record so
// selecting another goal, week or rule and returning restores what was typed.
export function withDraft<T>(
  drafts: Record<string, T> | undefined,
  key: string,
  draft?: T,
) {
  const next = { ...drafts };
  if (draft) next[key] = draft;
  else delete next[key];
  return Object.keys(next).length ? next : undefined;
}
export const trimmed = (fields: Fields, keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, (fields[k] ?? "").trim()]));
