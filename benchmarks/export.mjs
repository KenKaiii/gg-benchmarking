import { exportOrders, openOrders } from './orders.mjs';

const [source, target, version] = process.argv.slice(2);
const db = openOrders(source);
exportOrders(db, target, version);
db.close();
