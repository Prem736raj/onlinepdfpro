// Local experiment. Use trusted test files. Run with Node 22+.
import {readFile, writeFile} from 'node:fs/promises';
import {createWorkerConverter} from '@matbee/libreoffice-converter/server';
const [input, output] = process.argv.slice(2);
if (!input || !/\.docx$/i.test(input) || !output || !/\.pdf$/i.test(output)) {
  throw new Error('Usage: node word-to-pdf.mjs sample.docx result.pdf');
}
const engine = await createWorkerConverter();
try {
  const {data} = await engine.convert(await readFile(input), {outputFormat: 'pdf'});
  if (Buffer.from(data).subarray(0,5).toString() !== '%PDF-') throw new Error('Invalid export');
  await writeFile(output, data, {flag:'wx'});
} finally {
  await engine.destroy();
}
