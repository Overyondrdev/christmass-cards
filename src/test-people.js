// The fictional people who exist on STAGING only (https://staging-cards.overyondrdev.com). The staging reset
// (src/staging.js) creates them with these roles, the test sign-in accepts only them, and the end-to-end tests (e2e/)
// act as them. They are not real people and have no Google accounts, so they can never sign in to the live app.
// Plain JS so the Node scripts and the tests can import it too.

/** @type {Record<string, { email: string, name: string, role: 'owner' | 'admin' | null, department: string }>} */
export const TEST_PEOPLE = {
  owner: { email: 'olivia.owner@overyondr.com', name: 'Olivia Owner', role: 'owner', department: 'Operations' },
  admin: { email: 'casey.cardteam@overyondr.com', name: 'Casey Cardteam', role: 'admin', department: 'Operations' },
  sam: { email: 'sam.staff@overyondr.com', name: 'Sam Staff', role: null, department: 'Commercial' },
  jo: { email: 'jo.sales@overyondr.com', name: 'Jo Sales', role: null, department: 'Education' },
  kai: { email: 'kai.events@overyondr.com', name: 'Kai Events', role: null, department: 'Entertainment' },
};

export const TEST_EMAILS = Object.values(TEST_PEOPLE).map((p) => p.email);

// Fictional clients for staging (seeded by POST /__staging/reset with {"seed": true}). Organisation names are made up;
// the addresses are well-known public buildings so the address check behaves realistically, and the emails use the
// reserved .example domain (they can never reach anyone). Charlie has no email on purpose. Never real client data.
export const TEST_CLIENTS = [
  { by: 'sam', name: 'Avery Example', email: 'avery@northwind.example', company: 'Northwind Learning', title: 'Head of IT', line1: '1600 Pennsylvania Ave NW', city: 'Washington', region: 'DC', postal_code: '20500', country: 'US', status: 'verified', department: 'Commercial' },
  { by: 'sam', name: 'Blake Sample', email: 'blake@contoso.example', company: 'Contoso Arena', title: '', line1: '4 Pennsylvania Plaza', city: 'New York', region: 'NY', postal_code: '10001', country: 'US', status: 'needs_review', department: 'Commercial', issue: 'We couldn’t find this street number.' },
  { by: 'sam', name: 'Charlie Placeholder', company: 'Fabrikam Schools', title: 'Principal', line1: '10 Downing Street', city: 'London', region: '', postal_code: 'SW1A 2AA', country: 'GB', status: 'unverified', department: 'Education' },
  { by: 'jo', name: 'Dana Fictional', email: 'dana@tailspin.example', company: 'Tailspin Academy', title: '', line1: '350 Fifth Avenue', city: 'New York', region: 'NY', postal_code: '10118', country: 'US', status: 'needs_review', department: 'Education', issue: 'The postal code doesn’t match the city.' },
  { by: 'jo', name: 'Emery Test', email: 'emery@wingtip.example', company: 'Wingtip Events', title: 'Producer', line1: '1 Infinite Loop', city: 'Cupertino', region: 'CA', postal_code: '95014', country: 'US', status: 'reviewed', department: 'Education' },
  { by: 'kai', name: 'Finley Demo', email: 'finley@adventure-works.example', company: 'Adventure Works Live', title: '', line1: 'Paseo de la Reforma 505', city: 'Ciudad de México', region: 'CMX', postal_code: '06500', country: 'MX', status: 'verified', department: 'Entertainment' },
  { by: 'kai', name: 'Gray Archived', email: 'gray@proseware.example', company: 'Proseware Studios', title: '', line1: '1 Hacker Way', city: 'Menlo Park', region: 'CA', postal_code: '94025', country: 'US', status: 'verified', department: 'Entertainment', archived: true },
];
