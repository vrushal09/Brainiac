/**
 * With Firebase the database is team.db, so what was already on this PC stays in yg.db. This has to be decided before
 * anything opens the database, and parts of the server open it as soon as they are imported: import this first.
 */
import { join } from 'node:path';
import { dataDir } from '@yg/localdb/admin';
import { cloudConfig } from './config.js';

if (cloudConfig().firebase) process.env.YG_DB_FILE ??= join(dataDir(), 'team.db');
