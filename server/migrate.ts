import { database,migrate } from './db.ts';

const db=database();
try {
  await migrate(db);
  console.log('BeforeHi migrations applied.');
} finally { await db.end(); }
