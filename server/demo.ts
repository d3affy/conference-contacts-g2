import type { Candidate, EventInfo } from './types.ts';

export function demoProgram(origin: string) {
  const source = origin.replace(/\/$/, '') + '/demo-sources.html';
  const event: EventInfo = { id: 'beforehi-demo-program', name: 'Founders Forum — demo', detail: 'Synthetic BeforeHi programme',
    url: source, start: '', end: '', city: 'Demo', timezone: 'UTC' };
  const entries = [
    {id:'demo:mira',name:'Mira Lee',role:'Investor',company:'Harbor Seed',bio:'Seed investor in industrial technology.',
      quote:'Mira Lee, investor at Harbor Seed, speaks about seed investment in industrial technology.'},
    {id:'demo:alex',name:'Alex Rivera',role:'Founder',company:'Northline Robotics',bio:'Builds robots for industrial inspection.',
      quote:'Alex Rivera is founder of Northline Robotics, which builds robots for industrial inspection.'},
    {id:'demo:jordan',name:'Jordan Park',role:'Engineer',company:'Cedar Labs',bio:'Works on fleet integration and applied robotics.',
      quote:'Jordan Park, engineer at Cedar Labs, presents a talk on fleet integration.'},
  ];
  const roster: Candidate[] = entries.map(({quote,...person}) => ({ ...person, socials:{}, place:'', locationSource:'',
    attendance:'speaker', sources:[{url:source,label:'Demo programme (fictional)',quote}] }));
  return {event,roster};
}
