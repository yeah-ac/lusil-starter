import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;
// Never wait on an interactive credential prompt; fail fast instead. C locale so messages can be recognised.
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

async function git(root, args, { input, env, timeout } = {}) {
  const options = { cwd: root, maxBuffer: MAX_BUFFER, env: env ? { ...ENV, ...env } : ENV, timeout };
  if (input !== undefined) {
    return new Promise((resolve, reject) => {
      const child = execFile('git', args, options, (error, stdout, stderr) => {
        if (error) {
          if (stderr && !error.message.includes(stderr.trim())) error.message = `${error.message}\n${stderr}`.trim();
          Object.assign(error, { stdout, stderr });
          reject(error);
        } else {
          resolve({ stdout, stderr });
        }
      });
      child.stdin.end(input);
    });
  }
  return run('git', args, options).catch((error) => {
    const stderr = String(error.stderr || '').trim();
    if (stderr && !error.message.includes(stderr)) error.message = `${error.message}\n${stderr}`;
    throw error;
  });
}


/**
 * What git knows about the gallery files. "Published" means committed: the
 * Cloudflare build only ever sees what is in git.
 */
export async function readGitState(root, watched = ['.']) {
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    return { available: false, tracked: new Set(), changed: new Map(), headOverrides: {}, headTaxonomy: null };
  }

  const [lsFiles, status, branch, upstream] = await Promise.all([
    git(root, ['ls-files', '-z', '--', ...watched]),
    git(root, ['status', '--porcelain=v1', '-z', '-uall', '--', ...watched]),
    git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({ stdout: '' })),
    git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => ({ stdout: '' })),
  ]);

  const tracked = new Set(lsFiles.stdout.split('\0').filter(Boolean));
  const changed = new Map();
  for (const record of status.stdout.split('\0').filter(Boolean)) {
    changed.set(record.slice(3), record.slice(0, 2));
  }

  const published = new Map();
  if (watched.catalog && tracked.has(watched.catalog)) {
    const { stdout } = await git(root, ['show', 'HEAD:' + watched.catalog]).catch(error => {
      if (changed.get(watched.catalog)?.startsWith('A')) return { stdout: '[]' };
      throw error;
    });
    for (const entry of JSON.parse(stdout)) published.set(entry.smallFile, entry);
  }
  let headOverrides = {};
  let headTaxonomy = null;
  try {
    const { stdout } = await git(root, ['show', `HEAD:${watched.overrides || 'src/data/photo-overrides.json'}`]);
    headOverrides = stdout.trim() ? JSON.parse(stdout) : {};
  } catch {}
  try {
    const { stdout } = await git(root, ['show', `HEAD:${watched.taxonomy || 'src/data/tag-taxonomy.json'}`]);
    headTaxonomy = stdout.trim() ? JSON.parse(stdout) : null;
  } catch {}

  let ahead = 0;
  let behind = 0;
  if (upstream.stdout.trim()) {
    try {
      [ahead, behind] = await aheadBehind(root);
      // Behind as well: count only local commits that would still change the remote (some may already be
      // there as replayed copies when this computer couldn't catch up).
      if (ahead && behind) {
        ahead = await unpushedCount(root);
        behind = Number.parseInt(await text(root, ['rev-list', '--count', '--cherry-pick', '--left-only', '@{u}...HEAD']), 10) || 0;
      }
    } catch {}
  }

  return {
    available: true,
    tracked,
    published,
    changed,
    headOverrides,
    headTaxonomy,
    branch: branch.stdout.trim(),
    upstream: upstream.stdout.trim(),
    host: upstream.stdout.trim() ? (await upstreamInfo(root).catch(() => null))?.host || 'the remote' : null,
    ahead,
    behind,
  };
}

/**
 * Commits exactly `paths` (new, modified or deleted) and nothing else the
 * user may have staged, then optionally pushes (see syncAndPush).
 */
export async function commitPaths(root, paths, message, { push = false } = {}) {
  const log = [];
  const list = `${paths.join('\0')}\0`;
  await git(root, ['--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: list });
  const commit = await git(root, ['--literal-pathspecs', 'commit', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: list });
  log.push(commit.stdout.trim());
  const { stdout: sha } = await git(root, ['rev-parse', '--short', 'HEAD']);

  let sync = null;
  let problem = null;
  if (push) {
    try {
      sync = await syncAndPush(root);
    } catch (error) {
      // The commit stands; report the push problem so it can be retried.
      problem = problemOf(error);
    }
  }
  return { sha: sha.trim(), pushed: Boolean(sync?.pushed), sync, problem, log: log.filter(Boolean).join('\n') };
}

/** A push failure as plain data for the client. */
export function problemOf(error) {
  const e = error instanceof SyncError ? error : explain(error, 'the remote');
  return { code: e.code, message: e.message, detail: e.detail, files: e.files };
}

// --- Keeping up with the remote -----------------------------------------------------------------

const text = async (root, args, opts) => (await git(root, args, opts)).stdout.trim();

async function aheadBehind(root) {
  const counts = await text(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  return counts.split(/\s+/).map((n) => Number.parseInt(n, 10) || 0);
}

/** "GitHub", "GitLab" … for messages, from the remote URL. */
function hostLabel(url, remote) {
  for (const [pattern, name] of [[/github\.com/i, 'GitHub'], [/gitlab\./i, 'GitLab'], [/bitbucket\.org/i, 'Bitbucket'], [/codeberg\.org/i, 'Codeberg']]) {
    if (pattern.test(url)) return name;
  }
  return remote ? `“${remote}”` : 'the remote';
}

/** The branch, its upstream and where it pushes to; null when HEAD isn't on a branch. */
export async function upstreamInfo(root) {
  const branch = await text(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
  if (!branch) return null;
  const remote = await text(root, ['config', `branch.${branch}.remote`]).catch(() => '');
  const mergeRef = await text(root, ['config', `branch.${branch}.merge`]).catch(() => '');
  if (!remote || remote === '.' || !mergeRef) return { branch, remote: null, host: 'the remote' };
  const url = await text(root, ['remote', 'get-url', '--push', remote]).catch(() => '');
  return { branch, remote, mergeRef, url, host: hostLabel(url, remote) };
}

/** Fetches the upstream; false (never an error) when the remote can't be reached in time. */
export async function fetchQuietly(root, timeout = 10000) {
  const info = await upstreamInfo(root).catch(() => null);
  if (!info?.remote) return false;
  try {
    await git(root, ['fetch', '--quiet', '--no-tags', info.remote], { timeout });
    return true;
  } catch {
    return false;
  }
}

/** A push problem the app can explain in plain words. `detail` keeps git's own output. */
export class SyncError extends Error {
  constructor(code, message, { detail = '', files = [] } = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
    this.files = files;
  }
}

function explain(error, host) {
  const raw = `${error.stderr || ''}\n${error.message || ''}`;
  const detail = raw.trim();
  if (/could not read Username|terminal prompts disabled|Authentication failed|Permission denied|access denied|403|invalid credentials/i.test(raw)) {
    return new SyncError('auth', `${host} didn’t accept the login from this computer. Check that git push works in a terminal, then try again.`, { detail });
  }
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Network is unreachable|Operation timed out|ETIMEDOUT|SIGTERM/i.test(raw) || error.killed) {
    return new SyncError('offline', `Couldn’t reach ${host}. Check the connection and try again.`, { detail });
  }
  if (/protected branch|pre-receive hook declined|GH006|GH013/i.test(raw)) {
    return new SyncError('refused', `${host} refused the push (branch protection or a server hook).`, { detail });
  }
  if (/gpg failed|signing failed|error: cannot run gpg/i.test(raw)) {
    return new SyncError('signing', 'Commit signing failed, so nothing was pushed.', { detail });
  }
  return new SyncError('failed', `The push to ${host} failed.`, { detail });
}

const mergeTreeVersionOk = async (root) => {
  const [major, minor] = (await text(root, ['version'])).replace(/^git version /, '').split('.').map(Number);
  return major > 2 || (major === 2 && minor >= 40);
};

/**
 * Replays local commits onto `onto` without touching the working tree or index (a rebase done
 * entirely in git's object store). Commits whose changes are already there are dropped.
 * With `write: false` it only reports how many commits would still change something.
 */
async function replay(root, onto, { write }) {
  const range = `${onto}..HEAD`;
  if (await text(root, ['rev-list', '--merges', range])) {
    throw new SyncError('merges', 'This branch has merge commits that aren’t on the remote yet, so it needs bringing up to date in a terminal (git pull).');
  }
  const commits = (await text(root, ['rev-list', '--reverse', '--no-merges', range])).split('\n').filter(Boolean);
  const sign = write && (await text(root, ['config', '--bool', 'commit.gpgsign']).catch(() => '')) === 'true';
  let tip = onto;
  let tipTree = await text(root, ['rev-parse', `${onto}^{tree}`]);
  let changed = 0;
  for (const commit of commits) {
    let out;
    try {
      // Trees chain fine with an explicit merge base, so a dry run creates no commits.
      out = await git(root, ['merge-tree', '--write-tree', '--name-only', '-z', `--merge-base=${commit}^`, write ? tip : tipTree, commit]);
    } catch (error) {
      if (error.code === 1) {
        const [, ...rest] = String(error.stdout || '').split('\0');
        const files = [...new Set(rest.slice(0, rest.indexOf('') === -1 ? undefined : rest.indexOf('')).filter(Boolean))];
        const subject = await text(root, ['log', '-1', '--format=%s', commit]);
        const npm = files.some((f) => /package(-lock)?\.json$/.test(f)) ? ' and npm install' : '';
        throw new SyncError('conflict', `Your commit “${subject}” and a newer commit on the remote both change ${files.length ? files.join(', ') : 'the same lines'}. Nothing was pushed, and the commit is safe on this computer. Bring the branch up to date in a terminal (git pull --rebase${npm}), then push again.`, { files });
      }
      throw error;
    }
    const tree = out.stdout.split('\0')[0];
    if (tree === tipTree) continue; // already on the remote
    changed += 1;
    tipTree = tree;
    if (!write) continue;
    const [name, email, date] = (await text(root, ['log', '-1', '--format=%an%x00%ae%x00%aI', commit])).split('\0');
    const message = (await git(root, ['log', '-1', '--format=%B', commit])).stdout;
    tip = await text(root, ['commit-tree', ...(sign ? ['-S'] : []), tree, '-p', tip, '-F', '-'], {
      input: message,
      env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date },
    });
  }
  return { tip, changed };
}

let unpushedCache = { key: '', count: 0 };
/** Local commits that would still change the remote, cached per (HEAD, upstream). */
async function unpushedCount(root) {
  const key = await text(root, ['rev-parse', 'HEAD', '@{u}']);
  if (unpushedCache.key === key) return unpushedCache.count;
  let count;
  try {
    count = (await replay(root, await text(root, ['rev-parse', '@{u}']), { write: false })).changed;
  } catch {
    count = (await aheadBehind(root))[0]; // conflicts or merges: it really is unpushed
  }
  unpushedCache = { key, count };
  return count;
}

const dirtyPaths = async (root) => {
  const out = (await git(root, ['status', '--porcelain=v1', '-z', '-uall'])).stdout.split('\0').filter(Boolean);
  return new Set(out.filter((r) => /^[ MADRCU?]{2} /.test(r)).map((r) => r.slice(3)));
};

/**
 * Pushes the branch, first bringing in anything newer on the remote:
 *   1. fetch;
 *   2. replay local commits on top of the remote's (no checkout — uncommitted work is never touched);
 *   3. push the result (a fast-forward for the remote, no force);
 *   4. move the local branch there with `reset --keep`, which refuses rather than overwrite a file
 *      with uncommitted edits. If it refuses, the branch stays put and `blocked` names the files.
 * Retries once if the remote moved again in between.
 *
 * @returns {Promise<{ pushed: boolean, upToDate?: boolean, broughtIn: number, replayed: number, local: 'same'|'updated'|'blocked'|'moved', blocked: string[], changedPaths: string[], host: string, log: string }>}
 */
export async function syncAndPush(root) {
  const info = await upstreamInfo(root);
  if (!info) throw new SyncError('detached', 'This folder isn’t on a branch, so there’s nowhere to push.');
  if (!info.remote) {
    // No upstream: plain push (git explains what's missing).
    try {
      const result = await git(root, ['push']);
      return { pushed: true, broughtIn: 0, replayed: 0, local: 'same', blocked: [], changedPaths: [], host: info.host, log: (result.stderr || result.stdout).trim() };
    } catch (error) {
      throw explain(error, info.host);
    }
  }
  if (!(await mergeTreeVersionOk(root))) {
    try {
      const result = await git(root, ['push']);
      return { pushed: true, broughtIn: 0, replayed: 0, local: 'same', blocked: [], changedPaths: [], host: info.host, log: (result.stderr || result.stdout).trim() };
    } catch (error) {
      const e = explain(error, info.host);
      if (/non-fast-forward|fetch first|rejected/.test(e.detail)) e.message = `${info.host} has newer commits. Git 2.40 or later can bring them in here; with this version, run git pull --rebase in a terminal first.`;
      throw e;
    }
  }

  for (let attempt = 0; ; attempt++) {
    try {
      // No timeout: a batch of photos from another computer can take a while to download.
      await git(root, ['fetch', '--quiet', '--no-tags', info.remote]);
    } catch (error) {
      throw explain(error, info.host);
    }
    const head = await text(root, ['rev-parse', 'HEAD']);
    const upstream = await text(root, ['rev-parse', '@{u}']);
    const [ahead, behind] = await aheadBehind(root);
    // Newer commits from elsewhere (not copies of ours already pushed from this branch).
    const broughtIn = behind && Number.parseInt(await text(root, ['rev-list', '--count', '--cherry-pick', '--left-only', '@{u}...HEAD']), 10) || 0;
    let tip = head;
    let replayed = ahead;
    if (behind > 0) {
      try {
        ({ tip, changed: replayed } = await replay(root, upstream, { write: true }));
      } catch (error) {
        throw error instanceof SyncError ? error : explain(error, info.host);
      }
    }
    if (tip === upstream && behind === 0) {
      return { pushed: false, upToDate: true, broughtIn: 0, replayed: 0, local: 'same', blocked: [], changedPaths: [], host: info.host, log: '' };
    }

    let log = '';
    if (tip !== upstream) {
      try {
        // No timeout either: uploading a big batch of photos can take minutes (prompts are off, so it can't hang on one).
        const result = await git(root, ['push', '--porcelain', info.remote, `${tip}:${info.mergeRef}`]);
        log = `${result.stdout}${result.stderr}`.trim();
      } catch (error) {
        const raw = `${error.stdout || ''}${error.stderr || ''}`;
        if (attempt === 0 && /\[rejected\]|non-fast-forward|fetch first|stale info/.test(raw)) continue; // the remote moved again
        throw explain(error, info.host);
      }
    }

    // Bring this computer's branch to the same place, without overwriting uncommitted edits.
    let local = 'same';
    let blocked = [];
    let changedPaths = [];
    if (tip !== head) {
      changedPaths = (await text(root, ['diff', '--name-only', head, tip])).split('\n').filter(Boolean);
      if ((await text(root, ['rev-parse', 'HEAD'])) !== head) local = 'moved';
      else {
        try {
          await git(root, ['reset', '--keep', tip]);
          local = 'updated';
        } catch {
          local = 'blocked';
          const dirty = await dirtyPaths(root);
          blocked = changedPaths.filter((p) => dirty.has(p));
          changedPaths = [];
        }
      }
    }
    unpushedCache = { key: '', count: 0 };
    return { pushed: tip !== upstream, broughtIn, replayed, local, blocked, changedPaths, host: info.host, log };
  }
}
