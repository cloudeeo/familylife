# Measurements

Home server omen01: RTX 3060 12 GB, `qvac serve` (CLI 0.22, SDK 0.26). The
Health module's earlier measurements are HealthFile's: see
[docs/HEALTH.md](docs/HEALTH.md).

## 1. The reader with the FamilyLife prompt, on HealthFile's corpus (27 December 2026)

**Question.** FamilyLife's reader prompt lists the kinds of every module
(health, taxes, holidays, car, home, school, family), not just the health
kinds, and also asks for the dates a document asks the family to act on. Does
that cost anything on the health documents HealthFile read well?

**Setup.**
- Model: `qwen35-4b` (Qwen3.5-4B with its projector) on the GPU, temperature 0.
- Corpus: the 23 synthetic PDFs of the fictional family, Italian and French.
- Scoring: [scripts/measure-extraction.mjs](scripts/measure-extraction.mjs)
  against the same ground truth as HealthFile's run of 24 November 2026.
- A temporary instance with sign-in off; the documents were deleted after
  reading.

Each column is one run.

| Field | HealthFile prompt, 24 Nov | FamilyLife prompt, first version | FamilyLife prompt, final |
| --- | --- | --- | --- |
| kind | 23/23 | 23/23 | 23/23 |
| date | 23/23 | 22/23 | 23/23 |
| person (printed name) | 23/23 | 23/23 | 23/23 |
| issuer | 22/23 | 22/23 | 22/23 |
| lab values exact (number, unit, range, flag) | 170/170 | 170/170 | 170/170 |
| extra values (not in the truth) | 3 | 1 | 1 |
| medications found | 8/10 | 9/10 | 9/10 |
| time per document (mean) | 15.1 s | 13.4 s | 13.0 s |

**What happened.**
- With the first version of the prompt, the vaccination record got the date
  of its first vaccination (2014-08-21) instead of the certificate's
  (2018-07-30). Reading that page again gave the same answer, as expected at
  temperature 0: the wider prompt caused it.
- One added rule ("for a vaccination record the date is the date it was
  issued, or else its most recent vaccination") fixed it. The whole corpus,
  read again with that rule, matched or beat HealthFile on every field.
- The health insurance policy stayed `insurance`, although the prompt now
  also offers `car_insurance`, `home_contract` and `contract`.
- The remaining misses are the same as in HealthFile's run, or close to them:
  - one pharmacy name with a letter wrong ("Esempolare");
  - one medication merged into another line of the prescription.

**Dates.** The ground truth has no field for the new dates, so they are not
scored here. Three pages read by hand:
- the policy's cancellation deadline: "30 novembre" with no year, given as
  2026-11-30;
- the hospital invoice's due date: 2025-08-22;
- the vaccination record: no dates to act on, correctly.

A scored measurement needs a corpus with bills, bookings and tax forms. It
comes with M1.

**Limits.**
- One run per column.
- PDFs only: the photos were not read again.
- The time per document depends on what else the GPU was doing. The
  difference from November is within what that changes.

Full report: [docs/measure-extraction-pdf-20261227.md](docs/measure-extraction-pdf-20261227.md).
