import fs from 'fs';
import path from 'path';
import { parse } from 'yaml';
import { version } from './version';

const spec = parse(
  fs.readFileSync(path.join(process.cwd(), 'swagger.yaml'), 'utf8'),
);

export const swaggerDocument = { ...spec, info: { ...spec.info, version } };
