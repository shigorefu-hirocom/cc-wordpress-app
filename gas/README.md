# GAS deployment

GitHub Actions deploys this directory to Apps Script with `clasp push --force`.

Required repository secret:

- `CLASPRC_JSON`: contents of a valid local `~/.clasprc.json`

Target Apps Script project:

- `1CdriYl4LWNudAkRhQiPnLuROWdtJiBG6fUwBpojWx4bePfUQykC_VXWx`

Mail mode:

- By default, career center emails are sent to the test address `eduard@hsc.ac.jp`.
- After manual testing passes, set Apps Script property `USE_PRODUCTION_CAREER_CENTER_MAIL` to `true` to send to `syushoku@ucs-hiroshima.ac.jp`.
- Remove the property or set it to any value other than `true` to return to test mode.

Last deploy trigger: 2026-06-25 retry after Apps Script API enable

## Certificate receipt method

- Certificate notification emails include `受取方法` for paper, PDF or both. Missing legacy values are shown as `未指定`.
- Student acknowledgement instructions follow the selected method. PDF issuance and delivery remain a staff operation; this script does not generate certificate PDFs.
- Run `node --test tests/*.test.mjs` from the repository root. Tests use fake Gmail and spreadsheet services and never send real messages.

## Deployment preflight

`deploy-webapp.mjs` compares both the live Apps Script HEAD and the currently published version with the commit recorded in the published deployment description (`GitHub Actions <SHA>`) before writing any source. An explicit `GAS_BASE_REVISION` can be provided when the published commit has been verified independently. If remote edits differ or credentials are invalid, deployment stops before changes. Reconcile source differences before retrying; do not bypass the check. The existing deployment ID and Web App URL are preserved.
