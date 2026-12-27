// The modules of FamilyLife and the kinds of document each one files. Every
// kind belongs to exactly one module; a document's module follows from its
// kind. Health keeps HealthFile's kind names unchanged (its "invoice" is a
// medical invoice or receipt, its "insurance" a health insurance document),
// so documents and tests carried over from HealthFile keep their meaning.

export const VISIBILITIES = ['owner', 'adults', 'family'];
export const ROLES = ['admin', 'adult', 'child'];

/**
 * id -> { visibility: the default for its documents, kinds: { kind: what it is, for the reader's prompt } }
 */
export const MODULES = {
  health: {
    visibility: 'owner',
    kinds: {
      lab_report: 'laboratory results',
      letter: "a doctor's visit or specialist letter, also when it lists measurements",
      prescription: 'a medical prescription',
      vaccination: 'a vaccination record',
      imaging_report: 'an imaging report (X-ray, ultrasound, CT, MRI)',
      discharge: 'a hospital discharge letter',
      invoice: 'a medical invoice or receipt (doctor, laboratory, pharmacy, hospital)',
      insurance: 'a health insurance policy or reimbursement statement',
    },
  },
  taxes: {
    visibility: 'adults',
    kinds: {
      tax_certificate: 'an income certificate from an employer or pension fund (CU, Lohnausweis, attestation fiscale)',
      tax_return: 'a tax return or its receipt (730, Redditi, déclaration d’impôts)',
      tax_payment: 'a tax payment form or receipt (F24, bulletin de versement)',
      tax_notice: 'a notice or assessment from a tax office',
    },
  },
  holidays: {
    visibility: 'family',
    kinds: {
      booking: 'a travel booking: flight, train, hotel, car hire, ferry',
    },
  },
  car: {
    visibility: 'adults',
    kinds: {
      car_insurance: 'a car insurance policy or renewal',
      car_tax: 'a car tax notice or receipt (bollo auto, vignette)',
      car_inspection: 'a vehicle inspection report or notice (revisione, expertise)',
      car_service: 'a car service or repair invoice',
    },
  },
  home: {
    visibility: 'adults',
    kinds: {
      utility_bill: 'an electricity, gas, water, phone or internet bill',
      home_contract: 'a rent, mortgage or home insurance contract or statement',
    },
  },
  school: {
    visibility: 'family',
    kinds: {
      school: 'a school report, notice, enrolment or fee',
    },
  },
  family: {
    visibility: 'adults',
    kinds: {
      identity_document: 'an identity document: passport, identity card, residence permit, driving licence',
      bank: 'a bank or card statement',
      contract: 'any other contract or policy',
      other: 'anything else',
    },
  },
};

export const KINDS = Object.values(MODULES).flatMap((m) => Object.keys(m.kinds));
export const MODULE_IDS = Object.keys(MODULES);

const kindToModule = Object.fromEntries(Object.entries(MODULES).flatMap(([id, m]) => Object.keys(m.kinds).map((k) => [k, id])));

/** The module a kind belongs to ('family' for an unknown kind). */
export function moduleOf(kind) {
  return kindToModule[kind] ?? 'family';
}

/** The default visibility of a document of this kind. */
export function defaultVisibility(kind) {
  return MODULES[moduleOf(kind)].visibility;
}

/** The kinds as the reader's prompt lists them: `"lab_report" (laboratory results), …`. */
export function kindsForPrompt() {
  return Object.values(MODULES)
    .flatMap((m) => Object.entries(m.kinds).map(([k, what]) => `"${k}" (${what})`))
    .join(', ');
}

/** What a date found in a document stands for. */
export const DATE_TYPES = ['due', 'appointment', 'expiry', 'travel', 'other'];
