import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

const rootEnv = path.resolve(process.cwd(), '.env');
const srcEnv = path.resolve(process.cwd(), 'src/.env');

if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
}
if ((!process.env.DATABASE_URL || !process.env.GEMINI_API_KEY) && fs.existsSync(srcEnv)) {
  dotenv.config({ path: srcEnv });
}
