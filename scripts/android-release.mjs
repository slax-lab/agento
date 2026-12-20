import { execFile } from 'node:child_process';
import { access, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const releaseDigest = '5bb6a5f1cbb4752ab0b3d321ec76656d56dbeb161e50617553afd698193c60d8';

async function defaultKeystore(execute, env) {
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const { stdout } = await execute('git', args, { env });
  return join(dirname(stdout.trim()), 'signing', 'agent-connect.jks');
}

/**
 * @param {string} apk
 * @param {NodeJS.ProcessEnv} env
 * @param {(command: string, args: string[], options: {env: NodeJS.ProcessEnv}) => Promise<{stdout: string}>} execute
 */
export async function signAndroid(apk, env, execute = exec) {
  const keystore = env.AGENTO_ANDROID_KEYSTORE || (await defaultKeystore(execute, env));
  await access(keystore);
  const signer = env.AGENTO_APKSIGNER || 'apksigner';
  const options = {
    env: {
      ...env,
      AGENTO_STORE_PASS: env.AGENTO_STORE_PASS ?? '',
      AGENTO_KEY_PASS: env.AGENTO_KEY_PASS ?? env.AGENTO_STORE_PASS ?? '',
    },
  };
  const signed = apk + '.signed';
  await execute(
    signer,
    [
      'sign',
      '--ks',
      keystore,
      '--ks-type',
      'JKS',
      '--ks-key-alias',
      'agent-connect',
      '--ks-pass',
      'env:AGENTO_STORE_PASS',
      '--key-pass',
      'env:AGENTO_KEY_PASS',
      '--v4-signing-enabled',
      'false',
      '--out',
      signed,
      apk,
    ],
    options,
  );
  const { stdout } = await execute(signer, ['verify', '--print-certs', signed], { env });
  const digests = [
    ...stdout.matchAll(
      /^(?:Signer #\d+|V\d+(?:\.\d+)? Signer:) certificate SHA-256 digest: ([a-f0-9]{64})$/gim,
    ),
  ];
  if (!digests.length || digests.some((match) => match[1].toLowerCase() !== releaseDigest))
    throw Error('Android signing certificate does not match the published app');
  await rename(signed, apk);
}
