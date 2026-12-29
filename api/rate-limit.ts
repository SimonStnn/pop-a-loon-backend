import { Request } from 'express';
import rateLimit from 'express-rate-limit';

/**
 * Allows `max` requests per `windowMs`, per signed-in user or, for public
 * routes, per IP. `body` is the 429 response.
 */
export const limitRequests = (
  windowMs: number,
  max: number,
  { perUser = true, body = { error: 'Too many requests' } as object } = {},
) =>
  rateLimit({
    windowMs,
    max,
    message: body,
    ...(perUser ? { keyGenerator: (req: Request) => req.jwt!.id } : {}),
  });
