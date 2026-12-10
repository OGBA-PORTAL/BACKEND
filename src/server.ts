import app from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { purgeExpiredSnapshots } from './services/proctor.service.js';

const PORT = env.PORT;

const SIX_HOURS = 6 * 60 * 60 * 1000;
const purge = () =>
    purgeExpiredSnapshots()
        .then((n) => n && logger.info({ removed: n }, 'Purged expired proctor snapshots'))
        .catch((err) => logger.warn({ err }, 'Snapshot purge failed'));

app.listen(PORT, () => {
    logger.info({ port: PORT, env: env.NODE_ENV }, 'Server listening');
    void purge();
    setInterval(purge, SIX_HOURS).unref();
});
