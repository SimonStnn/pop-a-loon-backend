import { Request, Response, NextFunction } from 'express';
import logger from '../logger';

/** An error with the status and message to send to the client. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export default (
  err: Error & { status?: unknown },
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  // HttpError, and the 4xx errors of express.json() such as malformed JSON
  // or a body that is too large.
  const status = typeof err.status === 'number' ? err.status : 500;
  if (status < 500 || err instanceof HttpError) {
    res.status(status).json({ error: err.message });
    return;
  }

  logger.error(`${req.method} ${req.originalUrl} failed: ${err.stack}`);
  // Don't show internals such as database errors to clients.
  res.status(500).json({ error: 'Internal server error' });
};
