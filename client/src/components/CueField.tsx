// "When would you want this back?", in both forms that ask it.
//
// It owns the text rather than reading it back out of the record, and that is
// the whole reason it exists. The record stores an array of cues and the box
// holds lines, so the parse has to drop blank lines and trim — and a parse that
// trims cannot be the source of what is on screen. Spelling the field as
// `value={formatCues(record.whenToRemember)}` meant every keystroke went
// out through the trim and came back without the space just typed: "next time"
// arrived in the store as "nexttime" and the field could not be used at all.
//
// So the text typed is the text shown, the record gets the parse, and a
// different record gets a different `key` from the caller — which is what
// reinitializes the box, since nothing here reads the record a second time.

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { formatCues, parseCues } from "@/lib/capture";
import { t } from "@/lib/i18n";

interface CueFieldProps {
  id: string;
  /** The cues as stored. Read once, when this field is mounted. */
  value: string[];
  onChange: (cues: string[]) => void;
  /** A box for several, rather than a line for one. */
  multiline?: boolean;
  hint?: string;
}

/** The question, for the two forms that ask it and for the tests that find it. */
export const cueLabel = () => t("cueLabel");

export function CueField({ id, value, onChange, multiline = false, hint }: CueFieldProps) {
  const [text, setText] = useState(() => formatCues(value));

  const handle = (next: string) => {
    setText(next);
    onChange(parseCues(next));
  };

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{cueLabel()}</Label>
      {multiline ? (
        <Textarea
          id={id}
          value={text}
          onChange={(event) => handle(event.target.value)}
          className="h-20 border-line bg-surface/60"
          placeholder={t("cuePlaceholder")}
        />
      ) : (
        <Input
          id={id}
          value={text}
          onChange={(event) => handle(event.target.value)}
          className="border-line bg-surface/50 placeholder:text-ink-faint"
          placeholder={t("cuePlaceholder")}
        />
      )}
      {hint && <p className="text-[10px] text-ink-faint">{hint}</p>}
    </div>
  );
}
