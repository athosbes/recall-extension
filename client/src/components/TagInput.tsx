import { useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { t } from "@/lib/i18n";

interface TagInputProps {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
}

/** Editable list of short labels. Enter or comma commits, Backspace removes. */
export function TagInput({ value, onChange, placeholder }: TagInputProps) {
  const [draft, setDraft] = useState("");

  const commit = (raw: string) => {
    const tag = raw.trim().toLowerCase();
    if (tag && !value.includes(tag)) onChange([...value, tag]);
    setDraft("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commit(draft);
    } else if (event.key === "Backspace" && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-surface/50 p-2 min-h-[40px] focus-within:ring-1 focus-within:ring-ember-ink">
      {value.map((tag) => (
        <span
          key={tag}
          className="inline-flex items-center gap-1 rounded bg-wash px-2 py-0.5 text-xs text-moss-ink"
        >
          {tag}
          <button
            type="button"
            aria-label={t("tagRemove", tag)}
            className="rounded opacity-60 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
            onClick={() => onChange(value.filter((entry) => entry !== tag))}
          >
            <X size={11} />
          </button>
        </span>
      ))}
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => commit(draft)}
        placeholder={value.length ? "" : (placeholder ?? t("tagPlaceholder"))}
        className="flex-1 min-w-[80px] bg-transparent text-sm outline-none placeholder:text-ink-faint"
      />
    </div>
  );
}
