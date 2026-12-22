// Client-safe: the "Check questions" picker's choices, with no server or Node
// imports, so the connect page can use them (form-match.ts needs node:crypto).

/** What a person can pick for a question in the picker. */
export const PICKER_TARGETS = ["service", "address", "timing", "note", "skip"] as const;
export type PickerTarget = (typeof PICKER_TARGETS)[number];
