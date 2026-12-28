import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { maskUrl } from './utils/logMask.js';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import authRoutes from './routes/auth.routes.js';
import userRoutes from './routes/user.routes.js';
import churchRoutes from './routes/church.routes.js';
import inviteRoutes from './routes/invite.routes.js';
import programmeRoutes from './routes/programme.routes.js';
import duesRoutes from './routes/dues.routes.js';
import rankRoutes from './routes/rank.routes.js';
import examRoutes from './routes/exam.routes.js';
import resultRoutes from './routes/result.routes.js';
import reportRoutes from './routes/report.routes.js'; // NEW
import notificationRoutes from './routes/notification.routes.js'; // Notifications
import { AppError } from './utils/AppError.js';
import { errorHandler } from './middleware/errorHandler.js';
import { bachsWebhook } from './controllers/payment.controller.js';
import paymentRoutes from './routes/payment.routes.js';
import orgInviteRoutes from './routes/orgInvite.routes.js';
import organisationRoutes from './routes/organisation.routes.js';
import examFeeRoutes from './routes/examFee.routes.js';
import { apiLimiter } from './middleware/rateLimit.js';

const app = express();

// Behind Render's proxy: use the real client IP (rate limiting, logs) from X-Forwarded-For.
if (env.NODE_ENV === 'production') app.set('trust proxy', 1);

// Middleware
app.use(helmet());
app.use(
    cors({
        origin:
            env.NODE_ENV === 'production'
                ? [
                      process.env.FRONTEND_URL || 'https://ogbafrontend.vercel.app',
                      'https://raogba.org',
                      'https://www.raogba.org',
                  ]
                : '*', // Allow Vercel frontend in production
        credentials: true,
    }),
);
morgan.token('safe-url', (req) => maskUrl((req as express.Request).originalUrl ?? req.url ?? ''));
const COMBINED_SAFE =
    ':remote-addr - :remote-user [:date[clf]] ":method :safe-url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"';
app.use(
    morgan(env.NODE_ENV === 'production' ? COMBINED_SAFE : ':method :safe-url :status :response-time ms', {
        skip: () => env.NODE_ENV === 'test',
    }),
);
// Bachs signs the exact bytes it sends, so its webhook gets the raw body (and is not behind the API rate limit)
app.post('/api/webhooks/bachs', express.raw({ type: '*/*', limit: '1mb' }), bachsWebhook);
app.use(express.json());
app.use(cookieParser(env.COOKIE_SECRET));

// Health Check
app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', env: env.NODE_ENV });
});

// Routes
app.use('/api', apiLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/churches', churchRoutes);
app.use('/api/ranks', rankRoutes);
app.use('/api/invites', inviteRoutes);
app.use('/api/programmes', programmeRoutes);
app.use('/api/dues', duesRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/exam-fees', examFeeRoutes);
app.use('/api/organisations', organisationRoutes);
app.use('/api/org-invites', orgInviteRoutes);
app.use('/api/exams', examRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/results', resultRoutes);
app.use('/api/reports', reportRoutes); // NEW

// 404 Handler
app.all(/(.*)/, (req, res, next) => {
    next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

// Global Error Handler
app.use(errorHandler);

export default app;
