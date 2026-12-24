/** Starts the part of Control that CONTROL_PART says. The other part isn't even loaded. */
import { loadFiles, readPart } from './config.ts'

loadFiles()
if (readPart() === 'intake') await (await import('./intake-main.ts')).start()
else await (await import('./app-main.ts')).start()
