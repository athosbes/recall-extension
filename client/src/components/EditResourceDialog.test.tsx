import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditResourceDialog } from "./EditResourceDialog";
import { buildCorpus } from "@/lib/relatedness";
import { makeResource } from "@/test/resources";
import type { MemoryResource } from "@/types/memory";

const library = [
  makeResource({ id: "res_a", name: "Playwright", tags: ["testing"], domain: "playwright.dev" }),
  makeResource({ id: "res_b", name: "Vitest", tags: ["testing"], domain: "vitest.dev" }),
  makeResource({ id: "res_c", name: "Postgres rows", tags: ["database"], domain: "postgresql.org" }),
];

type Save = (resource: MemoryResource, links: Set<string>) => Promise<boolean>;

function openDialog(options: { resource?: MemoryResource; linkedIds?: string[]; onSave?: Save } = {}) {
  const resource = options.resource ?? library[0];
  const onClose = vi.fn();
  const onSave = options.onSave ?? vi.fn(async () => true);

  render(
    <EditResourceDialog
      resource={resource}
      resources={library}
      collections={[]}
      corpus={buildCorpus(library)}
      linkedIds={new Set(options.linkedIds ?? [])}
      onClose={onClose}
      onSave={onSave}
    />,
  );
  return { onClose, onSave, resource };
}

/** The names in the "Linked pages" list, which is the staged set made visible. */
const stagedLinks = () =>
  screen
    .queryAllByRole("button", { name: /^Unlink / })
    .map((button) => button.getAttribute("aria-label")?.replace("Unlink ", ""));

async function stage(name: string) {
  const acting = userEvent.setup();
  await acting.type(screen.getByLabelText("Linked pages"), name);
  await acting.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
}

describe("EditResourceDialog's staged links", () => {
  it("searches the whole library, not only what Recall would suggest", async () => {
    openDialog();
    const acting = userEvent.setup();

    // Nothing about "Postgres rows" relates it to Playwright; being able to
    // link two pages Recall would never suggest is the point of the picker.
    await acting.type(screen.getByLabelText("Linked pages"), "postgres");

    expect(await screen.findByRole("button", { name: /^Postgres rows/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Vitest/ })).toBeNull();
  });

  it("says when nothing in the library matches", async () => {
    openDialog();
    const acting = userEvent.setup();

    await acting.type(screen.getByLabelText("Linked pages"), "kubernetes");

    expect(await screen.findByText("Nothing else matches “kubernetes”.")).toBeTruthy();
  });

  it("stages a link without saving anything", async () => {
    const { onSave } = openDialog();

    await stage("Vitest");

    expect(stagedLinks()).toEqual(["Vitest"]);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("takes a staged link back off the list", async () => {
    openDialog({ linkedIds: ["res_b"] });

    expect(stagedLinks()).toEqual(["Vitest"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "Unlink Vitest" }));

    expect(stagedLinks()).toEqual([]);
  });

  it("drops a staged page out of the candidates, so it cannot be linked twice", async () => {
    openDialog();

    await stage("Vitest");
    await userEvent.setup().type(screen.getByLabelText("Linked pages"), "vitest");

    expect(await screen.findByText("Nothing else matches “vitest”.")).toBeTruthy();
  });

  /**
   * Link changes are staged like every other field, so Cancel discards them.
   *
   * They used to be written the moment you clicked, which made Cancel a lie
   * about the half of the dialog nobody thinks to check — the name you typed
   * came back, and the link you added stayed.
   */
  it("discards everything staged when you cancel", async () => {
    const { onClose, onSave } = openDialog();
    const acting = userEvent.setup();

    await acting.type(screen.getByLabelText("Name"), " (docs)");
    await stage("Vitest");
    await acting.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  // One Save, carrying the fields and the links together: a partial commit is
  // what left a record edited and its links not, or the other way round.
  it("commits the fields and the links in one save", async () => {
    const onSave = vi.fn(async () => true);
    const { onClose } = openDialog({ onSave, linkedIds: ["res_c"] });
    const acting = userEvent.setup();

    await acting.type(screen.getByLabelText("Notes"), "the one about shadow DOM");
    await stage("Vitest");
    await acting.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const [saved, links] = onSave.mock.calls[0] as unknown as [MemoryResource, Set<string>];
    expect(saved.notes).toBe("the one about shadow DOM");
    // Reviewed from here on: these fields have now been in front of someone who
    // could change them, whoever typed them first.
    expect(saved.reviewed).toBe(true);
    expect([...links].sort()).toEqual(["res_b", "res_c"]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  /**
   * Staying open on a refusal keeps the dialog's own promise: Cancel discards
   * your edits and nothing else does. A save that failed and closed anyway took
   * the edit with it.
   */
  it("stays open with the edit intact when the save is refused", async () => {
    const onSave = vi.fn(async () => false);
    const { onClose } = openDialog({ onSave });
    const acting = userEvent.setup();

    await acting.type(screen.getByLabelText("Notes"), "worth keeping");
    await stage("Vitest");
    await acting.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("worth keeping");
    expect(stagedLinks()).toEqual(["Vitest"]);
  });

  it("refuses to save a resource with no name", async () => {
    const onSave = vi.fn(async () => true);
    openDialog({ onSave });
    const acting = userEvent.setup();

    await acting.clear(screen.getByLabelText("Name"));
    await acting.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSave).not.toHaveBeenCalled();
  });

  it("offers what Recall already thinks is related when the box is empty", async () => {
    openDialog({ resource: library[1] });

    const suggestions = screen.getByText("Suggested").closest("ul");
    // Playwright and Vitest share the "testing" tag; Postgres shares nothing.
    expect(within(suggestions as HTMLElement).getByRole("button", { name: /^Playwright/ })).toBeTruthy();
  });
});
