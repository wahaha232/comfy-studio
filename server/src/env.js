import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// npm --prefix server 的工作目錄是 server/，要明確讀專案根目錄的 .env，APP_PASSWORD 才會生效
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env') });
