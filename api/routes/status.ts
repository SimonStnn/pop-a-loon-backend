import express, { Request, Response } from 'express';
import { version } from '../version';

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  res.json({ status: 'up', version });
});

export default router;
