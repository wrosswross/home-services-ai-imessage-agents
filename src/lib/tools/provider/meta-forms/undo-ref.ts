// The Undo on a form fix card carries the fix Village logged, so
// undo_lead_form_fix takes back exactly that change; the model never rebuilds
// a prior state from the chat. Village refuses if the form moved on since.

const TAG = /\[form-fix-undo:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;

export function encodeFormFixUndoRef(fixId: string): string {
  return `[form-fix-undo:${fixId}]`;
}

/** The fix id inside a message or tool input, or null. */
export function decodeFormFixUndoRef(text: string): string | null {
  return TAG.exec(text)?.[1]?.toLowerCase() ?? null;
}
