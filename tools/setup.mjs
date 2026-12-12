import { createInterface } from 'node:readline/promises';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import current from '../site.config.mjs';

const file = fileURLToPath(new URL('../site.config.mjs', import.meta.url));
const backup = file + '.bak';
if (existsSync(backup)) throw new Error('Setup has already run. Edit site.config.mjs directly. Your previous version is in site.config.mjs.bak.');
const rl = createInterface({ input: process.stdin, output: process.stdout });
const answers = rl[Symbol.asyncIterator]();
async function ask(label, value = '') {
  process.stdout.write(label + (value ? ' [' + value + ']' : '') + ' ');
  const answer = await answers.next();
  if (answer.done) throw new Error('Setup cancelled before saving.');
  return answer.value.trim() || value;
}
try {
  console.log('Lusil setup • Press Enter to keep a default. Only site.config.mjs will change.');
  const name = await ask('Gallery name', current.name || 'My Photography');
  const author = await ask('Photographer', current.author);
  const url = (await ask('Public HTTPS address (optional)', current.url)).replace(/\/+$/, '');
  if (url && (new URL(url).origin !== url || !url.startsWith('https://'))) throw new Error('Use an HTTPS origin such as https://photos.example.com');
  const locale = await ask('Date locale', current.locale || 'en-GB');
  new Intl.DateTimeFormat(locale);
  const description = await ask('Short description', current.description);
  const about = await ask('About page (optional)', current.about);
  const showLocations = /^y(es)?$/i.test(await ask('Show photo coordinates publicly?', 'no'));
  const config = { ...current, name, author, url, locale, description, about, showLocations };
  if (/^y(es)?$/i.test(await ask('Save settings?', 'yes'))) {
    writeFileSync(backup, readFileSync(file), { flag: 'wx' });
    writeFileSync(file + '.tmp', 'export default ' + JSON.stringify(config, null, 2) + ';\n', { flag: 'wx' });
    renameSync(file + '.tmp', file);
    console.log('Settings saved. Run npm run dev to add photos in Studio.');
  }
} finally {
  rl.close();
}
