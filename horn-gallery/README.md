# Goal horn gallery

Short goal horns that players cut from their own songs in the Garage's Horn Studio and saved to their account.

This folder is written automatically by the **Goal horn gallery sync** GitHub Action (`.github/workflows/horn-gallery.yml`), so don't edit it by hand. The game reads it back through `/api/horns`.

- `index.json` lists each clip: name, uploader display name, length, and whether it's listed in the public gallery. Owners are stored as one-way keys, never account ids or emails.
- `clips/` holds the audio, at most 8.5 seconds and 640 KB each.

To take a clip down, delete its entry from `index.json` and its file from `clips/`.
