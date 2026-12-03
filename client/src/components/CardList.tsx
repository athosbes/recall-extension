// The list of cards, as a thing the keyboard can walk.
//
// It is a plain container with one key handler, deliberately: no `role="list"`
// over a set of `<article>` elements, no roving `tabindex`. The cards are
// already announced as articles with a heading each, and every control inside
// one is a real button, so the only thing missing was a way to pass a whole
// card in one press.
//
// The handler acts only when the focus is on a card title. Arrows pressed in
// the search box, in a filter or inside a card's own actions keep the meaning
// the browser gives them — stealing those would break text selection and the
// select menus above the list.

import { useRef } from "react";
import { CARD_TITLE_ATTRIBUTE, nextFocusIndex } from "@/lib/list-focus";

interface CardListProps {
  children: React.ReactNode;
  className?: string;
}

export function CardList({ children, className = "space-y-6" }: CardListProps) {
  const container = useRef<HTMLDivElement>(null);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const root = container.current;
    if (!root) return;

    const titles = Array.from(root.querySelectorAll<HTMLElement>(`[${CARD_TITLE_ATTRIBUTE}]`));
    const current = titles.indexOf(document.activeElement as HTMLElement);
    if (current === -1) return;

    const next = nextFocusIndex(event.key, current, titles.length);
    if (next === null) return;

    event.preventDefault();
    titles[next].focus();
  };

  return (
    <div ref={container} className={className} onKeyDown={handleKeyDown}>
      {children}
    </div>
  );
}
