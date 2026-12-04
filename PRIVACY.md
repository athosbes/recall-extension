# Privacy policy

**Recall collects nothing, sends nothing, and has nowhere to send it to.**

Last updated: 2026-12-04. This is the policy for the Recall browser extension, at
every version published from this repository.

## The short version

Recall has no server. There is no account to create, no telemetry, no crash reporting,
no analytics, and no network request of any kind — the extension's own manifest
declares `connect-src 'none'`, which means the browser itself refuses to let any code
in Recall open a connection. That is not a promise about intent; it is a restriction
the platform enforces whether the code tries or not.

Everything Recall knows is in your browser profile, on your computer. Nobody else can
read it, the author of Recall included.

## What is stored, and where

| What                                                                                   | Where                                               |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Saved pages: title, URL, description, type, tags, concepts, your notes, your own cues  | IndexedDB in your browser profile                   |
| Screenshots you choose to attach                                                       | IndexedDB, in a store of their own                  |
| The readable text of a page, **only** if you turn on "Store the text of the page"      | IndexedDB, in a store of its own                    |
| Collections, relationships between saved pages, and which pages you opened from Recall | IndexedDB                                           |
| Your preferences, and the backup reminder's counters                                   | `storage.local`, which is also in your own profile  |
| A screenshot crop waiting for the popup to collect it                                  | `storage.session`, which the browser clears on exit |

None of it is sent anywhere. You can verify that for yourself in two ways: open the
browser's Network tab with Recall running, or read `client/src/` in this repository,
which contains no `fetch`, no `XMLHttpRequest`, and no `WebSocket`.

## What leaves your computer, and when

Only when you ask, and only to your own disk:

- **An export you click.** "Export full backup" writes a JSON file to your downloads
  folder. It is unencrypted and contains everything above — notes, screenshots, and
  the text of pages if you turned that on.
- **A scheduled backup you turned on.** The same file, written once a day, to a
  **Recall backups** folder under your downloads directory. Off until you turn it on.

A file in your downloads folder is readable by anything that can read that folder,
which on a typical machine includes backup software and sync clients. That is the trade
for a copy of your library that outlives the browser profile, and it is why the setting
is off by default and says so where you turn it on.

## Permissions, and what each one is actually used for

Recall asks for the narrowest set that makes its features work. It declares **no host
permissions**, so it has no standing access to any site.

| Permission      | What Recall does with it                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `activeTab`     | Read the title, URL and page metadata of the one tab you are capturing, at the moment you invoke Recall on it |
| `scripting`     | Inject the metadata reader into that one tab, on demand. No content script is registered against any site     |
| `storage`       | Keep your preferences and the backup reminder's counters                                                      |
| `contextMenus`  | Add the right-click "save this" and "search Recall" entries                                                   |
| `alarms`        | Run the periodic "you have not backed up in a while" check, and the daily backup if you turned it on          |
| `notifications` | Show those reminders                                                                                          |

Two permissions are **optional** and are requested at the moment you use the feature,
not at install:

| Permission  | What Recall does with it                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bookmarks` | Read your bookmark tree once, when you run the bookmark import. Given back when the import ends                                                      |
| `downloads` | Write the daily backup file and delete the older ones Recall itself wrote. Kept while that setting is on, because the export runs while you are away |

## The text of the page

**Store the text of the page** is off by default. With it on, a capture also keeps up to
20 KB of the page's readable text so that search can find a paragraph you remember.

This is the one setting worth reading about before turning it on, for the reason the
extension states beside the switch: on a page behind a login, one paragraph becomes the
whole of it — a message, a figure from a dashboard, a line of a private document. That
text is stored unencrypted in your profile like everything else, and it travels in every
backup you export from then on. The text is never shown back to you, never used to
suggest tags, and never leaves the device; it exists so that search can read it.

Turning the setting off stops the next capture. The settings page also says how many
pages are carrying their text and offers to forget all of it.

## Children

Recall is not directed at children and collects nothing from anyone.

## Changes to this policy

Changes are commits in this repository, so the history of this file is the history of
the policy. A version that collected or transmitted anything would be a different
product and would say so here before it shipped.

## Contact

Open an issue at <https://github.com/athosbes/recall-extension/issues>.
