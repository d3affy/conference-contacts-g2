import type { Conference, Person } from './domain';

// Fictional events, companies and people used throughout the offline demo.
export const conferences: (Conference & { people: Person[] })[] = [
  {
    id: 'founders',
    name: 'Founders Forum',
    detail: 'Startups and venture capital',
    people: [
      { id: 'founders-anna', name: 'Anna Levina', role: 'Investor', company: 'Northline', reason: 'Looking for fintech teams at the seed stage.', place: '14:00 · Hall A', opener: 'Which fintech metrics do you check first?', locationSource: 'Program', socials: { telegram: 'anna_northline', x: 'annalevina' } },
      { id: 'founders-mark', name: 'Mark Volkov', role: 'CTO', company: 'Ledger Bay', reason: 'Launched a wallet for small businesses.', place: '14:30 · Booth B2', opener: 'What was the hardest part of launching the wallet?', locationSource: 'Booth map', socials: { telegram: 'mark_ledger', linkedin: 'mark-volkov' } },
      { id: 'founders-lina', name: 'Lina Chen', role: 'Founder', company: 'Orbit Desk', reason: 'Took a B2B product to market in Asia.', place: '15:00 · Hall B', opener: 'How did you adapt the B2B product for Asia?', locationSource: 'Program', socials: {} },
    ],
  },
  {
    id: 'dev',
    name: 'Dev Systems Day',
    detail: 'Infrastructure and developer tools',
    people: [
      { id: 'dev-ilya', name: 'Ilya Kim', role: 'Engineer', company: 'Gridlane', reason: 'Cut monorepo build times.', place: '11:00 · Hall B', opener: 'Which optimization sped up your builds the most?', locationSource: 'Program', socials: { x: 'ilya_kim', linkedin: 'ilya-kim' } },
      { id: 'dev-mira', name: 'Mira Lee', role: 'Tech Lead', company: 'Runbook', reason: 'Building monitoring for small teams.', place: '12:30 · Booth A3', opener: 'Which monitoring signals matter most to a small team?', locationSource: 'Booth map', socials: { telegram: 'mira_runbook', x: 'mirali', linkedin: 'mira-li' } },
      { id: 'dev-pavel', name: 'Pavel Miron', role: 'Architect', company: 'Flux Yard', reason: 'Moved a payment service to Kubernetes.', place: '15:00 · Hall A', opener: 'What convinced you to move payments to Kubernetes?', locationSource: 'Program', socials: { telegram: 'pavel_flux' } },
    ],
  },
  {
    id: 'product',
    name: 'Product Assembly',
    detail: 'Product, design, and research',
    people: [
      { id: 'product-vera', name: 'Vera Lan', role: 'Designer', company: 'Index Lab', reason: 'Testing interfaces for smart glasses.', place: '10:30 · Booth C1', opener: 'How do you test an interface right on the glasses?', locationSource: 'Booth map', socials: { telegram: 'vera_index' } },
      { id: 'product-denis', name: 'Denis Titov', role: 'Product Manager', company: 'Pilot Room', reason: 'Running first pilots with B2B clients.', place: '12:00 · Hall C', opener: 'What result do you need to continue a B2B pilot?', locationSource: 'Program', socials: { x: 'denis_titov', linkedin: 'denis-titov' } },
      { id: 'product-maya', name: 'Maya Yun', role: 'Analyst', company: 'Fieldnote', reason: 'Measuring retention in mobile products.', place: '16:00 · Hall A', opener: 'How do you tell healthy retention from a fluke?', locationSource: 'Program', socials: { telegram: 'maya_fieldnote', linkedin: 'maya-yun' } },
    ],
  },
];
