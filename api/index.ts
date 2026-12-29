import express, { Request, Response } from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import 'express-async-errors';

import { swaggerDocument } from './swagger';
import ApiRoutes from './routes/api';
import error_handler from './middleware/error_handler';
import logger from './logger';
import { testOrigin, validateEnv } from './utils';

const app = express();
// The app runs behind one reverse proxy (docker-compose only listens on
// 127.0.0.1), so take the client's IP from X-Forwarded-For for rate limits.
app.set('trust proxy', 1);
app.use(express.json());
app.use(
  cors({
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    origin: (origin, callback) => {
      callback(null, Boolean(origin && testOrigin(origin)));
    },
  }),
);

app.use('/api', ApiRoutes);
app.use(
  '/docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerDocument, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'Pop-a-loon API Documentation',
  }),
);
app.get('/', (req: Request, res: Response) => {
  res.redirect('/docs');
});
app.use(error_handler);

const main = async () => {
  try {
    process.loadEnvFile();
  } catch {
    // No .env file: the variables come from the environment.
  }
  validateEnv();

  await mongoose.connect(process.env.DATABASE_URL!);
  logger.info(`Connected to MongoDB at ${mongoose.connection.host}`);

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    logger.info(`Server is running on http://localhost:${port}`);
  });

  // `docker stop` sends SIGTERM: finish open requests, then stop.
  const shutdown = () => {
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
};

if (require.main === module) {
  main().catch((e) => {
    logger.error(`Startup failed: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}

export default app;
