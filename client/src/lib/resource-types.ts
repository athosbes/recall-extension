// What each resource type is called, in one place.
//
// The stored value is the English identifier (`page`, `documentation`) and it
// never changes — it is in every record and every backup. What a person reads
// is a separate thing, and three surfaces need it: the type picker in the edit
// dialog, the type filter in the library, and the badge on every card. Those
// three used to disagree, and one of them showed the raw identifier.

import { t, type MessageKey } from "@/lib/i18n";
import type { ResourceType } from "@/types/memory";

/** Every type, in the order the pickers show them. */
export const RESOURCE_TYPES: { value: ResourceType; label: MessageKey }[] = [
  { value: "page", label: "typePage" },
  { value: "documentation", label: "typeDocumentation" },
  { value: "tool", label: "typeTool" },
  { value: "script", label: "typeScript" },
  { value: "document", label: "typeDocument" },
  { value: "note", label: "typeNote" },
];

const LABELS = new Map(RESOURCE_TYPES.map((entry) => [entry.value, entry.label]));

/**
 * The name of a type, in the browser's language.
 *
 * A record written by a future version — or hand-edited in a backup — can carry
 * a type this build does not know. Showing the stored value is then the honest
 * answer, and better than an empty badge.
 */
export function resourceTypeLabel(type: string): string {
  const key = LABELS.get(type as ResourceType);
  return key ? t(key) : type;
}
