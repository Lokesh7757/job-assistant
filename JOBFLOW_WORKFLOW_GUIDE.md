# JobFlow workflow guide

## Using the updated workspace

1. Open **CV Profiles** and enter the details from each corresponding resume. Select the verification checkbox only after checking those details against the PDF. Email drafts use verified details only.
2. Use **Discover Jobs** to review matching reasons and the separate job validation score. Existing profile skill lists remain the baseline until a profile has verified skills. Saving a profile refreshes affected rankings. Refreshing the job list retries interrupted updates. The recommended CV is shown separately from a previously selected CV or reviewed draft.
3. Choose **Track application** on a job to open its pipeline card. Move it through the available stages and save the details. Mark it Applied only after actually applying. A follow-up date is suggested after that transition using the configured number of weekdays. Holidays are not excluded. Dates can be edited.
4. Review the email and cover letter in the draft window before sending or scheduling. The cover letter is editable text for reuse. Provider acceptance does not confirm inbox delivery.
5. Review the pipeline timeline for changes and the dashboard for follow-ups. Existing jobs without pipeline history use their saved legacy status where applicable.

## Data and deployment

The Job record gains an optional pipeline object with a revision and timeline. A separate candidate profile collection stores manually entered details and verification dates. Local storage also supports these fields. Existing records remain readable without a backfill. Profile changes do not rewrite old drafts or historical applications. Recognized skill names are matched through the existing skill dictionary.

Before release, back up the database, review the new collection and indexes, and run the local tests. Run MongoDB integration tests only with a dedicated isolated database ending in `_test`. Verify the four CV PDFs and review a generated draft for each profile. Use a staging environment with email scheduling disabled for workflow checks. No deployment was performed as part of this work.

If a release needs to be reversed, restore the previous application version. The additional fields and collection can remain in place. Keep a backup of pipeline and profile details before any data restoration. Review scheduled events separately before restarting dispatch.

## Verification limits

Use **Review PDF text** to see possible skills, experience and project excerpts, and contact details. Extraction is advisory. Formatting may affect reading order, and scanned PDFs may have no extractable text. There is no OCR. Confirm details manually before saving them as verified. Existing drafts remain unchanged when profiles change.
