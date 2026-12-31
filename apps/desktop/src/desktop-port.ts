import { app } from 'electron';

// Server auth and OAuth read YG_PORT at module load. TARKON listens on 47100.
if (app.isPackaged && !process.env.YG_PORT) process.env.YG_PORT = '47101';
