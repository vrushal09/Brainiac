/** An install made before the rename keeps its settings folder. Imported first, before anything reads it. */
import { app } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { aliasOldEnv } from '@brainiac/domain';

aliasOldEnv(process.env);
const old = join(app.getPath('appData'), '@yg', 'desktop');
if (existsSync(old)) app.setPath('userData', old);
