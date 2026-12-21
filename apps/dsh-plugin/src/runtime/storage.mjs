import { Buffer } from 'node:buffer';
import {
  constants,
  chmodSync,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  linkSync,
} from 'node:fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const invalid = () => Error('无法验证插件凭据，请检查本机目录和权限');
function privateDir(path, root = false) {
  mkdirSync(path, { mode: 0o700, recursive: true });
  const s = lstatSync(path);
  if (!s.isDirectory() || s.uid !== process.getuid() || s.mode & 0o022) throw invalid();
  if (s.mode & 0o077) {
    if (!root) throw invalid();
    chmodSync(path, 0o700);
  }
}
function bytes(path, privateFile = true) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (
      !s.isFile() ||
      s.uid !== process.getuid() ||
      s.nlink !== 1 ||
      s.mode & (privateFile ? 0o077 : 0o022) ||
      s.size > (privateFile ? 16 : 64) * 1024 * 1024
    )
      throw invalid();
    return readFileSync(fd);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function atomic(path, data, exclusive = false) {
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    if (exclusive) linkSync(temp, path);
    else renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Compatible with CryptoKit AES.GCM.combined (nonce | ciphertext | tag).
export class Vault {
  constructor(root) {
    this.dir = join(root, 'credentials-v1');
  }
  key(create) {
    const path = join(this.dir, 'master.key');
    let key = bytes(path);
    if (!key && create && !readdirSync(this.dir).some((name) => name.endsWith('.sealed'))) {
      try {
        atomic(path, randomBytes(32), true);
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      key = bytes(path);
    }
    if (key?.length !== 32) throw invalid();
    return key;
  }
  entry(service, account) {
    privateDir(this.dir);
    const aad = Buffer.from(service + '\0' + account);
    const path = join(this.dir, sha(aad) + '.sealed');
    const read = () => {
      const box = bytes(path);
      if (!box) return null;
      if (box.length < 28) throw invalid();
      const decipher = createDecipheriv('aes-256-gcm', this.key(false), box.subarray(0, 12));
      decipher.setAAD(aad);
      decipher.setAuthTag(box.subarray(-16));
      try {
        return Buffer.concat([decipher.update(box.subarray(12, -16)), decipher.final()]);
      } catch {
        throw invalid();
      }
    };
    const save = (data, exclusive = false) => {
      const previous = read();
      if (previous && exclusive) throw invalid();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.key(!previous), iv);
      cipher.setAAD(aad);
      atomic(path, Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]), exclusive);
    };
    const remove = () => rmSync(path, { force: true });
    return {
      read,
      save,
      remove,
      loadJSON: () => JSON.parse(read()?.toString() || 'null'),
      saveJSON: (v) => (v == null ? remove() : save(Buffer.from(JSON.stringify(v)))),
    };
  }
  account(provider) {
    if (
      !['kimi', 'codex', 'codex-dsh-index', 'ai-access', 'relay', 'relay-desktops', 'dsh-remote', 'openclaw-identity', 'opencode-web', 'openclaw', 'hermes-web', 'hermes-archives'].includes(
        provider,
      ) &&
      !/^codex-dsh-[\da-f-]{36}$/i.test(provider)
    )
      throw Error('未知 Agent');
    return this.entry('accounts', provider);
  }
  device(p, system) {
    const id = p.operation === 'create' ? randomUUID() : p.keyId;
    if (!/^[\da-f-]{36}$/i.test(id)) throw invalid();
    const item = this.entry('device-keys', id);
    if (p.operation === 'delete') return item.remove();
    if (!['create', 'get', 'sign'].includes(p.operation)) throw invalid();
    const sealed = p.operation === 'create' ? undefined : item.read()?.toString('base64');
    if (!sealed && p.operation !== 'create') throw Error('请重新验证此 Mac');
    const result = system({ op: p.operation, sealed, payload: p.payload });
    const algorithm = 'ecdsa_p256_sha256';
    if (p.operation === 'sign') return { algorithm, signatureDerBase64: result.signatureDerBase64 };
    if (p.operation === 'create') item.save(Buffer.from(result.sealed, 'base64'), true);
    return {
      keyId: id,
      algorithm,
      protectionClass: 'hardware_secure_enclave',
      publicKeySpkiDerBase64: result.publicKeySpkiDerBase64,
    };
  }
}

export function database(path) {
  try {
    const s = lstatSync(path);
    if (!s.isFile() || s.uid !== process.getuid() || s.nlink !== 1) throw invalid();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const db = new DatabaseSync(path, { allowExtension: false });
  chmodSync(path, 0o600);
  db.exec(
    'PRAGMA busy_timeout=1500; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=4194304; PRAGMA secure_delete=OFF',
  );
  return db;
}

export class Storage {
  constructor(root) {
    privateDir(root, true);
    this.root = root;
    this.vault = new Vault(root);
    this.prefs = this.load('preferences');
    this.touched = new Map();
    this.digests = new Map();
  }
  load(name) {
    return JSON.parse(bytes(join(this.root, name + '.json'), false)?.toString() || '{}');
  }
  write(name, value) {
    atomic(join(this.root, name + '.json'), JSON.stringify(value));
  }
  cache(kind, p, now = Date.now() / 1000) {
    if (!this.db) {
      this.db = database(join(this.root, 'conversations.sqlite'));
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS conversations(key TEXT PRIMARY KEY, payload TEXT NOT NULL, touched REAL NOT NULL); CREATE INDEX IF NOT EXISTS conversation_touched ON conversations(touched)',
      );
    }
    const db = this.db,
      expiry = now - 3 * 86400;
    if (!this.pruned || now - this.pruned >= 600) {
      db.prepare('DELETE FROM conversations WHERE touched < ?').run(expiry);
      this.pruned = now;
      for (const [k, time] of this.touched)
        if (time < expiry) {
          this.touched.delete(k);
          this.digests.delete(k);
        }
    }
    switch (kind) {
      case 'conversationCacheRead': {
        const row = db
          .prepare('SELECT payload FROM conversations WHERE key=? AND touched>=?')
          .get(p.key, expiry);
        if (!row) return null;
        this.cache('conversationCacheTouch', { keys: [p.key] }, now);
        return JSON.parse(row.payload);
      }
      case 'conversationCacheWrite': {
        const data = JSON.stringify(p.value),
          digest = sha(data);
        if (this.digests.get(p.key) === digest && now - this.touched.get(p.key) < 3 * 86400) {
          this.cache('conversationCacheTouch', { keys: [p.key] }, now);
          break;
        }
        db.prepare('INSERT OR REPLACE INTO conversations VALUES (?,?,?)').run(p.key, data, now);
        this.digests.set(p.key, digest);
        this.touched.set(p.key, now);
        break;
      }
      case 'conversationCacheTouch':
        for (const k of p.keys)
          if (!this.touched.has(k) || now - this.touched.get(k) > 300) {
            db.prepare('UPDATE conversations SET touched=? WHERE key=?').run(now, k);
            this.touched.set(k, now);
          }
        break;
      case 'conversationCacheRemove':
        db.exec('PRAGMA secure_delete=ON');
        try {
          for (const k of p.keys) {
            db.prepare('DELETE FROM conversations WHERE key=?').run(k);
            this.touched.delete(k);
            this.digests.delete(k);
          }
        } finally {
          db.exec('PRAGMA secure_delete=OFF');
        }
        break;
      default:
        throw Error('未知缓存操作');
    }
  }
  close() {
    this.db?.close();
    this.db = undefined;
  }
}
