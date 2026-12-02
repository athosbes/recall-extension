import { useEffect, useState } from "react";
import { imageObjectUrl } from "@/lib/image";
import { repository } from "@/lib/memory";

/**
 * The URL for one resource's screenshot, loaded while the card showing it is on
 * screen and revoked when it leaves.
 *
 * `present` comes from the set of ids that have an image, so a card without one
 * issues no read at all — which is what makes a page of twenty-five cards cost
 * twenty-five reads at most instead of always.
 *
 * The revoke is the part that matters. An object URL keeps its bytes alive for
 * as long as the document does, so a library someone scrolls through would end
 * up holding every screenshot it had ever drawn — the problem this split was
 * made to solve, rebuilt one card at a time.
 */
export function useScreenshot(id: string, present: boolean): string | undefined {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    if (!present) {
      setUrl(undefined);
      return;
    }

    let objectUrl: string | undefined;
    let cancelled = false;

    void repository
      .getScreenshot(id)
      .then((image) => {
        if (cancelled || !image) return;
        objectUrl = imageObjectUrl(image);
        setUrl(objectUrl);
      })
      .catch((cause) => console.error("[Recall] Could not read a screenshot:", cause));

    return () => {
      cancelled = true;
      setUrl(undefined);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, present]);

  return url;
}
