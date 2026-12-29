// Builds are intentionally ephemeral. The caller supplies a delivery command
// which must consume the artifact before the platform's temporary tree is removed.
import { spawn } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, rm, rmdir, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { signAndroid } from './android-release.mjs';

const mobile = fileURLToPath(new URL('../apps/mobile/', import.meta.url));
const run = (program, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: mobile, env, stdio: 'inherit' });
    const interrupt = () => child.kill('SIGINT');
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    child.once('error', reject);
    child.once('close', (code, signal) => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      if (code === 0) resolve();
      else reject(Error(program + ' exited with ' + (signal || code)));
    });
  });

export async function buildLocal(
  [platform, separator, program, ...args],
  invoke = run,
  home = homedir(),
  sign = signAndroid,
) {
  const plans = { ios: ['ios'], android: ['android'], all: ['ios', 'android'] };
  if (!Object.hasOwn(plans, platform) || separator !== '--' || !program || !args.includes('{artifact}'))
    throw Error('Usage: npm run mobile:local -- ios|android|all -- command ... {artifact} ...');
  const lock = join(home, '.agento-mobile-build.lock');
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (e) {
    if (e.code === 'EEXIST') throw Error('已有本机构建在运行，不能并发打包');
    throw e;
  }
  try {
    for (const target of plans[platform]) {
      const root = await mkdtemp(join(tmpdir(), 'agento-local-'));
      try {
        const artifact = join(root, target === 'ios' ? 'Agento.ipa' : 'Agento.apk');
        const env = { ...process.env };
        delete env.EAS_LOCAL_BUILD_SKIP_CLEANUP;
        const dirs = {
          EAS_LOCAL_BUILD_WORKINGDIR: 'work',
          EAS_LOCAL_BUILD_ARTIFACTS_DIR: 'outputs',
          GRADLE_USER_HOME: 'gradle',
          ANDROID_USER_HOME: 'android',
          ANDROID_AVD_HOME: 'avd',
          TMPDIR: 'tmp',
          npm_config_cache: 'npm',
          XDG_CACHE_HOME: 'cache',
          CP_HOME_DIR: 'cocoapods',
          CP_CACHE_DIR: 'pods',
          CLANG_MODULE_CACHE_PATH: 'clang',
          GYM_DERIVED_DATA_PATH: 'derived',
          GYM_BUILD_PATH: 'archives',
          GYM_BUILDLOG_PATH: 'logs',
          SWIFT_MODULE_CACHE_PATH: 'swift',
        };
        for (const [key, name] of Object.entries(dirs)) {
          env[key] = join(root, name);
          if (key !== 'EAS_LOCAL_BUILD_WORKINGDIR') await mkdir(env[key]);
        }
        env.GRADLE_OPTS = (env.GRADLE_OPTS || '') + ' -Dorg.gradle.daemon=false';
        // An optional seed (for example a downloaded Gradle distribution) is copied, never shared.
        if (target === 'android' && env.AGENTO_GRADLE_SEED)
          await cp(env.AGENTO_GRADLE_SEED, env.GRADLE_USER_HOME, { recursive: true });
        // An optional init script, for example a nearby Maven mirror, applies only to this build.
        if (target === 'android' && env.AGENTO_GRADLE_INIT) {
          await mkdir(join(env.GRADLE_USER_HOME, 'init.d'), { recursive: true });
          await copyFile(env.AGENTO_GRADLE_INIT, join(env.GRADLE_USER_HOME, 'init.d', 'agento.gradle'));
        }
        await invoke(
          'npx',
          [
            '--yes',
            'eas-cli@latest',
            'build',
            '--local',
            '--platform',
            target,
            '--profile',
            'production',
            '--output',
            artifact,
          ],
          env,
        );
        const file = await stat(artifact);
        if (!file.isFile() || !file.size) throw Error('本机没有生成可交付的安装包');
        if (target === 'android') await sign(artifact, env);
        await invoke(
          program,
          args.map((a) => (a === '{platform}' ? target : a === '{artifact}' ? artifact : a)),
          env,
        );
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  } finally {
    await rmdir(lock);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await buildLocal(process.argv.slice(2));
