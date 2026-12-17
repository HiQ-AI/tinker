import { writeFile } from 'node:fs/promises';
import { processDocumentJsonSchema } from '../dist/processDocument.js';

await writeFile(new URL('../assets/tinker/process-document.schema.json', import.meta.url), `${JSON.stringify(processDocumentJsonSchema(), null, 2)}\n`);
