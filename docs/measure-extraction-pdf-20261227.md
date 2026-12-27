# Extraction on the synthetic corpus (PDF input)

Reader: `qwen35-4b`, 2026-12-27, 23 documents read, 0 failed. One run.

| Field | Right | Of | Share |
| --- | --- | --- | --- |
| kind | 23 | 23 | 100 % |
| date | 23 | 23 | 100 % |
| person (printed name) | 23 | 23 | 100 % |
| issuer | 22 | 23 | 96 % |
| lab values found (by name) | 170 | 170 | 100 % |
| lab values exact (number) | 170 | 170 | 100 % |
| unit as printed | 170 | 170 | 100 % |
| wrong numbers flagged as impossible in review | 0 | 0 | - |
| documents with wrong numbers where review shows the shifted-rows warning | 0 | 0 | - |
| reference range as printed | 170 | 170 | 100 % |
| flag (H/L/none) | 170 | 170 | 100 % |
| extra values (not in the truth) | 1 | | |
| medications found | 9 | 10 | 90 % |
| time per document (mean) | 13.0 s | | |

## Per document

| document | kind | date | person | issuer | values exact | found | extra | s | misses |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| marco-lab-2024-09-03 | ✓ | ✓ | ✓ | ✓ | 20/20 | 20/20 | 0 | 18.3 |  |
| marco-lab-2025-03-03 | ✓ | ✓ | ✓ | ✓ | 17/17 | 17/17 | 0 | 21.6 |  |
| marco-lab-2025-09-05 | ✓ | ✓ | ✓ | ✓ | 20/20 | 20/20 | 0 | 26.8 |  |
| marco-lab-2026-03-02 | ✓ | ✓ | ✓ | ✓ | 17/17 | 17/17 | 0 | 21.3 |  |
| marco-lab-2026-09-01 | ✓ | ✓ | ✓ | ✓ | 20/20 | 20/20 | 0 | 26.8 |  |
| marco-cardio-2025-10 | ✓ | ✓ | ✓ | ✓ | 3/3 | 3/3 | 1 | 9.1 |  |
| marco-ricetta-2025-10 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 6.2 | medication Vitamina D3 gocce (missing; read: Atorvastatina, Vitamin D3 gocce) |
| marco-fattura-lab-2024-09 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 5.0 |  |
| marco-fattura-farmacia-2025-10 | ✓ | ✓ | ✓ | ✗ | 0/0 | 0/0 | 0 | 6.9 | issuer: Farmacia Esempolare ≠ Farmacia Esemplare |
| marco-polizza-2026 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 7.3 |  |
| giulia-lab-2024-11-03 | ✓ | ✓ | ✓ | ✓ | 11/11 | 11/11 | 0 | 16.9 |  |
| giulia-lab-2025-11-01 | ✓ | ✓ | ✓ | ✓ | 11/11 | 11/11 | 0 | 12.2 |  |
| giulia-lab-2026-11-02 | ✓ | ✓ | ✓ | ✓ | 11/11 | 11/11 | 0 | 16.9 |  |
| tommaso-pediatra-2024-10-05 | ✓ | ✓ | ✓ | ✓ | 2/2 | 2/2 | 0 | 8.8 |  |
| tommaso-pediatra-2025-10-07 | ✓ | ✓ | ✓ | ✓ | 2/2 | 2/2 | 0 | 8.9 |  |
| tommaso-pediatra-2026-10-07 | ✓ | ✓ | ✓ | ✓ | 2/2 | 2/2 | 0 | 8.8 |  |
| tommaso-vaccinazioni | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 7.3 |  |
| adele-dimissione-2025-06-28 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 11.0 |  |
| adele-fattura-ospedale-2025-07-23 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 6.3 |  |
| adele-rx-ginocchio-2026-01 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 6.9 |  |
| adele-lab-2024-12-02 | ✓ | ✓ | ✓ | ✓ | 17/17 | 17/17 | 0 | 16.5 |  |
| adele-lab-2025-12-06 | ✓ | ✓ | ✓ | ✓ | 17/17 | 17/17 | 0 | 22.8 |  |
| adele-ricetta-2025-07-08 | ✓ | ✓ | ✓ | ✓ | 0/0 | 0/0 | 0 | 6.5 |  |
