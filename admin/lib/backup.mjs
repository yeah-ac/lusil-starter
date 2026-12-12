import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const expand = (p) => resolve(String(p || '').replace(/^~(?=$|\/)/, homedir()));

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.upload-')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/**
 * Backs up originals (and their XMP sidecars), plus the curated data files,
 * to a folder or with a command. A folder can be an external disk or any
 * cloud-drive sync folder (Proton Drive, Dropbox, iCloud, OneDrive, Google
 * Drive). A command can be anything, e.g. `rclone copy "{originals}" remote:photos`.
 * Folder backups only ever add or update files; nothing is deleted there.
 */
export class Backup extends EventEmitter {
  constructor({ config, settings }) {
    super();
    this.config = config;
    this.settings = settings;
    this.running = false;
    this.log = [];
  }

  get options() {
    return this.settings.get('backup');
  }

  dataFiles() {
    const { overrides, taxonomy, studio, faceLabels } = this.config.data;
    return [overrides, taxonomy, studio, faceLabels].filter((p) => existsSync(p));
  }

  /** Files that are new or changed since they were last copied (folder mode). */
  pending() {
    const opts = this.options;
    if (opts.type !== 'folder' || !opts.target) return null;
    const target = expand(opts.target);
    let count = 0;
    let bytes = 0;
    for (const [source, dest] of this.pairs(target)) {
      const s = statSync(source);
      if (!existsSync(dest) || statSync(dest).size !== s.size || statSync(dest).mtimeMs < s.mtimeMs - 1000) {
        count += 1;
        bytes += s.size;
      }
    }
    return { count, bytes };
  }

  *pairs(target) {
    const originals = this.config.originalsDir;
    for (const file of walk(originals)) yield [file, join(target, 'originals', relative(originals, file))];
    if (this.options.includeData) for (const file of this.dataFiles()) yield [file, join(target, 'data', relative(this.config.root, file))];
  }

  status() {
    const opts = this.options;
    let pending = null;
    try {
      pending = this.pending();
    } catch {}
    return {
      type: opts.type,
      configured: opts.type === 'folder' ? Boolean(opts.target) : Boolean(opts.command),
      target: opts.target,
      command: opts.command,
      includeData: opts.includeData,
      targetExists: opts.type === 'folder' && opts.target ? existsSync(expand(opts.target)) : null,
      lastRun: opts.lastRun,
      running: this.running,
      pending,
      log: this.log.slice(-30),
    };
  }

  append(line) {
    this.log.push(line);
    if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    this.emit('status', this.status());
  }

  async run() {
    if (this.running) throw new Error('A backup is already running.');
    const opts = this.options;
    this.running = true;
    this.log = [];
    this.emit('status', this.status());
    try {
      if (opts.type === 'command') await this.runCommand(opts.command);
      else await this.runFolder(opts.target);
      this.settings.update('backup', { lastRun: { at: new Date().toISOString(), ok: true } });
    } catch (error) {
      this.append(`Failed: ${error.message}`);
      this.settings.update('backup', { lastRun: { at: new Date().toISOString(), ok: false, error: error.message } });
    } finally {
      this.running = false;
      this.emit('status', this.status());
    }
  }

  async runFolder(targetPath) {
    if (!targetPath) throw new Error('Choose a backup folder first.');
    const target = expand(targetPath);
    if (!existsSync(target)) throw new Error(`${target} doesn’t exist (is the drive connected?).`);
    let copied = 0;
    let skipped = 0;
    for (const [source, dest] of this.pairs(target)) {
      const s = statSync(source);
      if (existsSync(dest) && statSync(dest).size === s.size && statSync(dest).mtimeMs >= s.mtimeMs - 1000) {
        skipped += 1;
        continue;
      }
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(source, dest);
      utimesSync(dest, s.atime, s.mtime);
      copied += 1;
      if (copied % 25 === 0) this.append(`${copied} files copied…`);
      await new Promise((r) => setImmediate(r));
    }
    this.append(`Done: ${copied} copied, ${skipped} already up to date → ${target}`);
  }

  runCommand(template) {
    if (!template) throw new Error('Set a backup command first.');
    const command = template
      .replaceAll('{originals}', this.config.originalsDir)
      .replaceAll('{root}', this.config.root)
      .replaceAll('{data}', dirname(this.config.data.overrides));
    this.append(`$ ${command}`);
    return new Promise((resolve, reject) => {
      const child = process.platform === 'win32'
        ? spawn('cmd', ['/c', command], { cwd: this.config.root })
        : spawn('sh', ['-c', command], { cwd: this.config.root });
      const onData = (chunk) => String(chunk).split(/\r?\n/).filter(Boolean).forEach((l) => this.append(l));
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Command exited with code ${code}`))));
    });
  }
}
