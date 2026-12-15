import { DatabaseSync } from 'node:sqlite';
import { sales, seed } from './orders.mjs';

// The agent times the queries, not the one-time creation of 600,000 orders.
const db = new DatabaseSync(':memory:');
seed(db);
export const before = () => sales(db, 'before');
export const after = () => sales(db, 'after');
